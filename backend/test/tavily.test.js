import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config/env.js';
import { createTavilyService, toTavilyCountry } from '../src/services/tavily.js';

const API_KEY = 'tvly-test-key-0123456789';
const config = loadConfig({ TAVILY_API_KEY: API_KEY });

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function fakeFetch(handler) {
  const calls = [];
  const fetch = async (url, init) => {
    const call = {
      url: String(url),
      method: init.method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : undefined,
      hasSignal: init.signal instanceof AbortSignal,
    };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { fetch, calls };
}

const noSleep = { sleep: async () => {} };

const searchResponse = {
  query: 'dental clinic Jakarta',
  results: [
    { title: ' Klinik Gigi Sehat ', url: 'https://www.kliniksehat.co.id/', content: 'Klinik gigi di Jakarta Selatan', score: 0.91 },
    { title: 'Duplicate', url: 'https://www.kliniksehat.co.id/', content: 'dup', score: 0.5 },
    { title: 'Bad url', url: 'javascript:alert(1)', content: 'x', score: 0.4 },
    { title: 'Directory', url: 'https://maps.example.com/place/123', content: 'Listing', score: 0.6, published_date: '2026-01-02' },
    null,
  ],
  response_time: 1.2,
  usage: { credits: 1 },
  request_id: 'req-123',
};

describe('toTavilyCountry', () => {
  it('converts ISO codes to lowercase English names', () => {
    assert.equal(toTavilyCountry('ID'), 'indonesia');
    assert.equal(toTavilyCountry('sg'), 'singapore');
    assert.equal(toTavilyCountry('GB'), 'united kingdom');
    assert.equal(toTavilyCountry('US'), 'united states');
    assert.equal(toTavilyCountry('XX'), undefined);
    assert.equal(toTavilyCountry(undefined), undefined);
  });
});

describe('createTavilyService', () => {
  it('reports missing configuration', async () => {
    const service = createTavilyService(loadConfig({}));
    assert.equal(service.isConfigured(), false);
    assert.deepEqual(await service.healthCheck(), {
      provider: 'tavily', configured: false, ok: false, message: 'Missing: TAVILY_API_KEY',
    });
    await assert.rejects(service.search({ query: 'x' }), { code: 'SERVICE_NOT_CONFIGURED' });
  });

  it('sends an authenticated search request with the documented body', async () => {
    const { fetch, calls } = fakeFetch(() => json(200, searchResponse));
    const service = createTavilyService(config, { fetch, ...noSleep });
    await service.search({
      query: '  dental clinic Jakarta ',
      countryCode: 'ID',
      maxResults: 5,
      excludeDomains: ['facebook.com'],
    });

    const [call] = calls;
    assert.equal(call.url, 'https://api.tavily.com/search');
    assert.equal(call.method, 'POST');
    assert.equal(call.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(call.hasSignal, true);
    assert.deepEqual(call.body, {
      query: 'dental clinic Jakarta',
      search_depth: 'basic',
      max_results: 5,
      include_answer: false,
      include_raw_content: false,
      include_images: false,
      include_usage: true,
      country: 'indonesia',
      exclude_domains: ['facebook.com'],
    });
  });

  it('normalises, de-duplicates and filters results', async () => {
    const { fetch } = fakeFetch(() => json(200, searchResponse));
    const result = await createTavilyService(config, { fetch }).search({ query: 'dental clinic Jakarta' });

    assert.equal(result.provider, 'tavily');
    assert.equal(result.requestId, 'req-123');
    assert.equal(result.credits, 1);
    assert.equal(result.country, null);
    assert.deepEqual(result.results, [
      {
        title: 'Klinik Gigi Sehat',
        url: 'https://www.kliniksehat.co.id/',
        domain: 'kliniksehat.co.id',
        snippet: 'Klinik gigi di Jakarta Selatan',
        score: 0.91,
        publishedDate: null,
      },
      {
        title: 'Directory',
        url: 'https://maps.example.com/place/123',
        domain: 'maps.example.com',
        snippet: 'Listing',
        score: 0.6,
        publishedDate: '2026-01-02',
      },
    ]);
  });

  it('handles a response without results', async () => {
    const { fetch } = fakeFetch(() => json(200, { query: 'x', response_time: 0.1 }));
    const result = await createTavilyService(config, { fetch }).search({ query: 'x' });
    assert.deepEqual(result.results, []);
    assert.equal(result.credits, null);
  });

  it('validates search input before calling the API', async () => {
    const { fetch, calls } = fakeFetch(() => json(200, searchResponse));
    const service = createTavilyService(config, { fetch });
    await assert.rejects(service.search({ query: '   ' }), { code: 'BAD_REQUEST' });
    await assert.rejects(service.search({ query: 'x'.repeat(401) }), { code: 'BAD_REQUEST' });
    await assert.rejects(service.search({ query: 'x', maxResults: 0 }), { code: 'BAD_REQUEST' });
    await assert.rejects(service.search({ query: 'x', maxResults: 21 }), { code: 'BAD_REQUEST' });
    assert.equal(calls.length, 0);
  });

  it('maps HTTP errors without leaking the API key', async () => {
    const cases = [
      [401, { detail: { error: 'Unauthorized: missing or invalid API key.' } }, 'TAVILY_AUTH_FAILED'],
      [400, { detail: { error: 'Invalid topic.' } }, 'TAVILY_BAD_REQUEST'],
      [422, { detail: [{ loc: ['body', 'max_results'], msg: 'Input should be less than or equal to 20' }] }, 'TAVILY_BAD_REQUEST'],
      [432, { detail: { error: 'Key limit or Plan Limit exceeded' } }, 'TAVILY_QUOTA_EXCEEDED'],
      [433, { detail: { error: 'PayGo limit exceeded' } }, 'TAVILY_QUOTA_EXCEEDED'],
    ];
    for (const [status, body, code] of cases) {
      const { fetch, calls } = fakeFetch(() => json(status, body));
      const service = createTavilyService(config, { fetch, ...noSleep });
      await assert.rejects(service.search({ query: 'x' }), (error) => {
        assert.equal(error.code, code);
        assert.equal(error.details.upstreamStatus, status);
        assert.ok(error.details.reason);
        assert.equal(JSON.stringify({ message: error.message, details: error.details }).includes(API_KEY), false);
        return true;
      });
      assert.equal(calls.length, 1, `${status} must not be retried`);
    }
  });

  it('retries server errors and succeeds', async () => {
    const delays = [];
    const { fetch, calls } = fakeFetch((_call, n) => (n < 3 ? json(500, { detail: { error: 'boom' } }) : json(200, searchResponse)));
    const service = createTavilyService(config, { fetch, sleep: async (ms) => delays.push(ms) });
    const result = await service.search({ query: 'x' });
    assert.equal(result.results.length, 2);
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [500, 1000]);
  });

  it('honours Retry-After on 429 and gives up after the retry budget', async () => {
    const delays = [];
    const { fetch, calls } = fakeFetch(() => json(429, { detail: { error: 'Too many requests' } }, { 'retry-after': '3' }));
    const service = createTavilyService(config, { fetch, sleep: async (ms) => delays.push(ms) });
    await assert.rejects(service.search({ query: 'x' }), (error) => {
      assert.equal(error.code, 'TAVILY_RATE_LIMITED');
      assert.equal(error.details.retryAfterSeconds, 3);
      return true;
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [3000, 3000]);
  });

  it('omits retryAfterSeconds when the header is missing', async () => {
    const noRetry = loadConfig({ TAVILY_API_KEY: API_KEY, TAVILY_MAX_RETRIES: '0' });
    const { fetch } = fakeFetch(() => json(429, { detail: { error: 'Too many requests' } }));
    await assert.rejects(createTavilyService(noRetry, { fetch }).search({ query: 'x' }), (error) => {
      assert.equal(error.code, 'TAVILY_RATE_LIMITED');
      assert.equal('retryAfterSeconds' in error.details, false);
      return true;
    });
  });

  it('retries network failures and maps timeouts', async () => {
    const { fetch: flaky, calls } = fakeFetch((_call, n) => {
      if (n === 1) throw new TypeError('fetch failed');
      return json(200, searchResponse);
    });
    const ok = await createTavilyService(config, { fetch: flaky, ...noSleep }).search({ query: 'x' });
    assert.equal(ok.results.length, 2);
    assert.equal(calls.length, 2);

    const noRetry = loadConfig({ TAVILY_API_KEY: API_KEY, TAVILY_MAX_RETRIES: '0' });
    const timeout = async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };
    await assert.rejects(createTavilyService(noRetry, { fetch: timeout }).search({ query: 'x' }), { code: 'TAVILY_TIMEOUT' });
    const offline = async () => {
      throw new TypeError('fetch failed');
    };
    await assert.rejects(createTavilyService(noRetry, { fetch: offline }).search({ query: 'x' }), { code: 'TAVILY_UNREACHABLE' });
  });

  it('retries without the country filter when Tavily rejects it', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.body.country
        ? json(400, { detail: { error: "Invalid country. Must be one of: 'indonesia', ..." } })
        : json(200, searchResponse),
    );
    const result = await createTavilyService(config, { fetch, ...noSleep }).search({ query: 'x', countryCode: 'MM' });
    assert.equal(calls.length, 2);
    assert.equal('country' in calls[1].body, false);
    assert.equal(result.country, null);
    assert.equal(result.results.length, 2);
  });

  it('checks the key through the usage endpoint and caches the result', async () => {
    let clock = 1_000_000;
    const { fetch, calls } = fakeFetch(() =>
      json(200, {
        key: { usage: 120, limit: 1000, search_usage: 120 },
        account: { current_plan: 'Researcher', plan_usage: 120, plan_limit: 1000 },
      }),
    );
    const service = createTavilyService(config, { fetch, now: () => clock });

    const health = await service.healthCheck();
    assert.equal(health.ok, true);
    assert.deepEqual(health.usage, { plan: 'Researcher', creditsUsed: 120, creditLimit: 1000, creditsRemaining: 880 });
    assert.equal(calls[0].url, 'https://api.tavily.com/usage');
    assert.equal(calls[0].method, 'GET');

    await service.healthCheck();
    assert.equal(calls.length, 1, 'second check within 5 minutes uses the cache');
    clock += 5 * 60_000 + 1;
    await service.healthCheck();
    assert.equal(calls.length, 2);
  });

  it('reports a failing key in the health check', async () => {
    const { fetch } = fakeFetch(() => json(401, { detail: { error: 'Unauthorized' } }));
    const health = await createTavilyService(config, { fetch, ...noSleep }).healthCheck();
    assert.equal(health.ok, false);
    assert.equal(health.code, 'TAVILY_AUTH_FAILED');
  });
});
