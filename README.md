# Burp Suite DAST — API Finder GitHub Action

A GitHub Action that walks your repository, finds API specifications, and pushes them into Burp Suite DAST's **API finder** for triage and scanning. It's the GitHub equivalent of DAST's built-in Amazon API Gateway / Azure API Management / Google Apigee integrations — for organisations whose APIs live in source control.

The Action calls a single DAST GraphQL mutation, [`report_found_api`](https://portswigger.net/burp/extensibility/dast/graphql-api/index.html), once per discovered spec.

## How it works

1. **Discover.** The Action walks `$GITHUB_WORKSPACE`, looking at every `.json`, `.yaml`, `.yml`, and `.wsdl` file outside the built-in vendor/build excludes. Filename heuristics catch conventionally-named specs; a cheap 2KB content sniff picks up the rest. See [What gets detected](#what-gets-detected-and-what-doesnt) for the full rules.
2. **Classify.** Each candidate is parsed enough to confirm the format and extract a title — top-level `openapi`/`swagger` version field for OpenAPI, `info.schema` URL for Postman, WSDL namespace + root element for SOAP. Files that fail the content check are reported as skipped, not errors.
3. **Report.** Each confirmed spec is sent verbatim to DAST via `report_found_api`, with:
   - `unique_api_id` = `github:{owner}/{repo}:{path}` (or a sha256 prefix if it would exceed the 128-char limit).
   - `title` = `info.title (vX.Y.Z) — owner/repo`, falling back to filename.
   - `api_definition.contents` = the raw file contents, unmodified.
4. **Idempotency.** The DAST server deduplicates by `unique_api_id` + content hash — re-running on every push is safe and cheap. If contents change for an already-onboarded API, DAST creates a pending change snapshot that a user can review in the UI.

## Supported formats

| Format | Detection | Notes |
|---|---|---|
| OpenAPI 3.0 / 3.1 | Top-level `openapi: "3.x"` + `paths` object | Fully supported by DAST |
| OpenAPI 3.2 | Same | Provisional support in DAST |
| Swagger 2.0 | Top-level `swagger: "2.0"` + `paths` object | Supported |
| Postman Collection v2.0 / v2.1 | `info.schema` matches `schema.getpostman.com/json/collection/` | Supported |
| SOAP WSDL 1.1 / 2.0 | XML root `<definitions>` with the WSDL namespace | Supported |

GraphQL APIs are intentionally not supported — DAST's API finder requires URL-based introspection for GraphQL, not a file upload.

## What gets detected (and what doesn't)

The Action walks every `.json`, `.yaml`, `.yml`, and `.wsdl` file in the repo (minus the built-in vendor/build excludes) and decides per file whether it's a spec.

### Picked up automatically — by filename

| Pattern | Examples |
|---|---|
| `openapi.{json,yaml,yml}` | `openapi.json`, `services/payments/openapi.yaml` |
| `swagger.{json,yaml,yml}` | `swagger.json`, `api/v1/swagger.yml` |
| `*.openapi.{json,yaml,yml}` | `petstore.openapi.json`, `public.openapi.yaml` |
| `*.swagger.{json,yaml,yml}` | `legacy.swagger.json` |
| With `-` or `_` adjacent to the marker | `swagger-petstore.json`, `host__openapi.json`, `api_v2_swagger.json`, `openapi-3.0.0.yaml` |
| `*postman_collection.json` | `Messenger1.postman_collection.json`, `my.postman_collection.json` |
| `*.wsdl` | `Calculator.wsdl`, `services/inventory.wsdl` |

### Picked up automatically — by content

Any `.json`, `.yaml`, or `.yml` file whose first 2KB contains a top-level OpenAPI or Swagger version key gets a second-chance pickup, even if its filename gives nothing away. This catches files named after the service they belong to:

| Example name | Detected because contents start with |
|---|---|
| `enterprise-FraudAccountRef-v1.yaml` | `openapi: 3.0.3` |
| `payments-api.yaml` | `openapi: 3.1.0` |
| `legacy-billing.json` | `{ "swagger": "2.0", ... }` |
| `my-service.json` | `{ "openapi": "3.0.1", ... }` |

The marker must be **top-level** — an `openapi: 3.0.0` nested inside another YAML object, or `"openapi-types"` appearing as a dependency name in `package.json`, won't trigger detection.

### Not picked up — needs an explicit override

Files that don't end in `.json`, `.yaml`, `.yml`, or `.wsdl` are skipped entirely (no content sniff). This includes things like:

- API specs captured directly from a URL with no extension (`account-api.icann.org__v3_api-docs`)
- Specs with non-standard extensions (`api-spec.txt`, `openapi.spec`)
- Files served from a CMS export with the extension stripped

If you have these, use the `paths` input to include them explicitly — see [Troubleshooting](#troubleshooting-my-spec-isnt-being-picked-up) below.

## Usage

### 1. Create an API user in DAST

In Burp Suite DAST, go to **Team → Add a new user**, select **API key** as the login type, and assign the user to a group with the **`Upload found APIs`** permission. Save the generated API key.

Reference: [Creating API users](https://portswigger.net/burp/documentation/dast/user-guide/api-documentation/create-api-user).

### 2. Add the secrets to your repository

In your repo settings → **Secrets and variables → Actions**:

- `DAST_API_URL` — base URL of your DAST web server, e.g. `https://dast.example.com`. The Action appends `/graphql/v1`.
- `DAST_API_KEY` — the API key from step 1.

### 3. Add the workflow

```yaml
# .github/workflows/burp-apifinder.yml
name: Report APIs to Burp DAST

on:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  report-apis:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
      - uses: PortSwigger/burp-apifinder-action@v1
        with:
          dast-api-url: ${{ secrets.DAST_API_URL }}
          dast-api-key: ${{ secrets.DAST_API_KEY }}
```

That's it. Push to `main`, look in DAST under **Sites → API finder → New** for the discovered APIs.

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `dast-api-url` | yes | — | Base URL of your DAST web server. The Action appends `/graphql/v1`. |
| `dast-api-key` | yes | — | API key for a user with `UPLOAD_FOUND_APIS` permission. Store in a secret. |
| `paths` | no | (built-in heuristics) | Comma-separated globs to include. Overrides the default heuristics if set. |
| `exclude` | no | `` | Comma-separated globs to exclude. Applied **in addition** to the built-in vendor/build excludes. |
| `id-prefix` | no | `github:{owner}/{repo}:` | Override the `unique_api_id` prefix. Useful if you want IDs that survive a repo rename. |
| `dry-run` | no | `false` | Discover and parse, but do not POST to DAST. Handy on first install. |

## Outputs

| Output | Description |
|---|---|
| `reported` | Number of specs successfully POSTed to DAST. |
| `parse-errors` | Of those reported, how many DAST could not parse server-side. |
| `skipped` | Files the Action attempted to classify but rejected (filename or content sniff matched, but the parsed contents weren't a valid spec). |

## Examples

**Restrict to a subdirectory.**

```yaml
- uses: PortSwigger/burp-apifinder-action@v1
  with:
    dast-api-url: ${{ secrets.DAST_API_URL }}
    dast-api-key: ${{ secrets.DAST_API_KEY }}
    paths: 'services/**/openapi.yaml,contracts/**/*.wsdl'
```

**Skip a vendored archive that happens to contain spec files.**

```yaml
    exclude: 'third_party/**,archive/**'
```

**Dry-run before enabling.**

```yaml
    dry-run: 'true'
```

The job summary shows what the Action *would* have reported, including the computed `unique_api_id` and title for each file.

## Troubleshooting: my spec isn't being picked up

The job summary is the source of truth. Every file the Action looked at appears in one of three columns:

- **Reported** — successfully sent to DAST.
- **Skipped** — matched discovery but failed content classification (with a reason: `not parseable as JSON`, `no openapi/swagger version field`, `missing required `paths` object`, etc.).
- **Parse errors** — DAST accepted the request but couldn't parse the spec server-side.

If a file is missing from all three columns, **the Action didn't see it at all**. That means either the filename didn't match (and no top-level `openapi`/`swagger` marker was found in the first 2KB), or it was filtered out by an exclude rule.

### Step 1 — Confirm what the Action sees

Run once with `dry-run: 'true'`:

```yaml
- uses: PortSwigger/burp-apifinder-action@v1
  with:
    dast-api-url: ${{ secrets.DAST_API_URL }}
    dast-api-key: ${{ secrets.DAST_API_KEY }}
    dry-run: 'true'
```

The job summary lists every file the Action would have reported, plus the skip reasons for the ones that almost made it. Nothing is POSTed to DAST in this mode, so it's safe to leave on while you're iterating.

### Step 2 — Force-include files the heuristics miss

If a file is missing from the summary entirely, add it via the `paths` input. The default heuristics are *replaced*, not merged, so you'll need to include the standard patterns too if you want them:

```yaml
paths: >
  **/*.json,
  **/*.yaml,
  **/*.yml,
  **/*.wsdl,
  **/extensionless-spec-files/**
```

Tips:

- The path list is comma-separated globs. Whitespace around commas is trimmed.
- Use `**` to recurse into all subdirectories; `*` matches a single path segment.
- Extension-less files (`account-api.icann.org__v3_api-docs` and similar curl-captured files) require their own glob — there's no fallback content sniff for files outside the four standard extensions.

### Step 3 — Silence false positives

If the content sniff is matching a config file you don't want sent (e.g. a Helm chart whose values happen to include `openapi: 3.0.0` at the top level), exclude it explicitly:

```yaml
exclude: 'charts/**,k8s/**'
```

`exclude` is *added* to the built-in vendor/build excludes (`node_modules`, `vendor`, `dist`, `build`, `out`, `target`, `.git`, `.github`, `.gradle`, `.idea`, `.vscode`, `__pycache__`).

### "My APIs show up as new every time I rename the repo"

`unique_api_id` defaults to `github:owner/repo:path/to/spec.yaml`. Renaming the repo or moving the file changes the ID, so DAST sees a brand-new API. To keep IDs stable across moves, pin a fixed prefix via the `id-prefix` input — but only do this when you're confident the resulting `prefix + path` will stay unique:

```yaml
id-prefix: 'github:my-team:'
```

## Triaging discovered APIs

Discovered APIs show up under **Sites → API finder → New** in DAST. From there, users with the appropriate permission can:

- **Onboard** the API into a Site to start scanning it.
- **Ignore** it — subsequent submissions with the same `unique_api_id` keep being recorded but don't show up in the "New" queue.
- Configure an **update policy** for an onboarded API: `manual` (the default — pending changes need approval) or `auto_sync` (DAST applies content updates automatically, with newly-discovered endpoints filtered by an allow-list of HTTP methods).

## Limits

- `unique_api_id` ≤ 128 chars (server-enforced). Long repo + path combinations are automatically hashed.
- `title` ≤ 255 chars (server-enforced). Auto-truncated with the `owner/repo` suffix preserved.
- Files larger than **100 MB** are skipped with a reason (and surfaced in the job summary) — the Action holds each file's contents in runner memory before posting.
- Each request to DAST has a **60-second timeout** and is retried up to **3 times** on transient failures (5xx, 429, or network errors). 4xx responses and GraphQL application errors fail fast.
- One DAST GraphQL request per file. No batching is offered by the API.

## Development

```bash
npm ci
npm run typecheck
npm test
npm run build      # produces dist/index.js (commit alongside source for distribution)
```

GitHub Actions are distributed by tag, not by package registry — the convention is to commit the bundled `dist/index.js` so that consuming repos don't need `npm install` on every run. CI verifies that `dist/` is in sync with `src/` and fails the build if you forgot to commit a fresh bundle.

## Releasing

Releases are tags, not registry pushes. Every consumer pins to a tag (e.g. `@v1`, `@v1.0.2`), so cutting a release is a matter of moving / creating tags on a commit whose `dist/` is up to date.

The two-tag convention this repo uses:

- **`vMAJOR.MINOR.PATCH`** — immutable. Created once per release and never moved. Consumers who want exact pinning use this.
- **`vMAJOR`** — a moving alias that always points at the latest `vMAJOR.x.x`. Consumers who want patch updates automatically use this.

To cut a release from a clean `main`:

```bash
# 1. Make sure dist/ is fresh and committed.
npm run build
git add dist/ && git commit -m "build: refresh dist" || true

# 2. Create the immutable tag.
git tag -a v1.0.3 -m "v1.0.3"

# 3. Move the major-version alias forward.
git tag -f -a v1 -m "v1 (tracks latest v1.x.x)"

# 4. Push main + both tags.
git push origin main
git push origin v1.0.3
git push -f origin v1

# 5. (Optional) Create a GitHub Release for the changelog page.
gh release create v1.0.3 --title "v1.0.3" --notes "Summary of what changed."
```

Force-pushing `v1` is the *intended* operation here — it's how `actions/checkout`, `actions/setup-node` and every other widely-used Action does major-version aliasing. Don't force-push `main`, and don't force-push an immutable `vMAJOR.MINOR.PATCH` tag once published; consumers who pinned to it would silently get different code.

### Bumping the major version

If you make a backwards-incompatible change to inputs, outputs, or detection behaviour, bump the major:

```bash
git tag -a v2.0.0 -m "v2.0.0"
git tag -a v2     -m "v2 (tracks latest v2.x.x)"
git push origin v2.0.0 v2
```

Leave `v1` pointing at the last `v1.x.x` commit so existing consumers aren't broken. They'll opt into `v2` on their own schedule.

### Publishing to the GitHub Marketplace

Marketplace listing is optional and doesn't change how consumers use the Action (still `uses: PortSwigger/burp-apifinder-action@v1`). To list:

1. Create a GitHub Release in the web UI (`gh release create … --web` is convenient).
2. Tick **"Publish this Action to the GitHub Marketplace"** at the top of the release form.
3. GitHub validates that `action.yml` has `name`, `description`, and `branding:` (all already present) and that the repo is public with a `README.md`.
4. Accept the GitHub Marketplace Developer Agreement (one-time per org).
