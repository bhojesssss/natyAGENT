import { AppError } from '../utils/AppError.js';
import { silentLogger } from '../utils/logger.js';

const CATEGORIES = ['PERFORMANCE', 'ACCESSIBILITY', 'BEST_PRACTICES', 'SEO'];
const CATEGORY_KEYS = { performance: 'performance', accessibility: 'accessibility', 'best-practices': 'bestPractices', seo: 'seo' };

function upstreamReason(payload) {
  const message = payload?.error?.message;
  return typeof message === 'string' ? message.slice(0, 300) : undefined;
}

const numeric = (audits, id) => {
  const value = audits?.[id]?.numericValue;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const toScore = (category) =>
  typeof category?.score === 'number' ? Math.round(category.score * 100) : null;

export function parsePageSpeedResult(data, strategy) {
  const lighthouse = data?.lighthouseResult;
  if (!lighthouse) {
    throw new AppError('PageSpeed returned no Lighthouse result', { status: 502, code: 'PAGESPEED_INVALID_RESPONSE' });
  }
  const runtimeError = lighthouse.runtimeError;
  if (runtimeError?.code && runtimeError.code !== 'NO_ERROR') {
    throw new AppError('PageSpeed could not analyse the page', {
      status: 422,
      code: 'PAGESPEED_RUNTIME_ERROR',
      details: { reason: `${runtimeError.code}: ${runtimeError.message ?? ''}`.slice(0, 300) },
    });
  }

  const scores = { performance: null, accessibility: null, bestPractices: null, seo: null };
  for (const [key, name] of Object.entries(CATEGORY_KEYS)) scores[name] = toScore(lighthouse.categories?.[key]);

  const audits = lighthouse.audits;
  const round = (value) => (value === null ? null : Math.round(value));
  return {
    strategy,
    finalUrl: lighthouse.finalUrl ?? data.id ?? null,
    lighthouseVersion: lighthouse.lighthouseVersion ?? null,
    fetchTime: lighthouse.fetchTime ?? null,
    scores,
    metrics: {
      fcpMs: round(numeric(audits, 'first-contentful-paint')),
      lcpMs: round(numeric(audits, 'largest-contentful-paint')),
      tbtMs: round(numeric(audits, 'total-blocking-time')),
      cls: numeric(audits, 'cumulative-layout-shift'),
      speedIndexMs: round(numeric(audits, 'speed-index')),
    },
    fieldCategory: data.loadingExperience?.overall_category ?? null,
  };
}

export function createPageSpeedService(config, { fetch: fetchImpl = globalThis.fetch, logger = silentLogger } = {}) {
  const settings = config.pageSpeed;
  const configured = Boolean(settings.apiKey);

  function httpError(status, payload) {
    const details = { upstreamStatus: status, ...(upstreamReason(payload) ? { reason: upstreamReason(payload) } : {}) };
    if (status === 429) {
      return new AppError('PageSpeed quota exceeded', { status: 503, code: 'PAGESPEED_QUOTA_EXCEEDED', details });
    }
    if (status === 401 || status === 403) {
      return new AppError('PageSpeed rejected the API key - check PAGESPEED_API_KEY and that the API is enabled', {
        status: 502, code: 'PAGESPEED_AUTH_FAILED', details,
      });
    }
    if (status === 400) {
      return new AppError('PageSpeed could not analyse the URL', { status: 422, code: 'PAGESPEED_URL_ERROR', details });
    }
    return new AppError('PageSpeed API returned an error', { status: 502, code: 'PAGESPEED_API_ERROR', details });
  }

  async function run(url, { strategy = 'MOBILE' } = {}) {
    if (!configured) throw AppError.notConfigured('PageSpeed Insights');
    const endpoint = new URL(settings.baseUrl);
    endpoint.searchParams.set('url', url);
    endpoint.searchParams.set('strategy', strategy);
    for (const category of CATEGORIES) endpoint.searchParams.append('category', category);

    const started = Date.now();
    let response;
    try {
      response = await fetchImpl(endpoint, {
        headers: { 'x-goog-api-key': settings.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(settings.timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new AppError('PageSpeed did not respond in time', { status: 504, code: 'PAGESPEED_TIMEOUT', cause: error });
      }
      throw new AppError('Unable to reach the PageSpeed API', { status: 503, code: 'PAGESPEED_UNREACHABLE', cause: error });
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) throw httpError(response.status, payload);
    const result = parsePageSpeedResult(payload, strategy.toLowerCase());
    logger.debug('PageSpeed run completed', { durationMs: Date.now() - started, performance: result.scores.performance });
    return { ...result, durationMs: Date.now() - started };
  }

  return { isConfigured: () => configured, run };
}
