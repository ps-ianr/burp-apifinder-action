import * as fs from 'node:fs/promises';
import * as glob from '@actions/glob';
import * as path from 'node:path';
import { DiscoveredCandidate, SpecFormat } from './types';

/**
 * Number of bytes read from the start of each non-filename-hinted candidate
 * when content sniffing. Real specs declare `openapi`/`swagger` as one of
 * the first top-level keys, so a 2KB window covers any reasonable formatting.
 */
const SNIFF_BYTES = 2048;

/**
 * Walk the workspace and return files that look like API specs, either by name
 * or by a cheap content sniff for the few well-known top-level markers.
 *
 * The pipeline per globbed file is:
 *   1. `hintFromFilename` — pure string match on the basename. Cheap; covers
 *      conventional names like `openapi.json` and looser names like
 *      `swagger-petstore.json`.
 *   2. `hintFromContent` — applied only when the filename hint returns null
 *      and the file is JSON/YAML. Reads the first {@link SNIFF_BYTES} bytes
 *      and looks for `"openapi": "3.x"` / `"swagger": "2.x"` (JSON) or a
 *      top-level `openapi: 3.x` / `swagger: 2.x` (YAML).
 *
 * Classification (full parse, title/version extraction) still happens
 * downstream in classify.ts. Sniffing here is only about deciding *whether*
 * to bother classifying.
 */
export async function discoverCandidates(opts: {
  workspace: string;
  includeGlobs: string[];
  excludeGlobs: string[];
}): Promise<DiscoveredCandidate[]> {
  const patterns: string[] = [];
  for (const inc of opts.includeGlobs) {
    patterns.push(path.posix.join(toPosix(opts.workspace), inc));
  }
  for (const exc of opts.excludeGlobs) {
    patterns.push(`!${path.posix.join(toPosix(opts.workspace), exc)}`);
  }

  const globber = await glob.create(patterns.join('\n'), {
    followSymbolicLinks: false,
    matchDirectories: false,
  });

  const files = await globber.glob();
  const candidates: DiscoveredCandidate[] = [];
  const seen = new Set<string>();

  for (const absolutePath of files) {
    if (seen.has(absolutePath)) continue;
    seen.add(absolutePath);

    const repoRelativePath = toPosix(path.relative(opts.workspace, absolutePath));

    let hint = hintFromFilename(repoRelativePath);
    if (!hint && isJsonOrYaml(repoRelativePath)) {
      hint = await sniffFile(absolutePath);
    }
    if (!hint) continue;

    candidates.push({ absolutePath, repoRelativePath, hintedFormat: hint });
  }

  candidates.sort((a, b) => a.repoRelativePath.localeCompare(b.repoRelativePath));
  return candidates;
}

/**
 * Heuristic mapping from filename to expected SpecFormat. Returns null if the filename
 * doesn't obviously look like any of our supported formats — the file will be skipped
 * unless the user added a custom include glob (in which case it would still be missing
 * an expected format and we can't classify it cheaply).
 */
export function hintFromFilename(repoRelativePath: string): SpecFormat | null {
  const lower = repoRelativePath.toLowerCase();
  const base = path.posix.basename(lower);

  if (lower.endsWith('.wsdl')) return 'soap';
  if (base.endsWith('postman_collection.json')) return 'postman';

  // OpenAPI/Swagger: basename must end in .json/.yaml/.yml AND contain
  // `openapi` or `swagger` as a token — either at start-of-basename or
  // adjacent to a `.`, `_`, or `-` separator on each side. This catches
  // both conventional names (`openapi.json`, `foo.openapi.yaml`) and the
  // looser conventions seen in the wild (`swagger-petstore.json`,
  // `host__openapi.json`, `api_v2_swagger.json`).
  if (!/\.(json|ya?ml)$/.test(base)) return null;
  if (/(^|[._-])(openapi|swagger)([._-]|\.(json|ya?ml)$)/.test(base)) {
    return 'openapi';
  }

  return null;
}

/**
 * Decide whether a chunk of file head looks like an OpenAPI or Swagger spec.
 *
 * JSON: requires a top-level-ish `"openapi": "3.x"` or `"swagger": "2.x"`
 * key/value, where the value is the literal version string. A package.json
 * dependency named `"openapi-types"` doesn't match — the regex insists on
 * a quoted version starting with `3.` (or `2.` for swagger).
 *
 * YAML: requires `openapi: 3.x` or `swagger: 2.x` at the start of a line,
 * unindented — i.e. a top-level key. An indented `openapi: 3.0.0` inside
 * a nested object doesn't match.
 *
 * Returns null if neither pattern is found, including for empty input.
 */
export function hintFromContent(head: string): SpecFormat | null {
  if (head.length === 0) return null;
  // JSON: "<key>" : "<version>"
  if (/"openapi"\s*:\s*"3\./.test(head)) return 'openapi';
  if (/"swagger"\s*:\s*"2\./.test(head)) return 'openapi';
  // YAML: top-level key at start-of-line (multiline mode)
  if (/(^|\n)openapi:\s*['"]?3\./.test(head)) return 'openapi';
  if (/(^|\n)swagger:\s*['"]?2\./.test(head)) return 'openapi';
  return null;
}

function isJsonOrYaml(repoRelativePath: string): boolean {
  return /\.(json|ya?ml)$/i.test(repoRelativePath);
}

async function sniffFile(absolutePath: string): Promise<SpecFormat | null> {
  let fd: fs.FileHandle | null = null;
  try {
    fd = await fs.open(absolutePath, 'r');
    const buf = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await fd.read(buf, 0, SNIFF_BYTES, 0);
    const head = buf.toString('utf8', 0, bytesRead);
    return hintFromContent(head);
  } catch {
    // Unreadable / disappeared — treat as not-a-candidate. The walker already
    // logged the glob; failing here would be noise.
    return null;
  } finally {
    if (fd) await fd.close();
  }
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
