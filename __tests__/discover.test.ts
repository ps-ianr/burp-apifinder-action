import { hintFromFilename } from '../src/discover';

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
    // We require a recognised extension on .json/.yaml — bare `api.yaml` shouldn't match.
    'api.yaml',
    // postman without the _collection suffix shouldn't match
    'something.postman.json',
  ])('rejects %s', (input) => {
    expect(hintFromFilename(input)).toBeNull();
  });
});
