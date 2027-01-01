# pr-preview-pages

Every pull request gets its own preview URL, built from that pull request's
commit and published by GitHub Actions, linked in one comment on the pull
request and deleted when the pull request closes.

The build is not the point. `curl` and a static file do the build. The part
worth writing down is what a preview does when the pull request moves: the URL
has to stay the same, the page has to follow the newest commit, the comment has
to stay one comment, and the copy has to disappear when the pull request is
done. Every number below was printed by a real run or read back from the
published site.

## The result

Pull request [#1](https://github.com/ahmed-default/pr-preview-pages/pull/1) got
this URL, and the workflow put it on the pull request by itself:

```
https://ahmed-default.github.io/pr-preview-pages/previews/pr-1/
```

| moment | run | what happened |
| --- | --- | --- |
| first push | [53117917625](https://github.com/ahmed-default/pr-preview-pages/actions/runs/53117917625) | published 5 files, 10096 bytes as commit `7cb028c`; comment 8277745653 created at 09:15:17 UTC |
| the URL | | 200, 3298 bytes; banner: `pull request #1 · commit 7884e9a · built 2027-01-01 09:14 UTC` |
| second push | [53120948976](https://github.com/ahmed-default/pr-preview-pages/actions/runs/53120948976) | same comment edited at 09:43:59 UTC, same id; URL unchanged, now serving `6df3e81`, 200, 3337 bytes |
| closed | [53121149216](https://github.com/ahmed-default/pr-preview-pages/actions/runs/53121149216) | cleanup job deleted `previews/pr-1`; the `gh-pages` branch holds one file again, `.nojekyll` |
| after close | | the URL answers 404, four checks over a minute |

Both runs and the checks are written up in `evidence/`, each with its run URL.

## Why one directory per pull request

A reviewer who has to check out a branch, install Node and run a build is not
going to review the change on the bus. A link opens on a phone.

The link also has to be the right link. A preview built from an older commit
than the one under review is worse than no preview, which is why the page
carries its own commit in a banner, why a push rebuilds and overwrites the same
directory, and why the comment is edited instead of added to.

And an open preview is a copy of unfinished work on a public URL. When the pull
request closes, nobody needs it, so the workflow deletes it.

## How it works

Four steps, one workflow file, no service to sign up for.

**1. Build.** `node build.mjs` reads `content/pages.json` and
`templates/layout.html`, writes `site/`, and names the stylesheet after the
first eight characters of its own sha256. Same bytes, same name, so it stays
cached; different bytes, different name, so it cannot be served stale. The
preview variables (`PREVIEW_PR`, `PREVIEW_SHA`, `PREVIEW_BRANCH`, `PREVIEW_REPO`,
`PREVIEW_BUILT_AT`) become the banner and the `_preview.json` manifest. With no
`PREVIEW_PR` the same script builds a plain site with no banner, which is how
one script serves both main and a preview.

**2. Publish.** `node deploy/publish-pages.mjs` commits `site/` into
`previews/pr-<n>/` on the `gh-pages` branch through the git data API: one blob
per file, one tree, one commit, one ref update. A half-uploaded preview is
never visible, because the directory appears in a single commit or not at all.
Deleting is the same shape with the directory set to null.

The branch starts with `.nojekyll`. That is not decoration: without it, Pages
runs the branch through Jekyll, and Jekyll drops every path starting with an
underscore, which would silently 404 the `_preview.json` manifest. The first
attempt at this failed differently and taught the same lesson from the other
side: the git data API refuses a commit with an empty tree (422, "Invalid tree
info"), so the branch cannot start from nothing, and `.nojekyll` is the one file
that belongs there anyway.

**3. Comment.** `node deploy/comment.mjs` looks through the pull request's
comments for the marker `<!-- pr-preview-pages -->`, edits that comment if it
exists and creates it if it does not. Fifteen pushes, one comment, always the
current URL and commit.

**4. Delete on close.** The same publisher runs with `PREVIEW_MODE=delete` when
the pull request closes, merged or not.

## Running it yourself

```console
$ node build.mjs                                  # plain build, no banner
$ PREVIEW_PR=7 PREVIEW_SHA=$(git rev-parse HEAD) \
  PREVIEW_BRANCH=my-branch node build.mjs         # the preview build
$ node --test tests/*.test.mjs                    # 25 tests
```

Publishing needs a token that can write to the repository:

```console
$ export GITHUB_TOKEN=...            # a token with contents: write
$ export GITHUB_REPOSITORY=owner/name
$ export PREVIEW_PR=7
$ node deploy/publish-pages.mjs                    # publish site/ into previews/pr-7
$ PREVIEW_MODE=delete node deploy/publish-pages.mjs # remove it again
```

In Actions, `GITHUB_TOKEN` and `GITHUB_REPOSITORY` are already there; the
workflow asks for `contents: write` and `pull-requests: write` and nothing else.

## The files

```
build.mjs                     the site: pages, hashed stylesheet, banner, manifest
content/pages.json            the two pages, as data
templates/layout.html         the page template
assets/site.css               one stylesheet, light and dark
deploy/publish-pages.mjs      one commit per publish, one commit per delete
deploy/comment.mjs            one comment, edited in place
tests/build.test.mjs          nine tests: manifest numbers, banner, escaping, links
tests/publish.test.mjs        ten tests against a fake GitHub API
tests/comment.test.mjs        six tests: created, updated, unchanged, not mine
.github/workflows/preview.yml the whole pipeline, one file
evidence/                     the two runs above, with their numbers
```

## What this does not prove

- **No Cloudflare Pages deployment ever ran.** The workflow has the job, gated
  on `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the preflight job
  prints `No Cloudflare credentials: this preview deploys to GitHub Pages only.`
  on every run. Turning it on is two repository secrets and nothing else, but
  until somebody does that, the Cloudflare path is unproven code.
- **Pull requests from forks are not covered.** A workflow run from a fork gets
  a read-only token, so it cannot publish to the base repository or comment on
  the pull request. This repository is set up for branches in the same
  repository, which is what it uses.
- **There is no production deployment.** Nothing here publishes `main`. The
  `gh-pages` branch only ever holds preview directories, which is why it is
  empty again after the pull request closed.
- **Pages is one site per repository.** Previews live under one host and one
  path prefix, so a preview cannot set its own headers or its own domain, and
  `https://ahmed-default.github.io/pr-preview-pages/` with no preview directory
  is a 404 by design.
- **The previews are public.** The repository is public, so every preview URL
  is public for as long as its pull request is open. For a private repository
  this design needs a different host.

## CI

One workflow, `preview`, on `pull_request` (opened, synchronize, reopened,
closed):

| job | when | what it does |
| --- | --- | --- |
| `preflight` | any action but closed | reports whether the Cloudflare secrets exist |
| `build` | any action but closed | 25 tests, then the preview build, then uploads `site/` |
| `publish` | after build | one commit into `previews/pr-<n>/`, then the run summary table |
| `cloudflare` | only with the two secrets | `wrangler pages deploy`, branch `pr-<n>` |
| `comment` | after publish | one comment, created or edited |
| `cleanup` | closed | deletes `previews/pr-<n>/` |

`concurrency: preview-pr-<n>` with `cancel-in-progress` means three quick pushes
do not fight over the same directory.
