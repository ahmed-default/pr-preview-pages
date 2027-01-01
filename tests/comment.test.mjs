import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'

import { MARKER, commentBody, upsertComment } from '../deploy/comment.mjs'
import { createClient } from '../deploy/publish-pages.mjs'

// Just the three issue-comment endpoints, in memory.
async function fakeIssues({ comments = [] } = {}) {
  const state = { comments: comments.map((comment, index) => ({ id: 100 + index, ...comment })), requests: [], nextId: 500 }

  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const payload = body === '' ? null : JSON.parse(body)
    const route = new URL(request.url, 'http://127.0.0.1').pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')
    state.requests.push({ method: request.method, route, payload })
    const send = (status, json) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(json))
    }

    if (request.method === 'GET' && /^\/issues\/\d+\/comments$/.test(route)) {
      return send(200, state.comments)
    }
    if (request.method === 'POST' && /^\/issues\/\d+\/comments$/.test(route)) {
      const comment = { id: state.nextId++, body: payload.body, html_url: `https://github.test/comment/${state.nextId}` }
      state.comments.push(comment)
      return send(201, comment)
    }
    if (request.method === 'PATCH' && /^\/issues\/comments\/\d+$/.test(route)) {
      const id = Number(route.split('/').at(-1))
      const comment = state.comments.find((entry) => entry.id === id)
      comment.body = payload.body
      return send(200, comment)
    }
    send(404, { message: 'Not Found' })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  const { port } = server.address()
  return {
    state,
    client: createClient({ api: `http://127.0.0.1:${port}`, token: 'test-token', repo: 'a/b' }),
  }
}

const BODY = commentBody({
  url: 'https://ahmed-default.github.io/pr-preview-pages/previews/pr-7/',
  sha: '1a2b3c4d5e6f',
  commit: '9f8e7d6c5b4a',
  files: 4,
  bytes: 6574,
})

test('the first run creates one comment with the url and the commit', async () => {
  const github = await fakeIssues()
  const result = await upsertComment({ client: github.client, pr: 7, body: BODY })

  assert.equal(result.action, 'created')
  assert.equal(github.state.comments.length, 1)
  assert.match(github.state.comments[0].body, /previews\/pr-7\//)
  assert.match(github.state.comments[0].body, /1a2b3c4/)
})

test('a second run edits that comment instead of adding another', async () => {
  const github = await fakeIssues()
  await upsertComment({ client: github.client, pr: 7, body: BODY })
  const next = commentBody({
    url: 'https://ahmed-default.github.io/pr-preview-pages/previews/pr-7/',
    sha: 'ffffffffffff',
    commit: 'eeeeeeeeeeee',
    files: 4,
    bytes: 6600,
  })
  const result = await upsertComment({ client: github.client, pr: 7, body: next })

  assert.equal(result.action, 'updated')
  assert.equal(github.state.comments.length, 1)
  assert.match(github.state.comments[0].body, /fffffff/)
  assert.doesNotMatch(github.state.comments[0].body, /1a2b3c4/)
})

test('a comment with somebody else words is left alone', async () => {
  const github = await fakeIssues({ comments: [{ body: 'looks good to me' }] })
  const result = await upsertComment({ client: github.client, pr: 7, body: BODY })

  assert.equal(result.action, 'created')
  assert.equal(github.state.comments.length, 2)
  assert.equal(github.state.comments[0].body, 'looks good to me')
})

test('an unchanged body is not written again', async () => {
  const github = await fakeIssues()
  await upsertComment({ client: github.client, pr: 7, body: BODY })
  const writesBefore = github.state.requests.filter((request) => request.method !== 'GET').length
  const result = await upsertComment({ client: github.client, pr: 7, body: BODY })

  assert.equal(result.action, 'unchanged')
  assert.equal(github.state.requests.filter((request) => request.method !== 'GET').length, writesBefore)
})

test('the marker is in the body, so the next run can find its own comment', () => {
  assert.ok(BODY.startsWith(MARKER))
  assert.match(BODY, /\*\*https:\/\/ahmed-default\.github\.io\/pr-preview-pages\/previews\/pr-7\/\*\*/)
  assert.match(BODY, /deleted when the pull request closes/)
})

test('a body with no url says so instead of linking nowhere', () => {
  const body = commentBody({ url: '', sha: 'abc', files: 0, bytes: 0 })
  assert.match(body, /No preview URL/)
  assert.doesNotMatch(body, /\]\(\)/)
})
