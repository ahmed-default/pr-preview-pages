# One pull request, one URL

Pull request: https://github.com/ahmed-default/pr-preview-pages/pull/1
Branch: `preview/what-a-preview-is-for`, opened 2027-01-01 09:11 UTC.

Everything below was printed by a GitHub Actions run or read back from the
published site. Nothing here was typed from memory.

## The first run failed, and that is the interesting part

Run: https://github.com/ahmed-default/pr-preview-pages/actions/runs/53117623550
Job `publish`, step `publish into previews/pr-1`:

```
Error: POST /git/trees answered 422: Invalid tree info
    at Object.call (file:///home/runner/work/pr-preview-pages/pr-preview-pages/deploy/publish-pages.mjs:50:21)
    at async startBranch (file:///home/runner/work/pr-preview-pages/pr-preview-pages/deploy/publish-pages.mjs:89:16)
    at async publishPreview (file:///home/runner/work/pr-preview-pages/pr-preview-pages/deploy/publish-pages.mjs:105:49)
Error: Process completed with exit code 1.
```

The first publish has to create the `gh-pages` branch, and the script tried to
start it with a commit holding an empty tree. The git data API refuses that: a
commit needs at least one entry.

The fix was not to invent a placeholder file. A Pages branch needs `.nojekyll`
anyway, because without it Pages runs the published files through Jekyll, and
Jekyll silently drops every path that starts with an underscore, which is
exactly the name of the `_preview.json` manifest. So the branch now starts with
that one empty file, and every publish keeps it in the tree.

Fix commits: `8da8cae` (the publisher) and `943c484` (the test that now expects the file).

## The run that published

Run: https://github.com/ahmed-default/pr-preview-pages/actions/runs/53117917625
Head commit `7884e9a`, all jobs green:

| job | what it did |
| --- | --- |
| `preflight` | printed `No Cloudflare credentials: this preview deploys to GitHub Pages only.` |
| `build` | 25 tests, then `node build.mjs` with `PREVIEW_PR=1`, and uploaded `site/` as an artifact |
| `publish` | `published 5 files, 10096 bytes into previews/pr-1, commit 7cb028c` |
| `cloudflare` | skipped: the two secrets do not exist |
| `comment` | `created comment 8277745653 on pull request 1` |

The comment the workflow wrote (created 2027-01-01 09:15:17 UTC):

```
### Preview for this pull request

**https://ahmed-default.github.io/pr-preview-pages/previews/pr-1/**

- built from `7884e9a`
- 5 files, 10096 bytes
- published by the `preview` workflow on GitHub Pages, commit `7cb028c`
```

Five files because the publisher counts everything it uploads: `index.html`,
`how-it-works/index.html`, `404.html`, `assets/site.63ccbab5.css` and
`_preview.json`.

## What the URL actually served

GitHub Pages had to be switched on for the repository first (Settings, Pages,
source: the `gh-pages` branch, `/` root). Its own `pages build and deployment`
run for commit `7cb028c` finished at 09:16 UTC.

Then, over plain HTTP from outside GitHub:

| path | status | bytes |
| --- | --- | --- |
| `/previews/pr-1/` | 200 | 3298 |
| `/previews/pr-1/how-it-works/` | 200 | 2535 |
| `/previews/pr-1/_preview.json` | 200 | 737 |

The manifest that page served:

```json
{
  "built_at": "2027-01-01 09:14 UTC",
  "preview": {
    "pr": 1,
    "sha": "7884e9a",
    "branch": "preview/what-a-preview-is-for",
    "repo": "ahmed-default/pr-preview-pages"
  },
  "stylesheet": "assets/site.63ccbab5.css",
  "file_count": 3,
  "total_bytes": 7116
}
```

`file_count: 3` counts the pages and the 404 file the build wrote. The
stylesheet and the manifest itself are not in that list, which is why the
publisher's count of 5 is the one that appears in the comment.

The banner at the top of the served page read:

```
PREVIEW   pull request #1   commit 7884e9a   branch preview/what-a-preview-is-for   built 2027-01-01 09:14 UTC
```

`_preview.json` answering 200 is the check that `.nojekyll` did its job. Without
it the file would be a 404 on a Pages branch.
