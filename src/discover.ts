import * as glob from '@actions/glob';
import * as path from 'node:path';
import { DiscoveredCandidate, SpecFormat } from './types';

/**
 * Walk the workspace and return files whose names suggest they may be API specs.
 * This is a *cheap* filter — actual format confirmation happens in classify.ts after
 * reading file contents. Filename heuristics are deliberately broad so that a
 * misnamed-but-valid spec can still be picked up if the user explicitly includes its path.
 */
export async function discoverCandidates(opts: {
  workspace: string;
  includeGlobs: string[];
  excludeGlobs: string[];
}): Promise<DiscoveredCandidate[]> {
  // Build glob patterns. @actions/glob treats lines starting with ! as exclusions.
  // We feed it absolute patterns rooted at the workspace.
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
    const hint = hintFromFilename(repoRelativePath);
    if (!hint) continue; // user-supplied include matched a file we can't classify

    candidates.push({ absolutePath, repoRelativePath, hintedFormat: hint });
  }

  // Stable ordering — keeps logs and job summaries reproducible.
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

  // OpenAPI: matches both `openapi.{json,yaml,yml}` (at start of basename) and
  // `*.openapi.{json,yaml,yml}` (preceded by a `.`). Same for `swagger`.
  if (/(^|\.)(openapi|swagger)\.(json|ya?ml)$/.test(base)) return 'openapi';

  return null;
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
