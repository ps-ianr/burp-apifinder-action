# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Node 20 / TypeScript **GitHub Action** that walks `$GITHUB_WORKSPACE`, finds API specifications (OpenAPI, Swagger 2, Postman Collection, SOAP WSDL), and reports each one to Burp Suite DAST's API finder via a single GraphQL mutation (`report_found_api`). The Action is the GitHub equivalent of DAST's built-in Amazon API Gateway / Azure APIM / Google Apigee integrations.

See `README.md` for the user-facing contract (inputs, supported formats, server-side dedup behaviour).

## Common commands

```bash
npm ci                # install (use ci, not install — package-lock is authoritative)
npm run typecheck     # tsc --noEmit
npm test              # jest (ts-jest preset)
npm run lint          # eslint over src/ and __tests__/
npm run build         # tsc --noEmit + ncc bundle into dist/index.js (+ source map + licenses.txt)
```

Run a single test file: `npx jest __tests__/classify.test.ts`
Run a single test by name: `npx jest -t 'rejects OpenAPI without paths'`

## The dist/ rule (non-obvious, easy to get wrong)

GitHub Actions are consumed by tag, not via a package registry — so the bundled output **must be committed**. CI (`.github/workflows/ci.yml`) verifies this by running `npm run build` and failing if `git status --porcelain dist/` is non-empty.

After any change under `src/` you must `npm run build` and commit the resulting `dist/index.js`, `dist/index.js.map`, `dist/sourcemap-register.js`, and `dist/licenses.txt` in the same commit. Don't edit `dist/` by hand.

## Architecture

The flow is a single linear pipeline in `src/main.ts`:

```
loadConfig → discoverCandidates → classify → buildUniqueApiId / buildTitle → DastClient.reportFoundApi → writeSummary
```

Each stage lives in its own module and is independently unit-tested:

- **`config.ts`** — reads Action inputs via `@actions/core`, parses `GITHUB_REPOSITORY`, applies `DEFAULT_EXCLUDES` (node_modules, vendor, build dirs, …) on top of user `exclude`. `FILENAME_INCLUDES` is intentionally broad (`**/*.json`, `**/*.yaml`, `**/*.yml`, `**/*.wsdl`) — every JSON/YAML in the workspace becomes a *candidate*; per-file narrowing happens in `discover.ts`. Users can replace this entirely via the `paths` input.
- **`discover.ts`** — uses `@actions/glob` with `!`-prefixed exclude lines, then narrows per file in two steps: `hintFromFilename` (pure string match) and, only when that returns null, `sniffFile` which reads the first 2KB and runs `hintFromContent`. The sniff catches specs whose filenames give nothing away (e.g. `enterprise-FraudAccountRef-v1.yaml`). Both `hintFromFilename` and `hintFromContent` are pure functions and unit-tested directly. Results are sorted for reproducible logs.
- **`classify.ts`** — confirms or rejects each candidate by parsing contents. `classifyContents()` is split out as a pure function specifically so tests don't need disk I/O. On success returns `{ format, title, version }`; on rejection returns `{ rejected: reason }`. Rejections are surfaced in the summary, not thrown.
- **`ids.ts`** — builds `unique_api_id` and `title`. Server-side limits are **128 chars** for `unique_api_id` and **255 chars** for `title` (enforced by `@Size` on `ReportFoundApiInput.java` in the DAST web-server repo). When the naive `${idPrefix}${repoRelativePath}` overflows 128 chars, the path is replaced with a 32-char sha256 hex prefix — deterministic across runs, so dedup still works.
- **`dast-client.ts`** — minimal `fetch`-based GraphQL client. **Intentionally avoids** graphql-request / Apollo / Octokit because every dep gets bundled into the committed `dist/index.js` and adds cold-start latency. Auth is the raw API key in the `Authorization` header (no `Bearer` prefix — this is DAST's convention).
- **`summary.ts`** — writes the GitHub Actions job summary (markdown tables) and sets the three Action outputs (`reported`, `parse-errors`, `skipped`).

`types.ts` holds the shared interfaces — `SpecFormat`, `ReportStatus`, `ProcessOutcome`, `ActionConfig`, `DiscoveredCandidate`, `ClassifiedSpec`. The mirroring with DAST's GraphQL schema is called out in a comment at the top.

## Conventions worth preserving

- **Failures on a single spec never abort the run.** They're caught in `main.ts` and surfaced via `writeSummary` so users see every problem at once instead of fix-and-retry loops.
- **File contents go to DAST verbatim.** Even though we parse to classify, the original bytes are what we POST — no normalisation, no comment stripping. DAST does its own parsing.
- **Pure functions for testability.** When adding a new format or classification rule, put the pure logic in a function that takes a string (and maybe a filename) and returns a result — not one that takes a path and reads from disk.
- **Strict TS config.** `noUncheckedIndexedAccess` and `noImplicitOverride` are on. Don't relax them to silence type errors; fix the access pattern.
- **GraphQL mutation is in `dast-client.ts` as a string constant**, not a generated SDK. Keep it that way.

## When extending

- **Adding a format**: extend `SpecFormat` in `types.ts`, ensure the file extension is reachable via `FILENAME_INCLUDES` in `config.ts` (the defaults already cover `.json`/`.yaml`/`.yml`), add a hint branch in `hintFromFilename` and — if the filename alone is ambiguous — extend `hintFromContent` in `discover.ts`, and add a classifier function in `classify.ts`. Mirror the existing classifier shape (cheap sniff first, then full parse, return `{ rejected }` on failure).
- **Adding an Action input**: add to `action.yml` (with description and default), read it in `loadConfig`, surface it on `ActionConfig`. Document in `README.md` under Inputs.
- **Adding an output**: add to `action.yml` and set it via `core.setOutput` in `summary.ts`.

## Tests

`__tests__/` uses `ts-jest`. Tests are pure unit tests — no fixtures on disk beyond what each test inlines as strings, no network. `dast-client.test.ts` injects a `fetchImpl` via `DastClientOptions.fetchImpl` rather than mocking globals; preserve that pattern when adding client tests.
