#!/usr/bin/env node
// Build the static site that a pull request preview serves.
//
// Node 20 and the standard library: no bundler, no dependencies, nothing to
// install. The same command builds main and builds a preview; the only
// difference is the five PREVIEW_* variables the workflow passes in.

import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

// Without PREVIEW_PR there is no banner and no manifest claim: the build is
// just a build. That is what makes the same script safe to run anywhere.
export function previewFromEnv(env = process.env) {
  const pr = String(env.PREVIEW_PR ?? '').trim()
  if (pr === '') return null
  const builtAt =
    String(env.PREVIEW_BUILT_AT ?? '').trim() ||
    new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  return {
    pr: Number(pr),
    sha: String(env.PREVIEW_SHA ?? '').slice(0, 7) || 'unknown',
    branch: String(env.PREVIEW_BRANCH ?? '') || 'unknown',
    repo: String(env.PREVIEW_REPO ?? '') || 'unknown',
    builtAt,
  }
}

// Pages are served from a subdirectory of a shared host, so every link is
// relative to the page that holds it. A leading slash would point at the host
// root and the preview would link to somebody else's site.
function relativeHref(fromSlug, toSlug) {
  const up = fromSlug === 'index' ? '' : '../'
  if (toSlug === 'index') return up === '' ? './' : '../'
  return `${up}${toSlug}/`
}

function renderNav(pages, fromSlug, currentSlug = fromSlug) {
  return pages
    .map((page) => {
      const here = page.slug === currentSlug ? ' aria-current="page"' : ''
      return `<a href="${relativeHref(fromSlug, page.slug)}"${here}>${escapeHtml(page.nav)}</a>`
    })
    .join('\n        ')
}

function renderSections(sections = []) {
  return sections
    .map((section) => {
      const heading = section.heading ? `      <h2>${escapeHtml(section.heading)}</h2>\n` : ''
      const body = (section.paragraphs ?? [])
        .map((text) => `      <p>${escapeHtml(text)}</p>`)
        .join('\n')
      return `    <section>\n${heading}${body}\n    </section>`
    })
    .join('\n')
}

function renderBanner(preview) {
  if (!preview) return ''
  const prLink = preview.repo === 'unknown'
    ? `#${preview.pr}`
    : `<a href="https://github.com/${escapeHtml(preview.repo)}/pull/${preview.pr}">#${preview.pr}</a>`
  return [
    '<div class="preview-banner" role="status">',
    `  <span class="tag">preview</span>`,
    `  <span>pull request ${prLink}</span>`,
    `  <span>commit <code>${escapeHtml(preview.sha)}</code></span>`,
    `  <span>branch <code>${escapeHtml(preview.branch)}</code></span>`,
    `  <span>built ${escapeHtml(preview.builtAt)}</span>`,
    '</div>',
  ].join('\n')
}

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    Object.hasOwn(values, key) ? values[key] : match,
  )
}

function pagePath(slug) {
  return slug === 'index' ? 'index.html' : `${slug}/index.html`
}

export async function buildSite({
  root = HERE,
  outDir = path.join(root, 'site'),
  env = process.env,
} = {}) {
  const content = JSON.parse(await readFile(path.join(root, 'content/pages.json'), 'utf8'))
  const layout = await readFile(path.join(root, 'templates/layout.html'), 'utf8')
  const css = await readFile(path.join(root, 'assets/site.css'))
  const preview = previewFromEnv(env)

  await rm(outDir, { recursive: true, force: true })
  await mkdir(path.join(outDir, 'assets'), { recursive: true })

  // The stylesheet name carries the first 8 hex characters of its own sha256,
  // so the bytes and the name can never disagree: unchanged css keeps its name
  // and stays cached, changed css gets a new one and cannot be served stale.
  const cssName = `site.${sha256(css).slice(0, 8)}.css`
  await writeFile(path.join(outDir, 'assets', cssName), css)

  const written = []

  for (const page of content.pages) {
    const depth = page.slug === 'index' ? '' : '../'
    const html = fill(layout, {
      site_name: escapeHtml(content.site.name),
      title: escapeHtml(page.title),
      description: escapeHtml(page.description ?? content.site.description),
      css_href: `${depth}assets/${cssName}`,
      home_href: relativeHref(page.slug, 'index'),
      nav: renderNav(content.pages, page.slug),
      banner: renderBanner(preview),
      intro: escapeHtml(page.intro ?? ''),
      sections: renderSections(page.sections),
      footer: escapeHtml(content.site.footer),
      preview_sha: preview ? escapeHtml(preview.sha) : '',
    })
    const target = path.join(outDir, pagePath(page.slug))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, html)
    written.push({ path: pagePath(page.slug), bytes: Buffer.byteLength(html) })
  }

  // 404.html sits at the root of whatever directory the site is published into,
  // which is how a deleted preview answers with 404 instead of the host's page.
  const notFound = fill(layout, {
    site_name: escapeHtml(content.site.name),
    title: 'Not here',
    description: 'This preview does not exist any more.',
    css_href: `assets/${cssName}`,
    home_href: './',
    nav: renderNav(content.pages, 'index', ''),
    banner: renderBanner(preview),
    intro: 'This preview has been removed, or the link was never published.',
    sections: renderSections([
      {
        paragraphs: [
          'A preview lives only while its pull request is open. When the pull request closes, the workflow deletes this directory and the URL answers 404.',
        ],
      },
    ]),
    footer: escapeHtml(content.site.footer),
    preview_sha: preview ? escapeHtml(preview.sha) : '',
  })
  await writeFile(path.join(outDir, '404.html'), notFound)
  written.push({ path: '404.html', bytes: Buffer.byteLength(notFound) })

  // Every number in the manifest is read back from disk after writing, so the
  // manifest cannot disagree with what is actually in the directory.
  const files = []
  for (const entry of written) {
    const bytes = await readFile(path.join(outDir, entry.path))
    files.push({ path: entry.path, bytes: bytes.byteLength, sha256: sha256(bytes) })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))

  const manifest = {
    built_at: preview ? preview.builtAt : new Date().toISOString(),
    preview: preview
      ? { pr: preview.pr, sha: preview.sha, branch: preview.branch, repo: preview.repo }
      : null,
    stylesheet: `assets/${cssName}`,
    file_count: files.length,
    total_bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    files,
  }
  await writeFile(path.join(outDir, '_preview.json'), JSON.stringify(manifest, null, 2) + '\n')

  return { outDir, manifest, preview }
}

function summary({ manifest, preview }) {
  const lines = []
  lines.push(`built ${manifest.file_count} files, ${manifest.total_bytes.toLocaleString('en-US')} bytes`)
  for (const file of manifest.files) {
    lines.push(`  ${file.path.padEnd(22)} ${String(file.bytes).padStart(6)}  ${file.sha256.slice(0, 12)}`)
  }
  lines.push(`  ${manifest.stylesheet}`)
  lines.push(
    preview
      ? `preview: PR #${preview.pr}, commit ${preview.sha}, branch ${preview.branch}, built ${preview.builtAt}`
      : 'no PREVIEW_PR set: plain build, no banner',
  )
  return lines.join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const result = await buildSite()
  console.log(summary(result))
}
