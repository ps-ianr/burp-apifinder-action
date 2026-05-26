# Burp Suite DAST — API Finder GitHub Action

A GitHub Action that walks your repository, finds API specifications, and pushes them into Burp Suite DAST's **API finder** for triage and scanning. It's the GitHub equivalent of DAST's built-in Amazon API Gateway / Azure API Management / Google Apigee integrations — for organisations whose APIs live in source control.

The Action calls a single DAST GraphQL mutation, [`report_found_api`](https://portswigger.net/burp/extensibility/dast/graphql-api/index.html), once per discovered spec.

## How it works

1. **Discover.** The Action walks `$GITHUB_WORKSPACE` and considers every `.json`, `.yaml`, `.yml` and `.wsdl` file. Filename heuristics catch the conventional names (`openapi.json`, `swagger.yaml`, `*.openapi.*`, `*.swagger.*`, `*postman_collection.json`, `*.wsdl`) and looser variants with `-`/`_` separators (`swagger-petstore.json`, `api_v2_swagger.json`). For JSON/YAML files whose names give nothing away (e.g. `enterprise-FraudAccountRef-v1.yaml`), a cheap 2KB content sniff looks for a top-level `openapi`/`swagger` version key. `node_modules`, `vendor`, `dist`, `build`, etc. are excluded by default.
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
| `skipped` | Files whose filename matched but whose contents failed classification. |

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

GitHub Actions are distributed by tag, not by package registry — the convention is to commit the bundled `dist/index.js` so that consuming repos don't need `npm install` on every run.
