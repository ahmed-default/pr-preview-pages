import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { buildSite, escapeHtml, previewFromEnv } from '../build.mjs'

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PREVIEW_ENV = {
  PREVIEW_PR: '42',
  PREVIEW_SHA: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
  PREVIEW_BRANCH: 'feature/longer-intro',
  PREVIEW_REPO: 'ahmed-default/pr-preview-pages',
  PREVIEW_BUILT_AT: '2027-01-01 09:15 UTC',
}

// A throwaway copy of the repository, so a test can change the content or the
// stylesheet without touching the real one.
async function copyRepo() {
  const dir = await mkdtemp(path.join(tmpdir(), 'preview-build-'))
  for (const entry of ['build.mjs', 'package.json', 'content', 'templates', 'assets']) {
    await cp(path.join(REPO, entry), path.join(dir, entry), { recursive: true })
  }
  return dir
}

async function build(dir, env = {}) {
  return buildSite({ root: dir, outDir: path.join(dir, 'site'), env })
}

async function pages(dir) {
  return JSON.parse(await readFile(path.join(dir, 'content/pages.json'), 'utf8')).pages
}

test('one html file per page, plus a 404 page and a hashed stylesheet', async () => {
  const dir = await copyRepo()
  const { manifest } = await build(dir, PREVIEW_ENV)
  const expected = (await pages(dir)).map((page) =>
    page.slug === 'index' ? 'index.html' : `${page.slug}/index.html`,
  )
  const built = manifest.files.map((file) => file.path)

  for (const file of [...expected, '404.html']) {
    assert.ok(built.includes(file), `${file} was not built`)
    await stat(path.join(dir, 'site', file))
  }
  assert.match(manifest.stylesheet, /^assets\/site\.[0-9a-f]{8}\.css$/)
  await stat(path.join(dir, 'site', manifest.stylesheet))
})

test('every byte count and hash in the manifest is the file on disk', async () => {
  const dir = await copyRepo()
  const { manifest } = await build(dir, PREVIEW_ENV)
  let total = 0
  for (const file of manifest.files) {
    const bytes = await readFile(path.join(dir, 'site', file.path))
    assert.equal(file.bytes, bytes.byteLength, `${file.path} size`)
    assert.equal(file.sha256, (await import('../build.mjs')).sha256(bytes), `${file.path} hash`)
    total += file.bytes
  }
  assert.equal(manifest.total_bytes, total)
  assert.equal(manifest.file_count, manifest.files.length)
  const manifestFile = JSON.parse(await readFile(path.join(dir, 'site/_preview.json'), 'utf8'))
  assert.deepEqual(manifestFile.files, manifest.files)
})

test('the banner names the pull request, the commit and the build time', async () => {
  const dir = await copyRepo()
  await build(dir, PREVIEW_ENV)
  const html = await readFile(path.join(dir, 'site/index.html'), 'utf8')

  assert.match(html, /class="preview-banner"/)
  assert.match(html, /pull request <a href="https:\/\/github\.com\/ahmed-default\/pr-preview-pages\/pull\/42">#42<\/a>/)
  assert.match(html, /commit <code>1a2b3c4<\/code>/)
  assert.match(html, /branch <code>feature\/longer-intro<\/code>/)
  assert.match(html, /built 2027-01-01 09:15 UTC/)
})

test('a build with no PREVIEW_PR has no banner and claims no pull request', async () => {
  const dir = await copyRepo()
  const { manifest } = await build(dir, {})
  const html = await readFile(path.join(dir, 'site/index.html'), 'utf8')

  assert.equal(previewFromEnv({}), null)
  assert.doesNotMatch(html, /class="preview-banner"/)
  assert.equal(manifest.preview, null)
  assert.doesNotMatch(html, /github\.com\/[^"]*\/pull\//)
})

test('page text is escaped, so content cannot inject markup', async () => {
  const dir = await copyRepo()
  const file = path.join(dir, 'content/pages.json')
  const content = JSON.parse(await readFile(file, 'utf8'))
  content.pages[0].title = 'Danger <script>alert("x")</script> & co'
  content.pages[0].sections = [
    { heading: 'Heading <b>', paragraphs: ['Five > three & two < one'] },
  ]
  await writeFile(file, JSON.stringify(content, null, 2))

  await build(dir, PREVIEW_ENV)
  const html = await readFile(path.join(dir, 'site/index.html'), 'utf8')

  assert.doesNotMatch(html, /<script>alert/)
  assert.match(html, /Danger &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; co/)
  assert.match(html, /Heading &lt;b&gt;/)
  assert.match(html, /Five &gt; three &amp; two &lt; one/)
  assert.equal(escapeHtml('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;')
})

test('the stylesheet name follows the css bytes, so it cannot be served stale', async () => {
  const dir = await copyRepo()
  const first = (await build(dir, PREVIEW_ENV)).manifest.stylesheet
  const again = (await build(dir, PREVIEW_ENV)).manifest.stylesheet
  assert.equal(first, again, 'same css, same name')

  await writeFile(path.join(dir, 'assets/site.css'), 'body { color: rebeccapurple; }\n')
  const changed = (await build(dir, PREVIEW_ENV)).manifest.stylesheet
  assert.notEqual(changed, first, 'changed css, new name')

  const html = await readFile(path.join(dir, 'site/index.html'), 'utf8')
  assert.match(html, new RegExp(`href="${changed.replace('.', '\\.')}"`))
  assert.ok(!(await readdir(path.join(dir, 'site/assets'))).includes(first.split('/')[1]))
})

test('every link in the built site points at a file that exists', async () => {
  const dir = await copyRepo()
  const { manifest } = await build(dir, PREVIEW_ENV)
  const site = path.join(dir, 'site')
  let checked = 0

  for (const file of manifest.files.filter((entry) => entry.path.endsWith('.html'))) {
    const html = await readFile(path.join(site, file.path), 'utf8')
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      if (/^https?:/.test(href)) continue
      const target = path.resolve(path.dirname(path.join(site, file.path)), href.split('#')[0])
      const info = await stat(target)
      assert.ok(info.isFile() || info.isDirectory(), `${file.path} links to missing ${href}`)
      checked += 1
    }
  }
  assert.ok(checked >= 6, `only ${checked} links checked`)
})

test('no link starts at the host root, so the site works under any path prefix', async () => {
  const dir = await copyRepo()
  const { manifest } = await build(dir, PREVIEW_ENV)

  for (const file of manifest.files.filter((entry) => entry.path.endsWith('.html'))) {
    const html = await readFile(path.join(dir, 'site', file.path), 'utf8')
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      assert.ok(!href.startsWith('/'), `${file.path} has a root-relative link ${href}`)
    }
  }
})

test('the same input builds the same bytes', async () => {
  const dir = await copyRepo()
  const first = await build(dir, PREVIEW_ENV)
  const second = await build(dir, PREVIEW_ENV)

  assert.deepEqual(
    first.manifest.files.map((file) => [file.path, file.sha256]),
    second.manifest.files.map((file) => [file.path, file.sha256]),
  )
})
