import { DastClient } from '../src/dast-client';

function mockFetch(handler: (url: string, init: RequestInit) => Promise<Response>): typeof fetch {
  return ((url: RequestInfo | URL, init?: RequestInit) =>
    handler(typeof url === 'string' ? url : url.toString(), init ?? {})) as typeof fetch;
}

describe('DastClient.reportFoundApi', () => {
  test('posts the expected payload and returns parsed result', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | null = null;

    const client = new DastClient({
      apiUrl: 'https://dast.example.com/',
      apiKey: 'secret-key',
      fetchImpl: mockFetch(async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return new Response(
          JSON.stringify({ data: { report_found_api: { status: 'new', parse_error: null } } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    });

    const result = await client.reportFoundApi({
      uniqueApiId: 'github:o/r:p',
      title: 'My API',
      contents: '{"openapi":"3.0.0"}',
    });

    expect(result).toEqual({ status: 'new', parseError: null });
    expect(capturedUrl).toBe('https://dast.example.com/graphql/v1');
    expect(capturedInit).not.toBeNull();
    expect(capturedInit!.method).toBe('POST');
    const headers = capturedInit!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('secret-key');
    expect(headers['Content-Type']).toBe('application/json');
    const body = JSON.parse(capturedInit!.body as string);
    expect(body.variables.input).toEqual({
      unique_api_id: 'github:o/r:p',
      title: 'My API',
      api_definition: { contents: '{"openapi":"3.0.0"}' },
    });
  });

  test('surfaces parse_error from server', async () => {
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      fetchImpl: mockFetch(async () =>
        new Response(
          JSON.stringify({
            data: { report_found_api: { status: 'new', parse_error: 'malformed YAML at line 4' } },
          }),
          { status: 200 },
        ),
      ),
    });

    const result = await client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' });
    expect(result).toEqual({ status: 'new', parseError: 'malformed YAML at line 4' });
  });

  test('throws on GraphQL errors array', async () => {
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      fetchImpl: mockFetch(async () =>
        new Response(JSON.stringify({ errors: [{ message: 'Unauthorized' }] }), { status: 200 }),
      ),
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/Unauthorized/);
  });

  test('throws on non-2xx status', async () => {
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      fetchImpl: mockFetch(async () =>
        new Response('Forbidden', { status: 403, statusText: 'Forbidden' }),
      ),
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/403/);
  });

  test('retries on 5xx and eventually succeeds', async () => {
    let calls = 0;
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      retryBaseDelayMs: 0,
      fetchImpl: mockFetch(async () => {
        calls++;
        if (calls < 3) return new Response('Bad Gateway', { status: 502 });
        return new Response(
          JSON.stringify({ data: { report_found_api: { status: 'new', parse_error: null } } }),
          { status: 200 },
        );
      }),
    });

    const result = await client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' });
    expect(result.status).toBe('new');
    expect(calls).toBe(3);
  });

  test('gives up after maxAttempts on persistent 5xx', async () => {
    let calls = 0;
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      maxAttempts: 3,
      retryBaseDelayMs: 0,
      fetchImpl: mockFetch(async () => {
        calls++;
        return new Response('boom', { status: 503, statusText: 'Service Unavailable' });
      }),
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/503/);
    expect(calls).toBe(3);
  });

  test('does not retry on 4xx responses', async () => {
    let calls = 0;
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      retryBaseDelayMs: 0,
      fetchImpl: mockFetch(async () => {
        calls++;
        return new Response('Forbidden', { status: 403, statusText: 'Forbidden' });
      }),
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/403/);
    expect(calls).toBe(1);
  });

  test('does not retry on GraphQL application errors', async () => {
    let calls = 0;
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      retryBaseDelayMs: 0,
      fetchImpl: mockFetch(async () => {
        calls++;
        return new Response(JSON.stringify({ errors: [{ message: 'invalid input' }] }), {
          status: 200,
        });
      }),
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/invalid input/);
    expect(calls).toBe(1);
  });

  test('retries on transient network errors', async () => {
    let calls = 0;
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      retryBaseDelayMs: 0,
      fetchImpl: ((_url: RequestInfo | URL, _init?: RequestInit) => {
        calls++;
        if (calls < 2) return Promise.reject(new TypeError('fetch failed'));
        return Promise.resolve(
          new Response(
            JSON.stringify({ data: { report_found_api: { status: 'new', parse_error: null } } }),
            { status: 200 },
          ),
        );
      }) as typeof fetch,
    });

    const result = await client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' });
    expect(result.status).toBe('new');
    expect(calls).toBe(2);
  });

  test('aborts when request exceeds timeoutMs', async () => {
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      timeoutMs: 30,
      fetchImpl: ((_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const t = setTimeout(() => reject(new Error('handler should have been aborted')), 2000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        })) as typeof fetch,
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/timed out/i);
  });

  test('throws on unknown status value', async () => {
    const client = new DastClient({
      apiUrl: 'https://dast.example.com',
      apiKey: 'k',
      fetchImpl: mockFetch(async () =>
        new Response(
          JSON.stringify({ data: { report_found_api: { status: 'bogus', parse_error: null } } }),
          { status: 200 },
        ),
      ),
    });

    await expect(
      client.reportFoundApi({ uniqueApiId: 'x', title: 't', contents: '' }),
    ).rejects.toThrow(/Unexpected status/);
  });
});
