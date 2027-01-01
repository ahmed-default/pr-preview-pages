# The same URL follows the pull request, and disappears with it

Continues `1-first-preview.md`. Same pull request, same URL.

## A second push moves the preview, not the link

Commit `6df3e81` on `preview/what-a-preview-is-for` changed one sentence of the
home page intro. The workflow ran again:

Run: https://github.com/ahmed-default/pr-preview-pages/actions/runs/53120948976
Head commit `6df3e81`, green, `published 5 files, 10135 bytes into previews/pr-1, commit a46e085`.

The comment was **edited, not duplicated**. From the API, one comment exists on
the pull request:

| field | value |
| --- | --- |
| id | 8277745653 (the same id as the first run created) |
| created_at | 2027-01-01T09:15:17Z |
| updated_at | 2027-01-01T09:43:59Z |
| body now says | `built from 6df3e81`, `5 files, 10135 bytes`, `commit a46e085` |

The URL did not change. What it served did:

| what | before the push | after the push |
| --- | --- | --- |
| `/previews/pr-1/` | 200, 3298 bytes | 200, 3337 bytes |
| manifest `built_at` | 2027-01-01 09:14 UTC | 2027-01-01 09:43 UTC |
| manifest `preview.sha` | 7884e9a | 6df3e81 |
| intro line | `...not from main.` | `...not from main, and it says which commit it came from.` |

A reviewer who kept the tab open is now looking at the new commit, not at a
stale copy of the old one.

## Closing the pull request deletes the preview

Pull request #1 was closed (not merged) at 09:45 UTC, with a comment saying why.
The workflow ran once more, and only the cleanup job did anything:

Run: https://github.com/ahmed-default/pr-preview-pages/actions/runs/53121149216
Event `pull_request`, action `closed`.

| job | result |
| --- | --- |
| `cleanup` | success: `delete previews/pr-1` |
| `preflight`, `build`, `publish`, `cloudflare`, `comment` | skipped |

The `gh-pages` branch afterwards, from the git tree API:

```
.nojekyll
```

One entry. The preview directory is gone, and the branch that holds published
output is empty again, which is what it should be when no pull request is open.

Then the URL, from outside GitHub, four times over one minute:

| attempt | status | bytes |
| --- | --- | --- |
| 1 | 404 | 9379 |
| 2 | 404 | 9379 |
| 3 | 404 | 9379 |
| 4 | 404 | 9379 |

9379 bytes is GitHub Pages' own 404 page: the site's own `404.html` lived inside
the deleted directory, so there is nothing left on the branch to serve it.

## What this proves and what it does not

Proves: a real pull request got a real URL, the URL followed the pull request's
commit through a second push while staying the same address, one comment
carried the current URL both times, and closing the pull request removed the
published files and left a 404.

Does not prove: a Cloudflare Pages deployment (there is no Cloudflare account
behind this repository, so that job is skipped on every run), a pull request
from a fork (the token in a fork's run cannot write to the base repository), or
anything about production, which this repository does not deploy at all.
