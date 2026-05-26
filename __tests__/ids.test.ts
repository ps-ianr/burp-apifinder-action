import { buildTitle, buildUniqueApiId, MAX_TITLE_LEN, MAX_UNIQUE_API_ID_LEN } from '../src/ids';
import { ClassifiedSpec } from '../src/types';

const spec = (overrides: Partial<ClassifiedSpec>): ClassifiedSpec => ({
  absolutePath: '/x',
  repoRelativePath: 'api/openapi.json',
  format: 'openapi',
  contents: '',
  declaredTitle: null,
  declaredVersion: null,
  ...overrides,
});

describe('buildUniqueApiId', () => {
  test('returns naive concatenation when short enough', () => {
    expect(buildUniqueApiId('github:owner/repo:', 'api/v1/openapi.yaml'))
      .toBe('github:owner/repo:api/v1/openapi.yaml');
  });

  test('hashes path when naive form exceeds 128 chars', () => {
    const longPath = 'a/'.repeat(80) + 'openapi.yaml'; // > 128 chars on its own
    const id = buildUniqueApiId('github:owner/repo:', longPath);
    expect(id.length).toBeLessThanOrEqual(MAX_UNIQUE_API_ID_LEN);
    expect(id.startsWith('github:owner/repo:')).toBe(true);
    expect(id.length).toBe('github:owner/repo:'.length + 32);
  });

  test('hashed form is deterministic across calls', () => {
    const longPath = 'a/'.repeat(80) + 'openapi.yaml';
    expect(buildUniqueApiId('p:', longPath)).toBe(buildUniqueApiId('p:', longPath));
  });

  test('honours absolute hard cap when prefix is itself huge', () => {
    const monsterPrefix = 'github:' + 'x'.repeat(200) + ':';
    const id = buildUniqueApiId(monsterPrefix, 'openapi.yaml');
    expect(id.length).toBeLessThanOrEqual(MAX_UNIQUE_API_ID_LEN);
  });

  test('produces distinct IDs for distinct paths even when prefix is overlong', () => {
    const monsterPrefix = 'github:' + 'x'.repeat(200) + ':';
    const a = buildUniqueApiId(monsterPrefix, 'services/a/openapi.yaml');
    const b = buildUniqueApiId(monsterPrefix, 'services/b/openapi.yaml');
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(MAX_UNIQUE_API_ID_LEN);
    expect(b.length).toBeLessThanOrEqual(MAX_UNIQUE_API_ID_LEN);
  });
});

describe('buildTitle', () => {
  test('uses declared title and version when present', () => {
    const t = buildTitle(spec({ declaredTitle: 'Pet Store', declaredVersion: '1.0.0' }), 'acme/payments');
    expect(t).toBe('Pet Store (v1.0.0) — acme/payments');
  });

  test('falls back to filename when no declared title', () => {
    const t = buildTitle(spec({ repoRelativePath: 'api/v1/openapi.yaml' }), 'acme/payments');
    expect(t).toBe('openapi.yaml — acme/payments');
  });

  test('omits version segment when none declared', () => {
    const t = buildTitle(spec({ declaredTitle: 'My API' }), 'a/b');
    expect(t).toBe('My API — a/b');
  });

  test('trims whitespace around the declared title', () => {
    const t = buildTitle(spec({ declaredTitle: '  Pet Store  ', declaredVersion: '1.0.0' }), 'a/b');
    expect(t).toBe('Pet Store (v1.0.0) — a/b');
  });

  test('truncates the title component when total exceeds 255', () => {
    const longTitle = 'X'.repeat(400);
    const t = buildTitle(spec({ declaredTitle: longTitle }), 'a/b');
    expect(t.length).toBeLessThanOrEqual(MAX_TITLE_LEN);
    expect(t.endsWith('— a/b')).toBe(true);
    expect(t).toContain('…');
  });
});
