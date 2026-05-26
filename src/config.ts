import * as core from '@actions/core';
import * as path from 'node:path';
import { ActionConfig } from './types';

/**
 * Built-in excludes applied on top of any user-supplied --exclude globs.
 * Anything matching one of these patterns is dropped before classification.
 */
export const DEFAULT_EXCLUDES = [
  '**/node_modules/**',
  '**/vendor/**',
  '**/dist/**',
  '**/build/**',
  '**/out/**',
  '**/target/**',
  '**/.git/**',
  '**/.github/**',
  '**/.vscode/**',
  '**/.idea/**',
  '**/.gradle/**',
  '**/__pycache__/**',
];

/**
 * Filename patterns that suggest an API spec. Validated against contents in classify.ts.
 * Patterns are matched against the repo-relative path with forward slashes.
 */
export const FILENAME_INCLUDES = [
  // OpenAPI / Swagger
  '**/openapi.json',
  '**/openapi.yaml',
  '**/openapi.yml',
  '**/swagger.json',
  '**/swagger.yaml',
  '**/swagger.yml',
  '**/*.openapi.json',
  '**/*.openapi.yaml',
  '**/*.openapi.yml',
  '**/*.swagger.json',
  '**/*.swagger.yaml',
  '**/*.swagger.yml',
  // Postman
  '**/*postman_collection.json',
  // SOAP
  '**/*.wsdl',
];

function splitCsv(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseRepoSlug(githubRepository: string | undefined): { owner: string; repo: string } {
  const parts = githubRepository?.split('/', 2);
  const owner = parts?.[0];
  const repo = parts?.[1];
  if (!owner || !repo) {
    throw new Error(
      `GITHUB_REPOSITORY is not set or malformed (got "${githubRepository ?? ''}"). This Action must run inside a GitHub Actions workflow.`,
    );
  }
  return { owner, repo };
}

/**
 * Reads inputs from the Action environment and produces a validated ActionConfig.
 * Throws if required inputs are missing.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ActionConfig {
  const dastApiUrl = core.getInput('dast-api-url', { required: true }).trim();
  const dastApiKey = core.getInput('dast-api-key', { required: true }).trim();

  if (!dastApiKey) {
    throw new Error('dast-api-key is empty (only whitespace).');
  }

  // Mark the key as a secret so any subsequent log line that accidentally
  // includes it (errors, stack traces, response bodies) gets masked by the runner.
  core.setSecret(dastApiKey);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(dastApiUrl);
  } catch {
    throw new Error(`dast-api-url is not a valid URL, got "${dastApiUrl}"`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`dast-api-url must be an http(s) URL, got "${dastApiUrl}"`);
  }
  if (parsedUrl.protocol === 'http:') {
    core.warning(
      `dast-api-url uses plaintext http (${dastApiUrl}) — the API key will be sent in cleartext. Use https unless DAST is reached over a trusted private network.`,
    );
  }

  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  if (!path.isAbsolute(workspace)) {
    throw new Error(`GITHUB_WORKSPACE must be an absolute path, got "${workspace}"`);
  }

  const userIncludes = splitCsv(core.getInput('paths'));
  const includeGlobs = userIncludes.length > 0 ? userIncludes : FILENAME_INCLUDES;

  const userExcludes = splitCsv(core.getInput('exclude'));
  const excludeGlobs = [...DEFAULT_EXCLUDES, ...userExcludes];

  const { owner, repo } = parseRepoSlug(env.GITHUB_REPOSITORY);
  const idPrefix = core.getInput('id-prefix').trim() || `github:${owner}/${repo}:`;

  const dryRun = (core.getInput('dry-run') || 'false').toLowerCase() === 'true';

  return {
    dastApiUrl: dastApiUrl.replace(/\/+$/, ''),
    dastApiKey,
    workspace,
    includeGlobs,
    excludeGlobs,
    idPrefix,
    dryRun,
    owner,
    repo,
  };
}
