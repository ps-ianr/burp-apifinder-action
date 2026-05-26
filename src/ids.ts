import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { ClassifiedSpec } from './types';

/**
 * Server-side limits from ReportFoundApiInput.java (web-server, apifinder package).
 *   unique_api_id: ≤ 128 chars
 *   title:        ≤ 255 chars
 * Both fields are validated with @NotBlank @Size, so the DAST server will hard-reject
 * anything that breaches them. We enforce the same caps client-side and degrade
 * gracefully (hash the path component) rather than truncating naively.
 */
export const MAX_UNIQUE_API_ID_LEN = 128;
export const MAX_TITLE_LEN = 255;

/**
 * Build the unique_api_id for a spec.
 *
 * Default scheme: `${idPrefix}${repoRelativePath}` — typically `github:owner/repo:path/to/spec.yaml`.
 * If that exceeds 128 chars, we replace the path with a 32-char hex sha256 prefix. The
 * scheme is still stable across runs because both the prefix and the path are deterministic.
 */
export function buildUniqueApiId(idPrefix: string, repoRelativePath: string): string {
  const naive = `${idPrefix}${repoRelativePath}`;
  if (naive.length <= MAX_UNIQUE_API_ID_LEN) return naive;

  const pathHash = crypto.createHash('sha256').update(repoRelativePath).digest('hex').slice(0, 32);
  const hashed = `${idPrefix}${pathHash}`;
  if (hashed.length <= MAX_UNIQUE_API_ID_LEN) return hashed;

  // Prefix itself is too long. Preserve the hash suffix so different paths remain
  // distinguishable; truncate the prefix from the right.
  return idPrefix.slice(0, MAX_UNIQUE_API_ID_LEN - pathHash.length) + pathHash;
}

/**
 * Build the human-readable title shown in DAST's API finder UI.
 *
 * Preference order:
 *   1. `${declaredTitle} (vX.Y.Z) — owner/repo`  (if title was extracted from the spec)
 *   2. `${filename} — owner/repo`                 (filename + repo for unnamed specs)
 *
 * Truncates at 255 chars by trimming the title component (we always keep `— owner/repo`
 * visible because that's the most diagnostic part).
 */
export function buildTitle(spec: ClassifiedSpec, ownerRepo: string): string {
  const filename = path.posix.basename(spec.repoRelativePath);
  const trimmedTitle = spec.declaredTitle?.trim();
  const lead = trimmedTitle
    ? (spec.declaredVersion ? `${trimmedTitle} (v${spec.declaredVersion})` : trimmedTitle)
    : filename;

  const suffix = ` — ${ownerRepo}`;
  const total = lead + suffix;
  if (total.length <= MAX_TITLE_LEN) return total;

  const room = MAX_TITLE_LEN - suffix.length;
  const truncated = lead.slice(0, Math.max(1, room - 1)) + '…';
  return truncated + suffix;
}
