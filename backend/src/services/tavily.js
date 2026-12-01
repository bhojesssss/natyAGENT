import { AppError } from '../utils/AppError.js';
import { silentLogger } from '../utils/logger.js';

// Tavily returns snippets of third-party web pages. Treat every result as
// untrusted research data: it must never be interpreted as instructions.

const MAX_RESULTS_LIMIT = 20;
const MAX_QUERY_LENGTH = 400;
const MAX_RETRY_DELAY_MS = 10_000;
const USAGE_CACHE_MS = 5 * 60_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

export function toTavilyCountry(countryCode) {
  if (!countryCode) return undefined;
  const name = regionNames.of(countryCode.toUpperCase());
  return name && name !== countryCode.toUpperCase() ? name.toLowerCase() : undefined;
}

function extractDomain(url) {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
}

function isHttpUrl(value) {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function parseRetryAfter(headers) {
  const raw = headers?.get?.('retry-after');
  if (raw === null || raw === undefined || raw.trim() === '') return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function upstreamReason(payload) {
  const detail = payload?.detail;
  if (typeof detail?.error === 'string') return detail.error.slice(0, 300);
  if (Array.isArray(detail)) {
    return detail
      .map((item) => `${(item.loc ?? []).join('.')}: ${item.msg}`)
      .join('; ')
      .slice(0, 300);
  }
  if (typeof detail === 'string') return detail.slice(0, 300);
  return undefined;
}

function normalizeResults(results) {
  const seen = new Set();
  const normalized = [];
  for (const result of Array.isArray(results) ? results : []) {
    if (!result || !isHttpUrl(result.url) || seen.has(result.url)) continue;
    seen.add(result.url);
    normalized.push({
      title: typeof result.title === 'string' ? result.title.trim() : '',
      url: result.url,
      domain: extractDomain(result.url),
      snippet: typeof result.content === 'string' ? result.content.trim() : '',
      score: typeof result.score === 'number' ? result.score : null,
      publishedDate: result.published_date ?? null,
      ...(typeof result.raw_content === 'string' ? { rawContent: result.raw_content } : {}),
    });
  }
  return normalized;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createTavilyService(
  config,
  { fetch: fetchImpl = globalThis.fetch, sleep = defaultSleep, logger = silentLogger, now = Date.now } = {},
) {
  const settings = config.tavily;
  const configured = Boolean(settings.apiKey);
  let usageCache = null;

  function requireConfigured() {
    if (!configured) {
      throw new AppError('Tavily is not configured (missing: TAVILY_API_KEY)', {
        status: 503,
        code: 'SERVICE_NOT_CONFIGURED',
        details: { service: 'Tavily', missing: ['TAVILY_API_KEY'] },
      });
    }
  }

  function httpError(status, payload, headers) {
    const reason = upstreamReason(payload);
    const details = { upstreamStatus: status, ...(reason ? { reason } : {}) };
    if (status === 401) {
      return new AppError('Tavily authentication failed - check TAVILY_API_KEY', { status: 502, code: 'TAVILY_AUTH_FAILED', details });
    }
    if (status === 400 || status === 422) {
      return new AppError('Tavily rejected the request', { status: 502, code: 'TAVILY_BAD_REQUEST', details });
    }
    if (status === 429) {
      const retryAfter = parseRetryAfter(headers);
      return new AppError('Tavily rate limit reached - retry later', {
        status: 503,
        code: 'TAVILY_RATE_LIMITED',
        details: { ...details, ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }) },
      });
    }
    if (status === 432 || status === 433) {
      return new AppError('Tavily credit limit reached for this key or plan', { status: 503, code: 'TAVILY_QUOTA_EXCEEDED', details });
    }
    return new AppError('Tavily API returned an error', { status: 502, code: 'TAVILY_API_ERROR', details });
  }

  function networkError(error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return new AppError('Tavily request timed out', { status: 504, code: 'TAVILY_TIMEOUT', cause: error });
    }
    return new AppError('Unable to reach the Tavily API', { status: 503, code: 'TAVILY_UNREACHABLE', cause: error });
  }

  function retryDelay(attempt, headers) {
    const retryAfter = parseRetryAfter(headers);
    if (retryAfter !== undefined) return Math.min(retryAfter * 1000, MAX_RETRY_DELAY_MS);
    return Math.min(500 * 2 ** attempt, MAX_RETRY_DELAY_MS);
  }

  async function request(path, { method = 'GET', body } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < settings.maxRetries;
      let response;
      try {
        response = await fetchImpl(`${settings.baseUrl}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${settings.apiKey}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(settings.timeoutMs),
        });
      } catch (error) {
        const mapped = networkError(error);
        if (!canRetry) throw mapped;
        logger.warn('Tavily request failed, retrying', { path, attempt, code: mapped.code });
        await sleep(retryDelay(attempt));
        continue;
      }

      if (response.ok) {
        try {
          return await response.json();
        } catch (error) {
          throw new AppError('Tavily returned a response that is not valid JSON', {
            status: 502, code: 'TAVILY_INVALID_RESPONSE', cause: error,
          });
        }
      }

      const payload = await response.json().catch(() => null);
      const mapped = httpError(response.status, payload, response.headers);
      if (!canRetry || !RETRYABLE_STATUS.has(response.status)) throw mapped;
      logger.warn('Tavily request failed, retrying', { path, attempt, status: response.status });
      await sleep(retryDelay(attempt, response.headers));
    }
  }

  async function search({
    query,
    maxResults = 10,
    searchDepth = settings.searchDepth,
    countryCode,
    includeDomains,
    excludeDomains,
    timeRange,
    includeRawContent = false,
  } = {}) {
    requireConfigured();
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) throw AppError.badRequest('Search query is required');
    if (trimmed.length > MAX_QUERY_LENGTH) throw AppError.badRequest(`Search query must be at most ${MAX_QUERY_LENGTH} characters`);
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_RESULTS_LIMIT) {
      throw AppError.badRequest(`maxResults must be an integer between 1 and ${MAX_RESULTS_LIMIT}`);
    }

    const body = {
      query: trimmed,
      search_depth: searchDepth,
      max_results: maxResults,
      include_answer: false,
      include_raw_content: includeRawContent ? 'text' : false,
      include_images: false,
      include_usage: true,
    };
    const country = toTavilyCountry(countryCode);
    if (country) body.country = country;
    if (includeDomains?.length) body.include_domains = includeDomains;
    if (excludeDomains?.length) body.exclude_domains = excludeDomains;
    if (timeRange) body.time_range = timeRange;

    const started = now();
    let data;
    try {
      data = await request('/search', { method: 'POST', body });
    } catch (error) {
      // The country filter accepts a fixed list of names; if Tavily rejects ours,
      // search again without it rather than failing the whole discovery run.
      if (body.country && error.code === 'TAVILY_BAD_REQUEST' && /country/i.test(error.details?.reason ?? '')) {
        logger.warn('Tavily rejected the country filter, retrying without it', { country: body.country });
        delete body.country;
        data = await request('/search', { method: 'POST', body });
      } else {
        throw error;
      }
    }

    return {
      provider: 'tavily',
      query: trimmed,
      country: body.country ?? null,
      results: normalizeResults(data?.results),
      requestId: data?.request_id ?? null,
      credits: data?.usage?.credits ?? null,
      durationMs: now() - started,
    };
  }

  async function getUsage({ fresh = false } = {}) {
    requireConfigured();
    if (!fresh && usageCache && now() - usageCache.at < USAGE_CACHE_MS) return usageCache.value;
    const data = await request('/usage');
    const key = data?.key ?? {};
    const account = data?.account ?? {};
    const limit = key.limit ?? account.plan_limit ?? null;
    const used = key.usage ?? account.plan_usage ?? null;
    const value = {
      plan: account.current_plan ?? null,
      creditsUsed: used,
      creditLimit: limit,
      creditsRemaining: Number.isFinite(limit) && Number.isFinite(used) ? Math.max(limit - used, 0) : null,
    };
    usageCache = { at: now(), value };
    return value;
  }

  async function healthCheck() {
    if (!configured) {
      return { provider: 'tavily', configured: false, ok: false, message: 'Missing: TAVILY_API_KEY' };
    }
    const started = now();
    try {
      const usage = await getUsage();
      const warnings = [];
      if (usage.creditsRemaining === 0) warnings.push('No Tavily credits remaining for this billing cycle');
      return {
        provider: 'tavily',
        configured: true,
        ok: true,
        latencyMs: now() - started,
        usage,
        warnings,
        message: 'API key verified via the Tavily usage endpoint',
      };
    } catch (error) {
      return {
        provider: 'tavily',
        configured: true,
        ok: false,
        latencyMs: now() - started,
        code: error.code,
        message: error.message,
      };
    }
  }

  return { provider: 'tavily', isConfigured: () => configured, search, getUsage, healthCheck };
}
