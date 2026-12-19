# Alternate Git-Host Support

pair-review can review pull requests on self-hosted Git platforms that expose a
GitHub-compatible REST API. This guide explains how to configure pair-review
against such a host on a per-repository basis.

## When to Use This

Use alt-host configuration when you have repositories on a Git host that:

- Is **not** `github.com`.
- Exposes a GitHub-compatible REST API surface (e.g. `pulls.list`,
  `pulls.createReview`, `pulls.submitReview`).
- Does **not** implement GitHub's GraphQL API. (pair-review uses GraphQL by
  default against `github.com`; alt-hosts must use REST.)

If your repositories live on `github.com`, you do not need any of this — the
existing top-level `github_token` / `GITHUB_TOKEN` configuration continues to
work unchanged.

## Configuration Shape

All alt-host settings live under a per-repository entry in
`~/.pair-review/config.json`:

```jsonc
{
  "repos": {
    "owner/repo": {
      // Existing keys (path, worktree_directory, ...) still apply

      // REST API base URL for this host. When set, pair-review routes API
      // traffic for this repo to this host instead of api.github.com.
      "api_host": "https://althost.example/api/v3",

      // Whether every PR for this repo lives on the alt host (default true).
      // Set false for a "dual-host" repo whose PRs live on github.com OR the
      // alt host; pair-review then resolves the host per PR. Only meaningful
      // alongside api_host. See "Dual-Host Repositories" below.
      "exclusive": false,

      // Token resolution for this repo. Use exactly one of these.
      "token": "...",            // literal token
      "token_command": "...",    // shell command whose stdout is the token

      // Optional regex for matching pasted URLs to this repo entry.
      "url_pattern": "^https://althost\\.example/(?<owner>[^/]+)/(?<repo>[^/]+)/pull/(?<number>[0-9]+)",

      // Canonical git clone URL for this repository. Set this when the host's
      // API omits `base.repo.clone_url` from its pull request response —
      // without it pair-review falls back to a github.com URL. See
      // "clone_url" below.
      "clone_url": "https://althost.example/owner/repo.git",

      // Extra HTTP headers sent on every API request to api_host. See
      // "api_headers" below.
      "api_headers": { "X-Example-Agent": "my-tool" },

      // Per-area dispatch mode (see "Feature Areas" below).
      "features": {
        "pending_review_check": "rest",
        "stack_walker": "rest",
        "review_lifecycle": "rest",
        "pending_review_comments": "host"
      },

      // Optional UI link customisation (see "UI Links" below).
      "links": {
        "external": {
          "label": "Open on AltHost",
          "url_template": "https://althost.example/{owner}/{repo}/pull/{number}",
          "icon": "<svg xmlns=\"http://www.w3.org/2000/svg\" ...>...</svg>"
        },
        "github": false,
        "graphite": false
      }
    }
  }
}
```

### `api_host`

The REST API base URL for the host, e.g. `https://althost.example/api/v3`.
When this key is present, pair-review treats the repository as an alt-host
repo and dispatches API calls accordingly. By default this applies to every
PR of the repo; set `exclusive: false` (below) to make the host resolve per
PR instead.

When `api_host` is unset, the repo uses the default `github.com` behaviour
and all other alt-host keys are ignored.

### `exclusive`

Whether **every** PR for this repo lives on the alt host. Only meaningful
alongside `api_host` — setting it without `api_host` is a startup error, and
its value must be a boolean.

- **`exclusive: true`** (the default when the key is omitted) — the repo lives
  exclusively on the alt host. Every PR is resolved against `api_host`, exactly
  as before this key existed.
- **`exclusive: false`** — the repo is **dual-host**: some PRs live on
  `github.com` (or Graphite) and others on the alt host. pair-review resolves
  the host on a per-PR basis. See "Dual-Host Repositories" below for how the
  host is detected, stored, and used.

A repo configured with `api_host` and no `exclusive` key behaves identically
to earlier versions of pair-review — this feature is opt-in.

### `token` / `token_command`

Per-repo authentication. Provide one of:

- **`token`** — a literal access token string.
- **`token_command`** — a shell command whose standard output is the token
  (e.g. `gh auth token`, `op read op://vault/item/token`).

When neither is set, pair-review falls back to the top-level `github_token`
/ `github_token_command` / `GITHUB_TOKEN` resolution.

Per-repo tokens are cached separately per host, so a `github.com` token will
never be sent to an alt-host (or vice versa).

### `url_pattern`

A regular expression used to recognise URLs pasted on the command line and
resolve them to this repo entry. Use named capture groups for the three
canonical identifiers:

- `(?<owner>...)` — the owner / organisation name.
- `(?<repo>...)` — the repository name.
- `(?<number>...)` — the pull request number.

Anchor the pattern with `^` so it matches a whole URL rather than a
substring. Example:

```jsonc
"url_pattern": "^https://althost\\.example/(?<owner>[^/]+)/(?<repo>[^/]+)/pull/(?<number>[0-9]+)"
```

When a URL pasted on the CLI matches this pattern, pair-review uses the
captured groups as the canonical identifiers and looks up the repo entry by
its key (`owner/repo`) — regardless of how the URL was actually written.

Invalid regexes are reported with a clear error at startup.

A broad pattern is safe with respect to `github.com`. An `api_host`-bearing
`url_pattern` never claims a canonical `github.com` or Graphite URL, and when
pair-review knows a pull request lives on `github.com` — one listed by the
github.com search on the dashboard, opened from a `github.com` URL, or recorded
with a `github.com` web URL — it will not bind that pull request through an
entry that cannot serve `github.com`.

That rejection is narrow, and applies when both of these hold:

- the entry is exclusive alt-host (`api_host` without `exclusive: false`), and
- its config key differs from the pull request's own `owner/repo`, meaning the
  entry was matched by probing its `url_pattern` rather than by name.

Such an entry would otherwise claim every `owner/repo` its pattern can capture.
Pull requests it claims wrongly resolve to their own `owner/repo` instead, use
the standard GitHub credential chain, and render the default GitHub links.

A dual-host entry (`exclusive: false`) is always kept, because it does serve
`github.com` — including its local settings (`path`, `checkout_script`,
`pool_size`, `reset_script`).

An entry keyed **exactly** at the pull request's `owner/repo` is also kept, even
when exclusive: there the configuration asserts that this specific repository is
alt-host-only, and configuration wins over inference. If such a repository does
have `github.com` pull requests, set `exclusive: false` on it. Until you do,
pair-review refuses to bind them to `github.com` and reports it differently per
surface:

- **Web** (dashboard row, pasted URL, `?host=` on a review) — logs a warning
  naming `exclusive: false`, ignores the `github.com` hint, and continues
  against the alt host, so a click never fails with a server error.
- **CLI** (`pair-review <url>` and the headless paths) — fails fast before any
  network work with an error naming the same fix, since a command can afford a
  loud failure and a wrong-host fetch would only 404 later.

### `git_remote_pattern`

An optional escape-hatch regex for matching the git remote URL of a local
checkout to this repo entry. Without it, pair-review derives the expected
HTTPS and SSH remote URL shapes from `api_host` and the canonical
`owner/repo` config key — which works for hosts whose remote URLs follow
the standard `<host>/<owner>/<repo>(.git)?` layout. Use `git_remote_pattern`
for hosts that use a different remote URL layout (e.g. an extra
namespace segment, a path prefix, or a non-standard SSH form).

```jsonc
"git_remote_pattern": "^git@althost\\.example:scm/myteam/myproject(\\.git)?$"
```

The value is compiled as a JavaScript `RegExp` and tested against the git
remote URL with `RegExp#test`. If it matches, the canonical `owner/repo`
from the config key is used (named capture groups in this pattern are
ignored — the contract is "if the regex matches the remote URL, this
repo entry applies"). When set, it is tried BEFORE the derived
`api_host` patterns.

Invalid regexes are reported with a clear error at startup.

### `clone_url`

The canonical git clone URL for the repository, e.g.
`https://althost.example/owner/repo.git`.

pair-review normally reads this from the pull request response's
`base.repo.clone_url`. Some GitHub-compatible hosts omit that field. When it
is missing, pair-review falls back to `https://github.com/<owner>/<repo>.git`,
which for an alt-host repo is the wrong URL: it matches no local remote (so
the wrong remote is used to fetch the PR) and, when there is no local checkout
at all, it clones from github.com.

Setting `clone_url` fixes both. The configured value **wins over** the API's
`base.repo.clone_url` when both are present — it is your explicit statement of
where the git objects live. pair-review then uses it for two things:

1. **Choosing the fetch remote.** The value is compared against the URLs in
   `git remote -v` for the local checkout, after normalising case, a trailing
   `.git`, a trailing slash, and the `ssh://` vs. scp-like (`git@host:path`)
   forms. It is matched against *every* remote before the PR's `ssh_url` is
   considered — `ssh_url` still comes from the API, so a remote matching it
   must never outrank the one you named here, whatever the order
   `git remote -v` prints. When nothing matches either URL, pair-review falls
   back to `origin` (or the first non-managed remote) without modifying git
   config.
2. **Cloning.** When no local checkout, cached clone, or existing worktree is
   found, this is the URL pair-review clones from.

```jsonc
"clone_url": "https://althost.example/owner/repo.git"
```

Reopening a previously reviewed PR ("restore mode") replays stored metadata
instead of calling the API, so the configured value is applied to that stored
snapshot before the worktree is set up — a review captured before you added
`clone_url` picks it up on the next open.

The key is not restricted to alt-host repos — a github.com repo whose local
remotes point at a proxy or mirror URL can use it too — but it exists
primarily for alt hosts. For a **dual-host** repo (`exclusive: false`) it
describes the alt host only: the repo's github.com binding ignores it, since
github.com's API reports the correct `clone_url` itself. That applies to
restore mode too — a dual repo's PR recorded on github.com is not patched.

### `api_headers`

An object of extra HTTP headers that pair-review adds to every API request
it makes to this repo's `api_host`, reads and writes alike.
Use it when the host expects a header pair-review does not send by itself,
for example one naming the tool that posted a comment:

```jsonc
"api_headers": { "X-Example-Agent": "my-tool" }
```

- A configured header replaces any value pair-review would send under the
  same name (names are compared case-insensitively).
- `Authorization` cannot be set here: pair-review sets it from the repo's
  token.
- Entries are checked when the config loads. An entry whose name is not a
  valid header name, or whose value is not a string of printable ASCII
  characters (no CR, LF or other control characters), is dropped with a
  warning; the other entries still apply. A non-object `api_headers` is
  dropped whole, from that file only.
- Config files merge header by header: a file with higher precedence
  replaces a lower file's header of the same name, whatever casing either
  file uses, and keeps the lower file's other headers. Set
  `"api_headers": null` to clear all headers inherited from lower files.
- Headers go only to the alt host. For a **dual-host** repo
  (`exclusive: false`) the repo's github.com binding sends none of them.
- Like every other `repos` key, it can be set in any config file, including
  managed config and a project's `.pair-review/config.json`.

### `features`

Per-area dispatch mode. Each key selects how pair-review performs a given
operation for this repo. Allowed values:

- **`"graphql"`** — use GitHub's GraphQL API. Only valid when `api_host` is
  unset.
- **`"rest"`** — use GitHub's REST API. Available everywhere.
- **`"host"`** — use a host extension endpoint (see "Host Extensions"
  below). Only valid when `api_host` is set.

| Area | Default (no `api_host`) | Default (with `api_host`) | What it covers |
|---|---|---|---|
| `pending_review_check` | `graphql` | `rest` | Detecting an existing pending review for the current user. |
| `stack_walker` | `graphql` | `rest` | Walking parent/child PRs for stack-aware review. |
| `review_lifecycle` | `graphql` | `rest` | Creating, submitting, and deleting pending reviews. |
| `pending_review_comments` | `graphql` | `host` (see below) | Attaching inline comments to a pending review. |
| `review_comment_edit` | `graphql` | `rest` | Updating an existing review comment and listing one review's comments (including the author's pending comments). |

You only need to specify areas where you want to override the default for
the host kind. Omitted areas use the defaults above.

#### `review_comment_edit` endpoints (optional)

Editing a posted comment updates it in place; a missing or forbidden comment
is never recreated. The REST mode uses `PATCH
/repos/{owner}/{repo}/pulls/comments/{comment_id}`. Recovery lists all pages of
`GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/comments`,
not the PR-wide list (which omits unpublished comments).

For a host with different paths, select `"review_comment_edit": "host"` and
set `review_comment_edit_endpoint` (PATCH) and/or
`review_comment_edit_list_endpoint` (GET). Each template must start with a
single `/` and include all placeholders shown for its default path above.
The PATCH request body is `{ "body": "..." }`; its response is the updated
REST-shaped comment, including `id`, `node_id`, `html_url`, and the raw `body`.
The GET response is a REST-shaped comment array with standard `Link` pagination.
Both endpoints run through the bound host's authenticated Octokit client.
List rows must include author, reply identity, path, subject type, current and
original line/range positions, sides, and raw body for strict identity recovery.
Do not normalize whitespace in bodies. If a host omits identity fields, recovery
abstains rather than posting a duplicate.

On GitHub, GraphQL listing also reads the same review's REST comments to obtain
`side`/`start_side`, which the GraphQL comment type does not expose. Numeric-only
or node-only references are resolved with safe reads when necessary, never by
creating a replacement comment. An alt-host without GraphQL should retain its
REST comment/review IDs when using REST or host mode.

#### `pending_review_comments` requires `"host"` on alt-hosts

GitHub's REST API has no reliable way to attach inline comments to a
*pending* (draft) review in a single call — the documented per-comment
endpoint does not consistently anchor to the draft. For alt-hosts, the only
supported value for `pending_review_comments` is `"host"`, which routes
through the host extension contract described below.

Setting `"rest"` here on an `api_host`-configured repo will fail at the
workflow boundary when a draft review with comments is created. Setting
`"graphql"` is rejected at startup.

#### `pending_review_comments_endpoint` (optional)

If your host implements the extension contract at a non-default path,
override it per repo:

```jsonc
"features": {
  "pending_review_comments": "host",
  "pending_review_comments_endpoint": "/custom/path/{owner}/{repo}/pull/{pull_number}/draft/{review_id}/comments"
}
```

The placeholders `{owner}`, `{repo}`, `{pull_number}` (PR number), and
`{review_id}` are substituted at request time. If omitted, the default
endpoint described in "Host Extensions" is used.

#### `pending_review_comments_batch` (optional)

The host-extension contract sends all comments in a `{ "comments": [...] }`
envelope by default. Set this option to `false` when the host accepts one
root-level comment object per request at the same endpoint:

```jsonc
"features": {
  "pending_review_comments": "host",
  "pending_review_comments_batch": false
}
```

Pair-review then sends one request per comment and reports partial failures in
the same format as the batch implementation. `pending_review_comments` may be
omitted, since it already defaults to `"host"` when `api_host` is set. See
[Per-comment variant](#per-comment-variant) for the request and response
contract.

### `links`

Customise the link buttons pair-review renders for a repository.

- **`links.external`** — declare a new link with these fields:
  - `name` (optional) — display name of the host (e.g. `"Meteorite"`). Used
    in place of the literal "GitHub" in user-facing text: the review-submit
    success toast, the pending-draft notice and indicator, and the
    "Save as Draft" description. It also joins the global host list described
    in "Naming Your Host in the UI" below. Defaults to `"GitHub"` when unset.
  - `label` (required) — display text for the link button.
  - `url_template` (required) — URL with `{owner}`, `{repo}`, `{number}`,
    `{branch}`, `{base_branch}`, `{head_sha}` placeholders. The resolved
    URL must use `https://`. In addition to the link button, this template
    is the **authoritative source** for the URL opened after a draft submit
    and the pending-draft "Manage" / indicator links — preferred over the
    PR's API-returned `html_url`, which some hosts return on a different
    (or wrong) domain.
  - `icon` (optional) — inline SVG string for the button icon. Also shown on
    the review-submit button. Sanitised server-side (script tags, `on*`
    handlers, and `javascript:` URLs are stripped) and again in the browser,
    which keeps only inert presentation elements and attributes: shapes,
    groups, `defs`, gradients, `clipPath`/`mask`, paint attributes, and
    `url(#id)` references to the icon's own fragments. External references
    (`url(https://…)`), `foreignObject`, `use`, `style`, and animation
    elements are removed, and the browser console reports what was dropped.
- **`links.github: false`** — hide the default "Open on GitHub" link.
- **`links.graphite: false`** — hide the Graphite stack link.

When `links` is unset, the default link set is preserved and all host-named
text reads "GitHub".

#### Surfaces that consume `links`

The same resolved configuration drives four surfaces, so `links.github: false`
and `links.graphite: false` hide those icons everywhere, not only in the
review header:

1. The **review header** icon group.
2. The **draft/submit copy and links** — the post-submit URL, the
   pending-draft notice, indicator, and "Manage" link.
3. The main dashboard's **collection rows** (review requests, team reviews,
   my PRs).
4. The main dashboard's **recent-review rows**.

The two dashboard surfaces substitute `url_template` from data recorded at
setup or collection-refresh time, not from the live review context. A
collection row can supply `{owner}`, `{repo}` and `{number}`; a recent-review
row adds `{branch}`, `{base_branch}` and `{head_sha}` from its stored
`pr_metadata`. A template that references anything a row cannot supply — or a
`{head_sha}` that has since moved — falls back to the PR's recorded
`html_url` for that row rather than dropping the link.

Dashboard rows are also host-aware per PR: a dual-host repo shows the
external link only for rows that live on the alt host, and the GitHub and
Graphite links only for rows that live on github.com.

Note that the host's web URL frequently cannot be derived from `api_host`
(the API host, web host, and the host returned in PR `html_url` values may
be three different domains), which is why `url_template` exists and is used
for every host-facing link.

## Naming Your Host in the UI

`links.external.name` names the host wherever pair-review has resolved a
repository. Some copy is rendered *before* any repository is known — the
landing-page PR input, the URL validation errors, and the local-review
"that's a URL, not a path" error. Those surfaces use a **global host list**
derived from the whole configuration:

1. **GitHub** — always present. Repos with no entry fall back to `github.com`
   and the top-level credentials, so github.com is always reachable.
2. **Graphite** — only when the top-level `enable_graphite` is `true`. It
   defaults to `false`, so a default install never advertises it. The flag
   controls *naming* only: Graphite PR URLs are accepted either way.
3. **Each distinct `links.external.name`** of a repo that also sets
   `api_host`, in configuration order.

With `enable_graphite: true` and one alt host named `"Meteorite"`, the
landing-page input reads:

> Enter GitHub, Graphite, or Meteorite PR URL

and the parse failure reads:

> Invalid PR URL. Please enter a GitHub, Graphite, or Meteorite PR URL.

Two details worth knowing:

- An alt-host repo with **no** `links.external.name` contributes nothing; it
  resolves to "GitHub", which is already in the list.
- `name` only registers as part of a *usable* external link, so it needs
  `label` and an `https://` `url_template` alongside it — the same
  requirement as the header link button.

The list is served to the frontend by `GET /api/config` as `pr_host_names`
(the array) and `pr_host_list` (the formatted fragment). The same endpoint
publishes `pr_url_hostnames`, the domains derived from each alt host's
`api_host` and `links.external.url_template`, so that a scheme-less alt-host
URL pasted into the **local path** box is recognised as a URL rather than
resolved as a directory name. A scheme-less `api_host` (`ghe.example.com`)
works, and a non-default port is recorded both with and without the port so
either shape of paste is recognised.

If you have been patching these strings downstream (e.g. a packaging overlay
rewriting the shipped copy), configure `links.external.name` instead — the
strings are no longer stable patch targets.

## Dual-Host Repositories

A repo with `api_host` and `exclusive: false` is **dual-host**: its PRs live on
`github.com` (or Graphite) OR on the alt host, and pair-review resolves the
host per PR rather than per repo. This matches real migration scenarios, where
older PRs still live on GitHub while newer ones exist only on the alternate
host.

The no-collision assumption still holds: a given `(owner/repo, number)`
identifies exactly one PR, on whichever host it lives. The
`/pr/:owner/:repo/:number` URL scheme is unchanged.

### Per-PR host storage

Each PR's host is remembered locally (in the pair-review database) once it has
been determined. The stored value is the `api_host` URL string for an
alt-hosted PR, or empty (github.com) for a GitHub-hosted PR. Storing the URL
string — rather than a config key — means the token and features are
re-resolved from config at runtime by matching that string.

The host is learned, in decreasing order of confidence, from:

1. **The URL that opened the PR.** When you paste a PR URL, the pattern it
   matches decides the host: a `url_pattern` match records the alt host; a
   `github.com` or Graphite URL records github.com.
2. **The dashboard listing it appeared in.** A collections refresh (below)
   lists open PRs from github.com *and* every configured alt host, stamping
   each row with the host it was found on. Opening a PR from a dashboard row
   carries that host through.
3. **Setup-time probing** for a bare PR number, when neither of the above is
   available (see "Probing" below).

Once learned, the host is stored and reused, and re-stamped on every
subsequent fetch — so a stale or not-yet-known row self-heals the next time the
PR is opened.

### Ambiguity rule

When a dual-host repo needs a host and none is stored, known from a URL, or
probeable:

- **Dual-host repo → github.com.** The repo also exists on github.com and
  top-level credentials exist there, so github is the safe default. (An
  `exclusive` alt-host repo in the same situation resolves to the alt host, as
  it always has.)

### Probing (bare PR numbers)

When you open a dual-host PR by bare number (no URL to reveal the host, no
stored row), pair-review probes to find it:

1. Try the **alt host** first (`GET /repos/{owner}/{repo}/pulls/{number}`). A
   repo configured with `api_host` is actively using it, so alt-first is the
   common case.
2. On a **404**, fall back to **github.com** and fetch there.
3. On an **auth or network error** (e.g. `401`/`403`, timeout), **fail loudly
   — no fallback.** A `401` on the alt host must not silently fall through to
   github.com and fetch a same-numbered but entirely different PR.

The host that answers is stored, so the probe happens at most once per PR.

### Per-binding credentials and features

A dual-host repo has two bindings, and they use different credentials and
feature defaults:

- **Alt-host binding** (alt-hosted PRs) — uses the repo's `token` /
  `token_command` and the repo's explicit `features` block, with alt-host
  defaults (`rest` / `host`), exactly as an exclusive alt-host repo does.
- **GitHub binding** (github-hosted PRs) — uses the standard github.com
  credential chain only (`GITHUB_TOKEN` → top-level `github_token` /
  `github_token_command`) and the standard GitHub feature defaults
  (GraphQL-preferred). The repo-scoped `token` / `token_command` are alt-host
  credentials and are **not** sent to github.com, and the repo's explicit
  `features` block (written for the alt host) does **not** apply to the github
  binding.

In other words, the repo's alt-host settings describe only the alt-host side
of a dual repo; the github side behaves like any ordinary github.com repo.

### Collections (dashboard listings)

With dual-host repos configured, a dashboard collections refresh lists open
PRs from github.com and from every configured `api_host` (both exclusive and
dual repos), classifying each into your collections (your PRs, review
requests, team reviews) and stamping the host it came from.

Alt hosts expose only a REST subset, so this uses
`GET /repos/{owner}/{repo}/pulls?state=open` rather than GitHub's Search API,
and classifies results locally.

Alt-host listing is **best-effort per host**: if one alt host times out,
errors, or does not implement the required endpoint, that failure is logged
and the refresh still returns github.com results plus whatever other hosts
succeeded. The refresh reports per-host status so the dashboard can show
partial results honestly rather than failing the whole refresh.

### Recovering from a stale stored host

If you later change or remove a repo's `api_host`, a previously stored host may
no longer match the configuration. Rather than binding to a dead host,
pair-review fails with a clear error explaining that the stored host no longer
matches config. Re-open the PR from its URL to re-stamp it with the correct
host.

## Host Extensions

Some operations cannot be expressed in GitHub's REST surface (most notably,
attaching inline comments to a pending review in a single request). For
these, pair-review supports a documented extension contract that an
alt-host can implement.

### Pending-review comments contract

> `POST {api_host}/repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/comments`
>
> Request body:
>
> ```json
> { "comments": [ ... ] }
> ```
>
> Appends one or more inline comments to the pending (draft) review
> identified by `{review_id}`. Each entry in `comments` follows the same
> shape as a single inline comment in GitHub's REST
> `pulls.createReviewComment` request body (`path`, `body`, `line`,
> `side`, `start_line`, `start_side`, etc.).

Hosts that implement this default contract work out-of-the-box with
`features.pending_review_comments: "host"`. Hosts that need a different
path can override it via `features.pending_review_comments_endpoint`.

#### Per-comment variant

Hosts whose endpoint accepts one comment per request instead of the
`{ "comments": [...] }` envelope set
`features.pending_review_comments_batch: false`. Pair-review then sends one
`POST` per comment to the same endpoint (including any
`pending_review_comments_endpoint` override), with the comment itself as the
root JSON object:

> ```json
> { "path": "src/app.js", "body": "...", "line": 42, "side": "RIGHT", "subject_type": "line", "commit_id": "<head sha>" }
> ```

The fields are the same as one entry of the batch envelope. Any `2xx`
response means that comment was added and the response body is ignored, so
unlike batch mode a `failed[]` list in a `200` response is not honoured. A
`400` or `422` fails only that comment and pair-review continues with the
rest. Any other failure (`401`, `403`, `404`, `429`, `5xx` or a network
error) stops the submission, and the remaining comments are reported as
skipped.

Authentication uses the same `token` / `token_command` configured for the
repo. The request is sent via the same HTTP client used for every other
API call, against the configured `api_host` base URL.

## Worked Example

A complete configuration for a repo `myteam/myproject` hosted on
`althost.example`:

```jsonc
{
  "github_token": "ghp_token_for_github_com_repos",
  "port": 7247,
  "theme": "light",

  "repos": {
    "myteam/myproject": {
      "api_host": "https://althost.example/api/v3",
      "token_command": "althost-cli auth token",

      "url_pattern": "^https://althost\\.example/(?<owner>[^/]+)/(?<repo>[^/]+)/pull/(?<number>[0-9]+)",

      "features": {
        "pending_review_check": "rest",
        "stack_walker": "rest",
        "review_lifecycle": "rest",
        "pending_review_comments": "host"
      },

      "links": {
        "external": {
          "label": "Open on AltHost",
          "url_template": "https://althost.example/{owner}/{repo}/pull/{number}"
        },
        "github": false,
        "graphite": false
      }
    }
  }
}
```

With this configuration:

- Running `pair-review https://althost.example/myteam/myproject/pull/42`
  resolves to `myteam/myproject` via `url_pattern` and routes API traffic
  to `https://althost.example/api/v3`.
- The auth token is obtained by running `althost-cli auth token` and
  cached per-host.
- All GitHub operations use REST, except draft-review comments which use
  the host extension.
- The review header and both dashboard row types show an "Open on AltHost"
  link and hide the default GitHub and Graphite links.
- Other repos in `~/.pair-review/config.json` — including any on
  `github.com` — continue to use the top-level `github_token` and the
  default GraphQL-preferred behaviour.

## Troubleshooting

pair-review validates the alt-host configuration at startup and fails
loudly with actionable errors. Common failures:

### `api_host is set but feature "<area>" requests "graphql"`

The alt-host has no GraphQL endpoint. Change the offending `features.<area>`
entry to `"rest"` (or `"host"` where applicable), or remove it to take
the default.

### `feature "<area>" requests "host" but api_host is unset`

Host extensions only make sense against a configured `api_host`. Either
set `api_host` for this repo or remove the `"host"` value.

### `exclusive` set but `api_host` unset

The `exclusive` flag only makes sense for an alt-host repo. Either add
`api_host` for this repo or remove `exclusive`. (Its value must also be a
boolean.)

### Stored host no longer matches config

You changed or removed a repo's `api_host` after opening one of its PRs, so
the host recorded for that PR points at a host that is no longer configured.
pair-review refuses to bind to it rather than silently querying the wrong (or
a dead) host. Re-open the PR from its URL to re-stamp it with the current
host.

### `Invalid regex in repos["<repo>"].url_pattern`

The `url_pattern` value could not be compiled as a regular expression.
Check the pattern syntax — common issues include unescaped backslashes in
JSON (use `\\` for a literal `\` inside a JSON string) and missing
closing brackets.

### `pending_review_comments must be "host" when api_host is set` (runtime)

A workflow tried to attach inline comments to a draft review on an
alt-host but `features.pending_review_comments` is set to `"rest"`. Set
it to `"host"` and ensure your alt-host implements the extension
contract.

### Inline comments do not appear on the draft review

Verify that your host implements the documented extension contract (or
override `features.pending_review_comments_endpoint`). Check the
pair-review server log — failed extension calls are logged with the full
request path and the host's response.

Changing the endpoint path does not change the request body. If the host
rejects the `{ "comments": [...] }` envelope because it expects a single
comment per request (typically a `422` about a missing `path` or `body`), set
`features.pending_review_comments_batch: false` to use the
[per-comment variant](#per-comment-variant).

### URL pasted on CLI is not recognised

Confirm that your `url_pattern` is anchored with `^` and that all three
named capture groups (`owner`, `repo`, `number`) are present. Test the
pattern in your editor's regex tool against a known PR URL.
