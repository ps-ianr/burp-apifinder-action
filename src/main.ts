import * as core from '@actions/core';
import { loadConfig } from './config';
import { discoverCandidates } from './discover';
import { classify } from './classify';
import { buildTitle, buildUniqueApiId } from './ids';
import { DastClient } from './dast-client';
import { writeSummary } from './summary';
import { ProcessOutcome } from './types';

/**
 * Top-level Action handler. Resolves config, walks the workspace, classifies each
 * candidate, then POSTs every confirmed spec to DAST. Failures on a single spec
 * never abort the run — they're surfaced in the job summary so the user can see
 * everything at once instead of fixing-and-retrying repeatedly.
 */
export async function run(): Promise<void> {
  try {
    const cfg = loadConfig();
    core.info(`Workspace: ${cfg.workspace}`);
    core.info(`Repo:      ${cfg.owner}/${cfg.repo}`);
    core.info(`Endpoint:  ${cfg.dastApiUrl}/graphql/v1`);
    core.info(`Dry run:   ${cfg.dryRun}`);

    const candidates = await discoverCandidates({
      workspace: cfg.workspace,
      includeGlobs: cfg.includeGlobs,
      excludeGlobs: cfg.excludeGlobs,
    });
    core.info(`Discovered ${candidates.length} candidate file(s).`);

    const client = new DastClient({ apiUrl: cfg.dastApiUrl, apiKey: cfg.dastApiKey });
    const outcomes: ProcessOutcome[] = [];

    for (const candidate of candidates) {
      try {
        const classification = await classify(candidate);

        if ('rejected' in classification) {
          core.info(`Skipped ${candidate.repoRelativePath}: ${classification.rejected}`);
          outcomes.push({
            kind: 'skipped',
            path: candidate.repoRelativePath,
            reason: classification.rejected,
          });
          continue;
        }

        const uniqueApiId = buildUniqueApiId(cfg.idPrefix, classification.repoRelativePath);
        const title = buildTitle(classification, `${cfg.owner}/${cfg.repo}`);

        if (cfg.dryRun) {
          core.info(
            `[dry-run] Would report ${classification.repoRelativePath} (${classification.format}) as ${uniqueApiId}`,
          );
          outcomes.push({
            kind: 'reported',
            path: classification.repoRelativePath,
            format: classification.format,
            uniqueApiId,
            title,
            status: 'new',
            parseError: null,
          });
          continue;
        }

        const result = await client.reportFoundApi({
          uniqueApiId,
          title,
          contents: classification.contents,
        });

        if (result.parseError) {
          core.warning(
            `DAST could not parse ${classification.repoRelativePath}: ${result.parseError}`,
          );
        } else {
          core.info(
            `Reported ${classification.repoRelativePath} as ${result.status} (${uniqueApiId})`,
          );
        }

        outcomes.push({
          kind: 'reported',
          path: classification.repoRelativePath,
          format: classification.format,
          uniqueApiId,
          title,
          status: result.status,
          parseError: result.parseError,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        core.warning(`Failed to process ${candidate.repoRelativePath}: ${message}`);
        outcomes.push({
          kind: 'error',
          path: candidate.repoRelativePath,
          error: message,
        });
      }
    }

    await writeSummary(outcomes, cfg.dryRun);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    core.setFailed(message);
  }
}

void run();
