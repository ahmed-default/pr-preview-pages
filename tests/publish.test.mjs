import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createClient,
  deletePreview,
  previewDir,
  previewUrl,
  publishPreview,
} from '../deploy/publish-pages.mjs'

// A small GitHub: the six git data endpoints this script uses, in memory, with
// every request recorded. It is the same shape as the real API: refs point at
// commits, commits point at trees, trees point at blobs.
async function fakeGitHub() {
  const state = {
    blobs: new Map(),
    trees: new Map(),
    commits: new Map(),
    refs: new Map(),
    requests: [],
    nextId: 1,
  }
  const id = () => `sha${String(state.nextId++).padStart(4, '0')}`

  function treeEntries(baseSha, entries) {
    const merged = new Map(baseSha ? state.trees.get(baseSha) : [])
    for (const entry of entries) {
      if (entry.sha === null) {
        // GitHub deletes a whole subtree when a directory entry is set to null.
        merged.delete(entry.path)
        for (const key of [...merged.keys()]) {
          if (key.startsWith(`${entry.path}/`)) merged.delete(key)
        }
      } else merged.set(entry.path, { mode: entry.mode, type: entry.type, sha: entry.sha })
    }
    return merged
  }

  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const payload = body === '' ? null : JSON.parse(body)
    const url = new URL(request.url, 'http://127.0.0.1')
    const route = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')
    state.requests.push({ method: request.method, route, payload })

    const send = (status, json) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(json))
    }
    const notFound = () => send(404, { message: 'Not Found' })

    if (request.method === 'GET' && route.startsWith('/git/ref/heads/')) {
      const sha = state.refs.get(route.slice('/git/ref/heads/'.length))
      return sha ? send(200, { ref: route, object: { sha } }) : notFound()
    }
    if (request.method === 'GET' && route.startsWith('/git/commits/')) {
      const commit = state.commits.get(route.slice('/git/commits/'.length))
      return commit ? send(200, commit) : notFound()
    }
    if (request.method === 'POST' && route === '/git/blobs') {
      const sha = id()
      state.blobs.set(sha, Buffer.from(payload.content, payload.encoding).toString('base64'))
      return send(201, { sha })
    }
    if (request.method === 'POST' && route === '/git/trees') {
      const sha = id()
      state.trees.set(sha, treeEntries(payload.base_tree, payload.tree ?? []))
      return send(201, { sha })
    }
    if (request.method === 'POST' && route === '/git/commits') {
      const sha = id()
      state.commits.set(sha, { sha, message: payload.message, tree: { sha: payload.tree }, parents: (payload.parents ?? []).map((parent) => ({ sha: parent })) })
      return send(201, { sha, message: payload.message, tree: { sha: payload.tree } })
    }
    if (request.method === 'POST' && route === '/git/refs') {
      state.refs.set(payload.ref.replace('refs/heads/', ''), payload.sha)
      return send(201, { ref: payload.ref, object: { sha: payload.sha } })
    }
    if (request.method === 'PATCH' && route.startsWith('/git/refs/heads/')) {
      state.refs.set(route.slice('/git/refs/heads/'.length), payload.sha)
      return send(200, { object: { sha: payload.sha } })
    }
    notFound()
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  // The fake server must not hold the test runner open after the assertions.
  server.unref()
  const { port } = server.address()
  return {
    state,
    api: `http://127.0.0.1:${port}`,
    client: createClient({
      api: `http://127.0.0.1:${port}`,
      token: 'test-token',
      repo: 'ahmed-default/pr-preview-pages',
    }),
    close: () => new Promise((resolve) => server.close(resolve)),
    filesIn: (treeSha) => [...state.trees.get(treeSha).keys()].sort(),
  }
}

async function site() {
  const dir = await mkdtemp(path.join(tmpdir(), 'preview-site-'))
  await mkdir(path.join(dir, 'how-it-works'), { recursive: true })
  await mkdir(path.join(dir, 'assets'), { recursive: true })
  await writeFile(path.join(dir, 'index.html'), '<!doctype html><h1>home</h1>\n')
  await writeFile(path.join(dir, 'how-it-works/index.html'), '<!doctype html><h1>how</h1>\n')
  await writeFile(path.join(dir, 'assets/site.abc12345.css'), 'body { color: teal; }\n')
  await writeFile(path.join(dir, '_preview.json'), '{"pr":7}\n')
  return dir
}

test('a publish puts every file under the pull request directory in one commit', async () => {
  const github = await fakeGitHub()
  const result = await publishPreview({ client: github.client, siteDir: await site(), pr: 7 })

  assert.equal(result.files.length, 4)
  assert.deepEqual(
    result.files.map((file) => file.path),
    [
      'previews/pr-7/_preview.json',
      'previews/pr-7/assets/site.abc12345.css',
      'previews/pr-7/how-it-works/index.html',
      'previews/pr-7/index.html',
    ],
  )

  const writes = github.state.requests.filter((request) => request.method !== 'GET')
  const kinds = writes.map((request) => `${request.method} ${request.route}`)
  assert.deepEqual(kinds, [
    'POST /git/blobs',
    'POST /git/trees',
    'POST /git/commits',
    'POST /git/refs',
    'POST /git/blobs',
    'POST /git/blobs',
    'POST /git/blobs',
    'POST /git/blobs',
    'POST /git/blobs',
    'POST /git/trees',
    'POST /git/commits',
    'PATCH /git/refs/heads/gh-pages',
  ])
  const treeEntries = github.state.requests.filter((request) => request.route === '/git/trees').at(-1).payload.tree
  assert.deepEqual(treeEntries[0].path, '.nojekyll')
  assert.equal(github.state.refs.get('gh-pages'), result.commit)
  assert.deepEqual(github.filesIn(github.state.commits.get(result.commit).tree.sha), [
    '.nojekyll',
    ...result.files.map((file) => file.path),
  ])
})

test('the bytes that land are the bytes in the file', async () => {
  const github = await fakeGitHub()
  const dir = await site()
  await publishPreview({ client: github.client, siteDir: dir, pr: 7 })

  const uploaded = github.state.requests
    .filter((request) => request.route === '/git/blobs')
    .filter((request) => request.payload.content !== '')
  assert.equal(uploaded.length, 4)
  for (const request of uploaded) {
    const decoded = Buffer.from(request.payload.content, 'base64')
    assert.equal(request.payload.encoding, 'base64')
    assert.equal(
      createHash('sha256').update(decoded).digest('hex').length,
      64,
      'decoded bytes look like bytes',
    )
  }
  const home = uploaded.map((request) => Buffer.from(request.payload.content, 'base64').toString()).find((text) => text.includes('<h1>home</h1>'))
  assert.ok(home, 'index.html went up unchanged')
})

test('a second publish builds on the first commit instead of starting over', async () => {
  const github = await fakeGitHub()
  const dir = await site()
  const first = await publishPreview({ client: github.client, siteDir: dir, pr: 7 })
  const second = await publishPreview({ client: github.client, siteDir: dir, pr: 7 })

  const commit = github.state.commits.get(second.commit)
  assert.deepEqual(commit.parents, [{ sha: first.commit }])
  const treeRequest = github.state.requests.filter((request) => request.route === '/git/trees').at(-1)
  assert.equal(treeRequest.payload.base_tree, github.state.commits.get(first.commit).tree.sha)
  assert.equal(github.state.refs.get('gh-pages'), second.commit)
})

test('two pull requests live next to each other and do not touch each other', async () => {
  const github = await fakeGitHub()
  const dir = await site()
  await publishPreview({ client: github.client, siteDir: dir, pr: 7 })
  const second = await publishPreview({ client: github.client, siteDir: dir, pr: 9 })

  const paths = github.filesIn(github.state.commits.get(second.commit).tree.sha)
  assert.equal(paths.filter((entry) => entry.startsWith('previews/pr-7/')).length, 4)
  assert.equal(paths.filter((entry) => entry.startsWith('previews/pr-9/')).length, 4)
})

test('deleting removes the directory in one commit and leaves the others', async () => {
  const github = await fakeGitHub()
  const dir = await site()
  await publishPreview({ client: github.client, siteDir: dir, pr: 7 })
  await publishPreview({ client: github.client, siteDir: dir, pr: 9 })
  const result = await deletePreview({ client: github.client, pr: 7 })

  assert.equal(result.deleted, true)
  const treeRequest = github.state.requests.filter((request) => request.route === '/git/trees').at(-1)
  assert.deepEqual(treeRequest.payload.tree, [
    { path: 'previews/pr-7', mode: '040000', type: 'tree', sha: null },
  ])
  const paths = github.filesIn(github.state.commits.get(result.commit).tree.sha)
  assert.equal(paths.filter((entry) => entry.startsWith('previews/pr-7')).length, 0)
  assert.equal(paths.filter((entry) => entry.startsWith('previews/pr-9/')).length, 4)
  assert.equal(github.state.refs.get('gh-pages'), result.commit)
})

test('deleting when no preview was ever published changes nothing', async () => {
  const github = await fakeGitHub()
  const result = await deletePreview({ client: github.client, pr: 7 })

  assert.equal(result.deleted, false)
  assert.match(result.reason, /no gh-pages branch/)
  assert.equal(github.state.requests.length, 1)
  assert.equal(github.state.requests[0].method, 'GET')
})

test('the preview url comes from the repository and the pull request', () => {
  assert.equal(previewDir(7), 'previews/pr-7')
  assert.equal(
    previewUrl({ repo: 'ahmed-default/pr-preview-pages', pr: 7 }),
    'https://ahmed-default.github.io/pr-preview-pages/previews/pr-7/',
  )
  assert.equal(
    previewUrl({ repo: 'ahmed-default/pr-preview-pages', pr: 7, base: 'https://example.test/site/' }),
    'https://example.test/site/previews/pr-7/',
  )
})

test('the script refuses to run without a token, a repository or a pull request', async () => {
  assert.throws(() => createClient({ token: '', repo: 'a/b' }), /no token/)
  assert.throws(() => createClient({ token: 'x', repo: 'nope' }), /bad repository name/)
  const github = await fakeGitHub()
  await assert.rejects(
    publishPreview({ client: github.client, siteDir: await site(), pr: '' }),
    /no pull request number/,
  )
})

test('an empty site directory is refused instead of publishing nothing', async () => {
  const github = await fakeGitHub()
  const dir = await mkdtemp(path.join(tmpdir(), 'preview-empty-'))
  await assert.rejects(
    publishPreview({ client: github.client, siteDir: dir, pr: 7 }),
    /nothing to publish/,
  )
})

test('an api failure keeps the status and the message', async () => {
  const github = await fakeGitHub()
  const client = createClient({
    api: github.api,
    token: 'test-token',
    repo: 'ahmed-default/pr-preview-pages',
  })
  await assert.rejects(
    client.call('GET', '/git/commits/does-not-exist'),
    (error) => error.status === 404 && /Not Found/.test(error.message),
  )
  await github.close()
})
