import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { classify, classifyContents } from '../src/classify';
import { DiscoveredCandidate } from '../src/types';

describe('classifyContents — OpenAPI', () => {
  const minimalOpenApi3 = JSON.stringify({
    openapi: '3.0.3',
    info: { title: 'Pet Store', version: '1.0.0' },
    paths: { '/pets': { get: { responses: { '200': { description: 'OK' } } } } },
  });

  test('accepts OpenAPI 3.x JSON and extracts title/version', () => {
    const result = classifyContents(minimalOpenApi3, 'openapi', 'openapi.json');
    expect(result).toEqual({ format: 'openapi', title: 'Pet Store', version: '1.0.0' });
  });

  test('accepts OpenAPI YAML', () => {
    const yaml = `openapi: "3.1.0"\ninfo:\n  title: My API\n  version: "2.0"\npaths:\n  /users:\n    get:\n      responses:\n        "200":\n          description: ok\n`;
    const result = classifyContents(yaml, 'openapi', 'spec.openapi.yaml');
    expect(result).toEqual({ format: 'openapi', title: 'My API', version: '2.0' });
  });

  test('accepts Swagger 2.0', () => {
    const swagger = JSON.stringify({
      swagger: '2.0',
      info: { title: 'Legacy', version: '0.1.0' },
      paths: {},
    });
    const result = classifyContents(swagger, 'openapi', 'swagger.json');
    expect(result).toEqual({ format: 'openapi', title: 'Legacy', version: '0.1.0' });
  });

  test('rejects JSON without openapi/swagger version', () => {
    const not = JSON.stringify({ paths: {}, info: { title: 'x' } });
    const result = classifyContents(not, 'openapi', 'openapi.json');
    expect(result).toHaveProperty('rejected');
  });

  test('rejects spec without paths', () => {
    const noPaths = JSON.stringify({ openapi: '3.0.0', info: { title: 'x', version: '1' } });
    const result = classifyContents(noPaths, 'openapi', 'openapi.json');
    expect(result).toHaveProperty('rejected');
  });

  test('rejects malformed JSON', () => {
    const result = classifyContents('{not json', 'openapi', 'openapi.json');
    expect(result).toHaveProperty('rejected');
  });

  test('falls back to detected version when info.version is missing', () => {
    const noVersion = JSON.stringify({ openapi: '3.0.0', info: { title: 'x' }, paths: {} });
    const result = classifyContents(noVersion, 'openapi', 'openapi.json');
    expect(result).toEqual({ format: 'openapi', title: 'x', version: '3.0.0' });
  });
});

describe('classifyContents — Postman', () => {
  test('accepts a v2.1.0 collection', () => {
    const pm = JSON.stringify({
      info: {
        name: 'My Collection',
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        version: '1.2.3',
      },
      item: [],
    });
    const result = classifyContents(pm, 'postman', 'foo.postman_collection.json');
    expect(result).toEqual({ format: 'postman', title: 'My Collection', version: '1.2.3' });
  });

  test('accepts version as nested identifier', () => {
    const pm = JSON.stringify({
      info: {
        name: 'API',
        schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json',
        version: { identifier: '4.5.6' },
      },
    });
    const result = classifyContents(pm, 'postman', 'x.postman_collection.json');
    expect(result).toEqual({ format: 'postman', title: 'API', version: '4.5.6' });
  });

  test('rejects JSON without a postman schema URL', () => {
    const pm = JSON.stringify({ info: { name: 'x', schema: 'https://other.example/schema' } });
    const result = classifyContents(pm, 'postman', 'x.postman_collection.json');
    expect(result).toHaveProperty('rejected');
  });

  test('rejects missing info', () => {
    const result = classifyContents('{}', 'postman', 'x.postman_collection.json');
    expect(result).toHaveProperty('rejected');
  });
});

describe('classify (file size guard)', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'apifinder-test-'));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test('rejects files larger than maxFileBytes', async () => {
    const filePath = path.join(tmpDir, 'big.openapi.json');
    await fs.writeFile(filePath, JSON.stringify({ openapi: '3.0.0', info: { title: 'x', version: '1' }, paths: {} }));
    const candidate: DiscoveredCandidate = {
      absolutePath: filePath,
      repoRelativePath: 'big.openapi.json',
      hintedFormat: 'openapi',
    };
    const result = await classify(candidate, { maxFileBytes: 10 });
    expect(result).toHaveProperty('rejected');
    expect((result as { rejected: string }).rejected).toMatch(/size/i);
  });

  test('accepts files within maxFileBytes', async () => {
    const filePath = path.join(tmpDir, 'ok.openapi.json');
    await fs.writeFile(filePath, JSON.stringify({ openapi: '3.0.0', info: { title: 'OK', version: '1' }, paths: {} }));
    const candidate: DiscoveredCandidate = {
      absolutePath: filePath,
      repoRelativePath: 'ok.openapi.json',
      hintedFormat: 'openapi',
    };
    const result = await classify(candidate);
    expect(result).toHaveProperty('format', 'openapi');
  });
});

describe('classifyContents — WSDL', () => {
  test('accepts WSDL 1.1 with namespace', () => {
    const wsdl = `<?xml version="1.0"?>
      <wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" name="Calculator">
        <wsdl:service name="Calculator" />
      </wsdl:definitions>`;
    const result = classifyContents(wsdl, 'soap', 'Calculator.wsdl');
    expect(result).toEqual({ format: 'soap', title: 'Calculator', version: null });
  });

  test('accepts WSDL 2.0 namespace', () => {
    const wsdl = `<?xml version="1.0"?>
      <definitions xmlns="http://www.w3.org/ns/wsdl" name="Modern" />`;
    const result = classifyContents(wsdl, 'soap', 'Modern.wsdl');
    expect(result).toEqual({ format: 'soap', title: 'Modern', version: null });
  });

  test('rejects XML without WSDL namespace', () => {
    const xml = `<?xml version="1.0"?><root><child/></root>`;
    const result = classifyContents(xml, 'soap', 'x.wsdl');
    expect(result).toHaveProperty('rejected');
  });

  test('rejects malformed XML', () => {
    const result = classifyContents('not <xml', 'soap', 'x.wsdl');
    expect(result).toHaveProperty('rejected');
  });
});
