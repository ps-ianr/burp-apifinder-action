import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { discoverCandidates, hintFromContent, hintFromFilename } from '../src/discover';
import { FILENAME_INCLUDES } from '../src/config';

describe('hintFromFilename', () => {
  test.each([
    ['openapi.json', 'openapi'],
    ['openapi.yaml', 'openapi'],
    ['openapi.yml', 'openapi'],
    ['swagger.json', 'openapi'],
    ['swagger.YAML', 'openapi'],
    ['api/v1.openapi.yaml', 'openapi'],
    ['public.swagger.json', 'openapi'],
    ['services/payments/openapi.yml', 'openapi'],
    // Underscore / dash separators around the marker — common in files captured
    // from URLs (`host__openapi.json`, `swagger-petstore.json`, `api_v2_swagger.json`).
    ['africa.hostgator.com__openapi.json', 'openapi'],
    ['swagger-petstore.json', 'openapi'],
    ['app.ardoq.com__api_v2_swagger.json', 'openapi'],
    ['openapi-3.0.0.yaml', 'openapi'],
    ['petstore-swagger.yml', 'openapi'],
    ['my_swagger.json', 'openapi'],
    ['my-collection.postman_collection.json', 'postman'],
    ['postman_collection.json', 'postman'],
    ['SOAP/Calculator.wsdl', 'soap'],
    ['legacy.WSDL', 'soap'],
  ])('treats %s as %s', (input, expected) => {
    expect(hintFromFilename(input)).toBe(expected);
  });

  test.each([
    'README.md',
    'package.json',
    'src/openapi-helpers.ts',
    'docs/api.md',
    // No marker in the basename — filename alone can't tell us. Content sniff
    // handles this case separately.
    'api.yaml',
    'enterprise-FraudAccountRef-v1.yaml',
    // postman without the _collection suffix shouldn't match
    'something.postman.json',
  ])('rejects %s', (input) => {
    expect(hintFromFilename(input)).toBeNull();
  });
});

describe('hintFromContent', () => {
  test('detects OpenAPI 3.x JSON', () => {
    const head = '{\n  "openapi": "3.0.1",\n  "info": { "title": "X" },\n  "paths": {}\n}';
    expect(hintFromContent(head)).toBe('openapi');
  });

  test('detects Swagger 2.0 JSON', () => {
    const head = '{\n  "swagger": "2.0",\n  "info": { "title": "X" },\n  "paths": {}\n}';
    expect(hintFromContent(head)).toBe('openapi');
  });

  test('detects compact JSON (no whitespace)', () => {
    const head = '{"openapi":"3.0.1","info":{"title":"X"},"paths":{}}';
    expect(hintFromContent(head)).toBe('openapi');
  });

  test('detects OpenAPI 3.x YAML at top level', () => {
    const head = 'openapi: 3.0.3\ninfo:\n  title: X\npaths: {}\n';
    expect(hintFromContent(head)).toBe('openapi');
  });

  test('detects Swagger 2.0 YAML at top level', () => {
    const head = 'swagger: "2.0"\ninfo:\n  title: X\npaths: {}\n';
    expect(hintFromContent(head)).toBe('openapi');
  });

  test('rejects package.json with openapi-named dependency', () => {
    const head =
      '{\n  "name": "my-pkg",\n  "dependencies": {\n    "openapi-types": "1.0.0"\n  }\n}';
    expect(hintFromContent(head)).toBeNull();
  });

  test('rejects unrelated YAML', () => {
    const head = 'name: my-service\nimage: foo:1.0\nreplicas: 3\n';
    expect(hintFromContent(head)).toBeNull();
  });

  test('rejects nested openapi key without 3.x value', () => {
    const head = '{\n  "settings": {\n    "openapi": false\n  }\n}';
    expect(hintFromContent(head)).toBeNull();
  });

  test('rejects indented YAML openapi key (not top level)', () => {
    const head = 'config:\n  openapi: 3.0.0\n  other: thing\n';
    expect(hintFromContent(head)).toBeNull();
  });

  test('rejects empty content', () => {
    expect(hintFromContent('')).toBeNull();
  });
});

describe('discoverCandidates', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'discover-test-'));
    // Filename-hinted spec.
    await fs.writeFile(
      path.join(tmpDir, 'swagger-petstore.json'),
      JSON.stringify({ openapi: '3.0.2', info: { title: 'Pet' }, paths: {} }),
    );
    // No filename marker — only the content reveals it as a spec.
    await fs.writeFile(
      path.join(tmpDir, 'enterprise-FraudAccountRef-v1.yaml'),
      'openapi: 3.0.3\ninfo:\n  title: Fraud\npaths: {}\n',
    );
    // Looks like a package manifest — must not be picked up.
    await fs.writeFile(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'foo', dependencies: { 'openapi-types': '1.0' } }),
    );
    // Unrelated YAML — must not be picked up.
    await fs.writeFile(path.join(tmpDir, 'random.yaml'), 'foo: bar\nbaz: 1\n');
    // A WSDL — exercises the existing path.
    await fs.writeFile(
      path.join(tmpDir, 'service.wsdl'),
      '<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" name="X"/>',
    );
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test('finds filename-hinted, content-sniffed and wsdl specs; skips manifests/unrelated files', async () => {
    const candidates = await discoverCandidates({
      workspace: tmpDir,
      includeGlobs: FILENAME_INCLUDES,
      excludeGlobs: [],
    });
    const found = candidates.map((c) => ({
      path: c.repoRelativePath,
      hint: c.hintedFormat,
    }));
    expect(found).toContainEqual({ path: 'swagger-petstore.json', hint: 'openapi' });
    expect(found).toContainEqual({
      path: 'enterprise-FraudAccountRef-v1.yaml',
      hint: 'openapi',
    });
    expect(found).toContainEqual({ path: 'service.wsdl', hint: 'soap' });
    expect(found.map((f) => f.path)).not.toContain('package.json');
    expect(found.map((f) => f.path)).not.toContain('random.yaml');
  });
});
