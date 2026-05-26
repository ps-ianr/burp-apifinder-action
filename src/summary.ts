import * as core from '@actions/core';
import { ProcessOutcome } from './types';

/**
 * Render a markdown job summary so the results are visible at a glance from the
 * workflow run page. We split the report into three sections — reported, skipped,
 * errored — and emit overall counts as Action outputs.
 */
export async function writeSummary(outcomes: ProcessOutcome[], dryRun: boolean): Promise<void> {
  const reported = outcomes.filter((o): o is Extract<ProcessOutcome, { kind: 'reported' }> => o.kind === 'reported');
  const skipped = outcomes.filter((o): o is Extract<ProcessOutcome, { kind: 'skipped' }> => o.kind === 'skipped');
  const errored = outcomes.filter((o): o is Extract<ProcessOutcome, { kind: 'error' }> => o.kind === 'error');
  const parseErrors = reported.filter((o) => o.parseError !== null);

  const heading = dryRun ? 'Burp DAST API Finder (dry run)' : 'Burp DAST API Finder';
  core.summary.addHeading(heading, 2);

  core.summary.addRaw(
    `**${reported.length}** reported · **${skipped.length}** skipped · **${errored.length}** failed · **${parseErrors.length}** parse errors\n\n`,
  );

  if (reported.length > 0) {
    core.summary.addHeading('Reported', 3);
    core.summary.addTable([
      [
        { data: 'Path', header: true },
        { data: 'Format', header: true },
        { data: 'Status', header: true },
        { data: 'unique_api_id', header: true },
        { data: 'Parse error', header: true },
      ],
      ...reported.map((o) => [
        codeCell(o.path),
        o.format.toUpperCase(),
        statusBadge(o.status),
        codeCell(o.uniqueApiId),
        o.parseError ? codeCell(o.parseError) : '—',
      ]),
    ]);
  }

  if (skipped.length > 0) {
    core.summary.addHeading('Skipped (filename matched, contents rejected)', 3);
    core.summary.addTable([
      [
        { data: 'Path', header: true },
        { data: 'Reason', header: true },
      ],
      ...skipped.map((o) => [codeCell(o.path), o.reason]),
    ]);
  }

  if (errored.length > 0) {
    core.summary.addHeading('Failed', 3);
    core.summary.addTable([
      [
        { data: 'Path', header: true },
        { data: 'Error', header: true },
      ],
      ...errored.map((o) => [codeCell(o.path), o.error]),
    ]);
  }

  await core.summary.write();

  core.setOutput('reported', String(reported.length));
  core.setOutput('parse-errors', String(parseErrors.length));
  core.setOutput('skipped', String(skipped.length));
}

function codeCell(value: string): string {
  return `\`${value.replace(/`/g, '​`​')}\``;
}

function statusBadge(status: 'new' | 'ignored' | 'onboarded'): string {
  switch (status) {
    case 'new':
      return '🆕 new';
    case 'onboarded':
      return '✅ onboarded';
    case 'ignored':
      return '🚫 ignored';
  }
}
