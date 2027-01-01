#!/usr/bin/env node
// Put the preview URL on the pull request, in one comment that is edited in place.
//
// A pull request can collect dozens of pushes. One comment that always shows the
// current URL and the commit it belongs to is readable; thirty comments with
// thirty stale URLs are not. The comment is found by a marker in its own body,
// so this script never needs to remember an id between runs.

import { pathToFileURL } from 'node:url'

import { createClient } from './publish-pages.mjs'

export const MARKER = '<!-- pr-preview-pages -->'

export function commentBody({ url, sha, commit, files, bytes, provider = 'GitHub Pages' }) {
  const shortSha = String(sha ?? '').slice(0, 7) || 'unknown'
  const lines = [
    MARKER,
    '### Preview for this pull request',
    '',
    url ? `**${url}**` : '_No preview URL: the publish step did not run._',
    '',
    `- built from \`${shortSha}\``,
    `- ${files} files, ${bytes} bytes`,
    `- published by the \`preview\` workflow on ${provider}${commit ? `, commit \`${String(commit).slice(0, 7)}\`` : ''}`,
    '',
    'This comment is edited on every push, so it always points at the current commit.',
    'The preview is deleted when the pull request closes.',
  ]
  return lines.join('\n')
}

export async function upsertComment({ client, pr, body, marker = MARKER } = {}) {
  if (!pr) throw new Error('no pull request number')
  const comments = await client.call('GET', `/issues/${pr}/comments?per_page=100`)
  const mine = comments.find((comment) => (comment.body ?? '').includes(marker))

  if (!mine) {
    const created = await client.call('POST', `/issues/${pr}/comments`, { body })
    return { action: 'created', id: created.id, url: created.html_url }
  }
  if (mine.body === body) return { action: 'unchanged', id: mine.id, url: mine.html_url }

  const updated = await client.call('PATCH', `/issues/comments/${mine.id}`, { body })
  return { action: 'updated', id: updated.id, url: updated.html_url }
}

async function main() {
  const pr = process.env.PREVIEW_PR
  if (!pr) throw new Error('no PREVIEW_PR set')
  const client = createClient({
    api: process.env.GH_API,
    token: process.env.GITHUB_TOKEN,
    repo: process.env.GITHUB_REPOSITORY,
  })
  const body = commentBody({
    url: process.env.PREVIEW_URL || '',
    sha: process.env.PREVIEW_SHA,
    commit: process.env.PREVIEW_COMMIT,
    files: process.env.PREVIEW_FILES || '0',
    bytes: process.env.PREVIEW_BYTES || '0',
    provider: process.env.PREVIEW_PROVIDER || 'GitHub Pages',
  })
  const result = await upsertComment({ client, pr, body })
  console.log(`${result.action} comment ${result.id} on pull request ${pr}`)
  console.log(result.url)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
