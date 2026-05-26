/**
 * Shared types for the API Finder GitHub Action.
 *
 * Mirrors the relevant parts of the DAST GraphQL schema:
 *   applications/web-server/src/main/resources/graphql/found-apis.graphql
 */

/** API definition formats that DAST's API finder accepts via the `report_found_api` mutation. */
export type SpecFormat = 'openapi' | 'postman' | 'soap';

/** Server-side classification result returned in `ReportFoundApiPayload.status`. */
export type ReportStatus = 'new' | 'ignored' | 'onboarded';

/** Outcome of processing one discovered file. */
export type ProcessOutcome =
  | { kind: 'reported'; path: string; format: SpecFormat; uniqueApiId: string; title: string; status: ReportStatus; parseError: string | null }
  | { kind: 'skipped'; path: string; reason: string }
  | { kind: 'error'; path: string; error: string };

/** Resolved Action inputs. */
export interface ActionConfig {
  dastApiUrl: string;
  dastApiKey: string;
  workspace: string;
  includeGlobs: string[];
  excludeGlobs: string[];
  idPrefix: string;
  dryRun: boolean;
  /** owner/repo, taken from GITHUB_REPOSITORY. */
  owner: string;
  repo: string;
}

/** A file that matched filename heuristics and is a candidate for content classification. */
export interface DiscoveredCandidate {
  /** Absolute path on the runner. */
  absolutePath: string;
  /** Path relative to the workspace root, using forward slashes — used to build unique_api_id. */
  repoRelativePath: string;
  /** The format we expect based on filename. Confirmed later by classify(). */
  hintedFormat: SpecFormat;
}

/** A candidate that survived content classification. */
export interface ClassifiedSpec {
  absolutePath: string;
  repoRelativePath: string;
  format: SpecFormat;
  /** Raw file contents — what we POST to DAST. */
  contents: string;
  /** Optional title extracted from the spec (e.g. OpenAPI info.title). Used by ids.buildTitle(). */
  declaredTitle: string | null;
  /** Optional version extracted from the spec. */
  declaredVersion: string | null;
}
