import * as core from '@actions/core';
import { loadConfig } from '../src/config';

const INPUT_KEYS = [
  'INPUT_DAST-API-URL',
  'INPUT_DAST-API-KEY',
  'INPUT_PATHS',
  'INPUT_EXCLUDE',
  'INPUT_ID-PREFIX',
  'INPUT_DRY-RUN',
];

const ENV_KEYS = ['GITHUB_WORKSPACE', 'GITHUB_REPOSITORY', ...INPUT_KEYS];

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = saved[k];
    }
  }
});

function setMinimalValidInputs(): void {
  process.env['INPUT_DAST-API-URL'] = 'https://dast.example.com';
  process.env['INPUT_DAST-API-KEY'] = 'real-key';
  process.env['GITHUB_WORKSPACE'] = '/tmp/workspace';
  process.env['GITHUB_REPOSITORY'] = 'acme/payments';
}

describe('loadConfig', () => {
  test('happy path resolves all inputs', () => {
    setMinimalValidInputs();
    const cfg = loadConfig();
    expect(cfg.dastApiUrl).toBe('https://dast.example.com');
    expect(cfg.dastApiKey).toBe('real-key');
    expect(cfg.owner).toBe('acme');
    expect(cfg.repo).toBe('payments');
    expect(cfg.idPrefix).toBe('github:acme/payments:');
    expect(cfg.dryRun).toBe(false);
  });

  test('throws when dast-api-key is only whitespace', () => {
    setMinimalValidInputs();
    process.env['INPUT_DAST-API-KEY'] = '   ';
    expect(() => loadConfig()).toThrow(/dast-api-key/);
  });

  test('throws when GITHUB_REPOSITORY has empty owner', () => {
    setMinimalValidInputs();
    process.env['GITHUB_REPOSITORY'] = '/payments';
    expect(() => loadConfig()).toThrow(/GITHUB_REPOSITORY/);
  });

  test('throws when GITHUB_REPOSITORY has empty repo', () => {
    setMinimalValidInputs();
    process.env['GITHUB_REPOSITORY'] = 'acme/';
    expect(() => loadConfig()).toThrow(/GITHUB_REPOSITORY/);
  });

  test('throws when dast-api-url has no host', () => {
    setMinimalValidInputs();
    process.env['INPUT_DAST-API-URL'] = 'http://';
    expect(() => loadConfig()).toThrow(/dast-api-url/);
  });

  test('throws when dast-api-url is not parseable as a URL', () => {
    setMinimalValidInputs();
    process.env['INPUT_DAST-API-URL'] = 'not-a-url';
    expect(() => loadConfig()).toThrow(/dast-api-url/);
  });

  test('throws when dast-api-url uses a non-http(s) protocol', () => {
    setMinimalValidInputs();
    process.env['INPUT_DAST-API-URL'] = 'ftp://dast.example.com';
    expect(() => loadConfig()).toThrow(/dast-api-url/);
  });

  test('strips trailing slashes from dast-api-url', () => {
    setMinimalValidInputs();
    process.env['INPUT_DAST-API-URL'] = 'https://dast.example.com///';
    const cfg = loadConfig();
    expect(cfg.dastApiUrl).toBe('https://dast.example.com');
  });

  test('registers dast-api-key as a masked secret', () => {
    const setSecret = jest.spyOn(core, 'setSecret').mockImplementation(() => {});
    try {
      setMinimalValidInputs();
      loadConfig();
      expect(setSecret).toHaveBeenCalledWith('real-key');
    } finally {
      setSecret.mockRestore();
    }
  });

  test('warns when dast-api-url uses plaintext http', () => {
    const warning = jest.spyOn(core, 'warning').mockImplementation(() => {});
    try {
      setMinimalValidInputs();
      process.env['INPUT_DAST-API-URL'] = 'http://dast.example.com';
      const cfg = loadConfig();
      expect(cfg.dastApiUrl).toBe('http://dast.example.com');
      expect(warning).toHaveBeenCalledWith(expect.stringMatching(/http/i));
    } finally {
      warning.mockRestore();
    }
  });

  test('does not warn for https URLs', () => {
    const warning = jest.spyOn(core, 'warning').mockImplementation(() => {});
    try {
      setMinimalValidInputs();
      loadConfig();
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
});
