#!/usr/bin/env node
// Publish the built site into a directory on a branch, or delete that directory.
//
// One publish is one commit. The git data API takes every blob, builds one tree
// and moves the branch once, so a half-uploaded preview is never visible: either
// the whole directory lands or nothing does. Deleting is the same shape with the
// directory set to null, so a closed pull request leaves one commit behind and
// no orphaned files.
//
// Node 20 and fetch. No dependencies, no GitHub client library.

import { appendFileSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_API = 'https://api.github.com'

export function previewDir(pr) {
  return `previews/pr-${pr}`
}

// Pages serves one site per repository from a subdirectory of the owner's host,
// so the preview URL is the same for every pull request except the last segment.
export function previewUrl({ repo, pr, base }) {
  if (base) return `${String(base).replace(/\/+$/, '')}/${previewDir(pr)}/`
  const [owner, name] = String(repo).split('/')
  return `https://${owner.toLowerCase()}.github.io/${name}/${previewDir(pr)}/`
}

export function createClient({ api = DEFAULT_API, token, repo, fetchImpl = globalThis.fetch } = {}) {
  if (!token) throw new Error('no token: set GITHUB_TOKEN')
  if (!repo || !String(repo).includes('/')) throw new Error(`bad repository name: ${repo}`)
  const base = `${String(api).replace(/\/+$/, '')}/repos/${repo}`

  async function call(method, route, body) {
    const response = await fetchImpl(`${base}${route}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    const payload = text === '' ? null : JSON.parse(text)
    if (!response.ok) {
      const error = new Error(
        `${method} ${route} answered ${response.status}: ${payload?.message ?? text}`,
      )
      error.status = response.status
      throw error
    }
    return payload
  }

  return { call }
}

async function listFiles(dir, prefix = '') {
  const out = []
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(full, `${prefix}${entry.name}/`)))
    else if (entry.isFile()) out.push({ path: `${prefix}${entry.name}`, full })
  }
  return out
}

async function head(client, branch) {
  try {
    const ref = await client.call('GET', `/git/ref/heads/${branch}`)
    const commit = await client.call('GET', `/git/commits/${ref.object.sha}`)
    return { commitSha: ref.object.sha, treeSha: commit.tree.sha }
  } catch (error) {
    if (error.status === 404) return null
    throw error
  }
}

// A branch has to hold a commit before it can hold anything else, and the git
// data API will not accept a commit with a completely empty tree. The one file
// that belongs on a Pages branch anyway is .nojekyll: without it Pages runs the
// output through Jekyll, which silently drops every path starting with an
// underscore, and the site publishes a _preview.json manifest.
async function startBranch(client, branch) {
  const nojekyll = await client.call('POST', '/git/blobs', { content: '', encoding: 'base64' })
  const tree = await client.call('POST', '/git/trees', {
    tree: [{ path: '.nojekyll', mode: '100644', type: 'blob', sha: nojekyll.sha }],
  })
  const commit = await client.call('POST', '/git/commits', {
    message: `start the ${branch} branch`,
    tree: tree.sha,
    parents: [],
  })
  await client.call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha })
  return { commitSha: commit.sha, treeSha: tree.sha }
}

export async function publishPreview({ client, siteDir, pr, branch = 'gh-pages', message } = {}) {
  if (!pr) throw new Error('no pull request number: this script only ever writes a preview directory')
  const files = await listFiles(siteDir)
  if (files.length === 0) throw new Error(`${siteDir} is empty, nothing to publish`)

  const dir = previewDir(pr)
  const base = (await head(client, branch)) ?? (await startBranch(client, branch))

  // .nojekyll goes up with every publish: it is one empty file, and its absence
  // is the difference between a preview that works and a preview missing files.
  const nojekyll = await client.call('POST', '/git/blobs', { content: '', encoding: 'base64' })
  const blobs = []
  for (const file of files) {
    const bytes = await readFile(file.full)
    const blob = await client.call('POST', '/git/blobs', {
      content: bytes.toString('base64'),
      encoding: 'base64',
    })
    blobs.push({
      path: `${dir}/${file.path}`,
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
      bytes: bytes.byteLength,
    })
  }

  const tree = await client.call('POST', '/git/trees', {
    base_tree: base.treeSha,
    tree: [
      { path: '.nojekyll', mode: '100644', type: 'blob', sha: nojekyll.sha },
      ...blobs.map(({ path: filePath, mode, type, sha }) => ({ path: filePath, mode, type, sha })),
    ],
  })
  const commit = await client.call('POST', '/git/commits', {
    message: message ?? `publish preview for pull request ${pr}`,
    tree: tree.sha,
    parents: [base.commitSha],
  })
  await client.call('PATCH', `/git/refs/heads/${branch}`, { sha: commit.sha, force: false })

  return {
    pr: Number(pr),
    dir,
    commit: commit.sha,
    files: blobs.map((blob) => ({ path: blob.path, bytes: blob.bytes, blob: blob.sha })),
    totalBytes: blobs.reduce((sum, blob) => sum + blob.bytes, 0),
  }
}

export async function deletePreview({ client, pr, branch = 'gh-pages', message } = {}) {
  if (!pr) throw new Error('no pull request number: this script only ever writes a preview directory')
  const dir = previewDir(pr)
  const base = await head(client, branch)
  if (!base) return { pr: Number(pr), dir, deleted: false, reason: `there is no ${branch} branch` }

  const tree = await client.call('POST', '/git/trees', {
    base_tree: base.treeSha,
    tree: [{ path: dir, mode: '040000', type: 'tree', sha: null }],
  })
  const commit = await client.call('POST', '/git/commits', {
    message: message ?? `delete preview for pull request ${pr}`,
    tree: tree.sha,
    parents: [base.commitSha],
  })
  await client.call('PATCH', `/git/refs/heads/${branch}`, { sha: commit.sha, force: false })
  return { pr: Number(pr), dir, deleted: true, commit: commit.sha }
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT
  if (file) appendFileSync(file, `${name}=${value}\n`)
}

async function main() {
  const pr = process.env.PREVIEW_PR
  if (!pr) throw new Error('no PREVIEW_PR set')
  const mode = process.env.PREVIEW_MODE || 'publish'
  const branch = process.env.PREVIEW_BRANCH_NAME || 'gh-pages'
  const repo = process.env.GITHUB_REPOSITORY
  const client = createClient({
    api: process.env.GH_API || DEFAULT_API,
    token: process.env.GITHUB_TOKEN,
    repo,
  })
  const url = previewUrl({ repo, pr, base: process.env.PAGES_BASE_URL })

  if (mode === 'delete') {
    const result = await deletePreview({ client, pr, branch })
    console.log(
      result.deleted
        ? `deleted ${result.dir} in commit ${result.commit.slice(0, 7)}`
        : `nothing to delete: ${result.reason}`,
    )
    setOutput('preview_url', '')
    return
  }

  const result = await publishPreview({
    client,
    siteDir: process.env.SITE_DIR || 'site',
    pr,
    branch,
  })
  console.log(
    `published ${result.files.length} files, ${result.totalBytes} bytes into ${result.dir}, commit ${result.commit.slice(0, 7)}`,
  )
  for (const file of result.files) {
    console.log(`  ${file.path}  ${String(file.bytes).padStart(5)}  ${file.blob.slice(0, 8)}`)
  }
  console.log(`preview url ${url}`)
  setOutput('preview_url', url)
  setOutput('preview_commit', result.commit)
  setOutput('preview_files', result.files.length)
  setOutput('preview_bytes', result.totalBytes)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
