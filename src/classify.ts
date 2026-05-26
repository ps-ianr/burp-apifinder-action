import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { XMLParser } from 'fast-xml-parser';
import { ClassifiedSpec, DiscoveredCandidate, SpecFormat } from './types';

/**
 * Files larger than this are skipped without being read — they would otherwise
 * consume runner RAM (file contents are held as a UTF-8 string and then again
 * inside the GraphQL request body). The cap is generous enough to cover
 * realistic specs while protecting the runner from accidental >100 MB blobs.
 */
export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;

export interface ClassifyOptions {
  maxFileBytes?: number;
}

/**
 * Confirm (or reject) that a discovered candidate actually contains a spec of the
 * hinted format. We parse the contents enough to be confident, and extract a title
 * if the format provides one. The file's *full* contents are still passed through
 * to DAST verbatim — DAST does its own parsing, and we don't want to risk altering
 * whitespace or comments before submitting.
 *
 * Returns null if the file does not look like a valid spec of the hinted format.
 * Throws only on truly unexpected errors (e.g. I/O failure).
 */
export async function classify(
  candidate: DiscoveredCandidate,
  opts: ClassifyOptions = {},
): Promise<ClassifiedSpec | { rejected: string }> {
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const stat = await fs.stat(candidate.absolutePath);
  if (stat.size > maxFileBytes) {
    return {
      rejected: `file size ${stat.size} bytes exceeds the ${maxFileBytes}-byte cap`,
    };
  }
  const contents = await fs.readFile(candidate.absolutePath, 'utf8');

  const result = classifyContents(contents, candidate.hintedFormat, candidate.absolutePath);
  if ('rejected' in result) return result;

  return {
    absolutePath: candidate.absolutePath,
    repoRelativePath: candidate.repoRelativePath,
    format: result.format,
    contents,
    declaredTitle: result.title,
    declaredVersion: result.version,
  };
}

interface ClassificationResult {
  format: SpecFormat;
  title: string | null;
  version: string | null;
}

/**
 * Pure classifier — separated from disk I/O so it can be unit-tested directly.
 */
export function classifyContents(
  contents: string,
  hintedFormat: SpecFormat,
  filename: string,
): ClassificationResult | { rejected: string } {
  switch (hintedFormat) {
    case 'openapi':
      return classifyOpenApi(contents, filename);
    case 'postman':
      return classifyPostman(contents);
    case 'soap':
      return classifyWsdl(contents);
  }
}

function classifyOpenApi(contents: string, filename: string): ClassificationResult | { rejected: string } {
  const ext = path.posix.extname(filename).toLowerCase();
  let parsed: unknown;
  try {
    parsed = ext === '.json' ? JSON.parse(contents) : YAML.parse(contents);
  } catch (e) {
    return { rejected: `not parseable as ${ext === '.json' ? 'JSON' : 'YAML'}: ${(e as Error).message}` };
  }

  if (!isObject(parsed)) {
    return { rejected: 'top-level value is not an object' };
  }

  // OpenAPI 3.x has a string `openapi: "3.x.y"`; Swagger 2.x has `swagger: "2.0"`.
  const openapiField = parsed['openapi'];
  const swaggerField = parsed['swagger'];
  let detectedVersion: string | null = null;

  if (typeof openapiField === 'string' && /^3\./.test(openapiField)) {
    detectedVersion = openapiField;
  } else if (typeof swaggerField === 'string' && swaggerField.startsWith('2.')) {
    detectedVersion = swaggerField;
  } else {
    return { rejected: 'no openapi (3.x) or swagger (2.x) version field at the top level' };
  }

  // Must have `paths` (OpenAPI/Swagger) — otherwise DAST has nothing to scan.
  if (!isObject(parsed['paths'])) {
    return { rejected: 'missing required `paths` object' };
  }

  const info = isObject(parsed['info']) ? parsed['info'] : null;
  const title = info && typeof info['title'] === 'string' ? info['title'] : null;
  const version = info && typeof info['version'] === 'string' ? info['version'] : detectedVersion;

  return { format: 'openapi', title, version };
}

function classifyPostman(contents: string): ClassificationResult | { rejected: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (e) {
    return { rejected: `not parseable as JSON: ${(e as Error).message}` };
  }

  if (!isObject(parsed)) {
    return { rejected: 'top-level value is not an object' };
  }

  const info = isObject(parsed['info']) ? parsed['info'] : null;
  if (!info) {
    return { rejected: 'missing required `info` object' };
  }

  // Postman Collections declare their schema in info.schema, e.g.
  //   https://schema.getpostman.com/json/collection/v2.1.0/collection.json
  const schema = info['schema'];
  if (typeof schema !== 'string' || !/schema\.getpostman\.com\/json\/collection\//.test(schema)) {
    return { rejected: 'info.schema does not look like a Postman collection schema URL' };
  }

  const title = typeof info['name'] === 'string' ? info['name'] : null;
  const version = typeof info['version'] === 'string'
    ? info['version']
    : (isObject(info['version']) && typeof (info['version'] as Record<string, unknown>)['identifier'] === 'string'
        ? ((info['version'] as Record<string, unknown>)['identifier'] as string)
        : null);

  return { format: 'postman', title, version };
}

const WSDL_NS_1 = 'http://schemas.xmlsoap.org/wsdl/'; // WSDL 1.1
const WSDL_NS_2 = 'http://www.w3.org/ns/wsdl';         // WSDL 2.0

function classifyWsdl(contents: string): ClassificationResult | { rejected: string } {
  // Cheap sniff first — full XML parsing is expensive and we may have a huge file.
  if (!contents.includes(WSDL_NS_1) && !contents.includes(WSDL_NS_2)) {
    return { rejected: 'no WSDL namespace declaration found' };
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@',
    allowBooleanAttributes: true,
    parseTagValue: false,
    parseAttributeValue: false,
  });

  let parsed: unknown;
  try {
    parsed = parser.parse(contents);
  } catch (e) {
    return { rejected: `not parseable as XML: ${(e as Error).message}` };
  }

  if (!isObject(parsed)) {
    return { rejected: 'XML did not parse to an object' };
  }

  // The root element must be wsdl:definitions (or definitions in any namespace prefix).
  const rootKey = Object.keys(parsed).find((k) => k.split(':').pop() === 'definitions');
  if (!rootKey) {
    return { rejected: 'root element is not <definitions>' };
  }

  const root = parsed[rootKey];
  if (!isObject(root)) {
    return { rejected: '<definitions> has no attributes' };
  }

  // Pull a name attribute if it's there.
  const nameAttr = root['@name'];
  const title = typeof nameAttr === 'string' ? nameAttr : null;

  return { format: 'soap', title, version: null };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
