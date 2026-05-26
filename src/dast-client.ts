import { ReportStatus } from './types';

/**
 * Minimal client for the DAST GraphQL API. We only need one mutation: `report_found_api`.
 *
 * Endpoint: POST {dastApiUrl}/graphql/v1
 * Auth: Authorization header is the raw API key (no Bearer prefix), per
 *       https://portswigger.net/burp/documentation/dast/user-guide/api-documentation/graphql-api/getting-started
 *
 * We intentionally do NOT pull in graphql-request / apollo-client / @octokit. The
 * Action runs once per workflow and the bundle is committed to the repo, so every
 * dependency adds latency to cold starts. `fetch` is built into Node 20.
 */
export interface ReportFoundApiResult {
  status: ReportStatus;
  parseError: string | null;
}

export interface DastClientOptions {
  apiUrl: string;
  apiKey: string;
  /** Per-request timeout in milliseconds. Defaults to 60_000. */
  timeoutMs?: number;
  /** Total attempts (initial + retries) before giving up. Defaults to 3. */
  maxAttempts?: number;
  /** Base delay between retries in milliseconds; doubled each attempt. Defaults to 500. */
  retryBaseDelayMs?: number;
  /** Optional override for testing. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;

class RetryableError extends Error {}

const REPORT_FOUND_API_MUTATION = `
mutation ReportFoundApi($input: ReportFoundApiInput!) {
  report_found_api(input: $input) {
    status
    parse_error
  }
}`.trim();

export class DastClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: DastClientOptions) {
    this.endpoint = `${opts.apiUrl.replace(/\/+$/, '')}/graphql/v1`;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /**
   * Report a found API. Returns the status DAST assigned (new/ignored/onboarded) and
   * any server-side parse error. Per ApiFinderServiceImpl.reportFoundApi, the server
   * stores the snapshot even when parsing fails — parseError just gets surfaced
   * alongside status, the mutation itself does not throw.
   *
   * Throws on transport errors (non-2xx, network failure, GraphQL `errors` array
   * populated, unexpected payload shape). The caller decides whether to fail the
   * whole run or continue with the next spec.
   */
  async reportFoundApi(input: {
    uniqueApiId: string;
    title: string;
    contents: string;
  }): Promise<ReportFoundApiResult> {
    const body = JSON.stringify({
      query: REPORT_FOUND_API_MUTATION,
      operationName: 'ReportFoundApi',
      variables: {
        input: {
          unique_api_id: input.uniqueApiId,
          title: input.title,
          api_definition: { contents: input.contents },
        },
      },
    });

    let lastError: Error = new Error('unreachable');
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        return await this.doRequest(body);
      } catch (e) {
        lastError = e instanceof Error ? e : new Error(String(e));
        if (!(lastError instanceof RetryableError) || attempt === this.maxAttempts) {
          throw lastError;
        }
        await sleep(this.retryBaseDelayMs * 2 ** (attempt - 1));
      }
    }
    throw lastError;
  }

  private async doRequest(body: string): Promise<ReportFoundApiResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: this.apiKey,
          Accept: 'application/json',
        },
        body,
        signal: controller.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        throw new Error(`DAST request timed out after ${this.timeoutMs}ms`);
      }
      throw new RetryableError(`network error: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const text = await safeText(response);
      const message = `DAST GraphQL returned ${response.status} ${response.statusText}: ${text}`;
      if (isRetryableStatus(response.status)) {
        throw new RetryableError(message);
      }
      throw new Error(message);
    }

    const payload = (await response.json()) as {
      data?: { report_found_api?: { status?: string; parse_error?: string | null } };
      errors?: Array<{ message: string }>;
    };

    if (payload.errors && payload.errors.length > 0) {
      throw new Error(`DAST GraphQL errors: ${payload.errors.map((e) => e.message).join('; ')}`);
    }

    const result = payload.data?.report_found_api;
    if (!result || typeof result.status !== 'string') {
      throw new Error(`Unexpected GraphQL response shape: ${JSON.stringify(payload)}`);
    }

    if (!isReportStatus(result.status)) {
      throw new Error(`Unexpected status from DAST: ${result.status}`);
    }

    return {
      status: result.status,
      parseError: result.parse_error ?? null,
    };
  }
}

function isReportStatus(value: string): value is ReportStatus {
  return value === 'new' || value === 'ignored' || value === 'onboarded';
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 2048);
  } catch {
    return '<no body>';
  }
}
