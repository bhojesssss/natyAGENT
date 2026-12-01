import { AppError } from '../utils/AppError.js';
import { silentLogger } from '../utils/logger.js';

// Geoapify serves OpenStreetMap data. Names, websites and every other tag are
// written by the public: treat them as untrusted research data, never as
// instructions. Results may be stored; OpenStreetMap attribution is required
// wherever they are shown, and Geoapify attribution on the free plan.

export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
export const OSM_LICENSE = 'ODbL 1.0';
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

const MAX_PAGE_SIZE = 500;
const MAX_RETRY_DELAY_MS = 10_000;
const AREA_CACHE_MS = 24 * 60 * 60_000;
const HEALTH_CACHE_MS = 10 * 60_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const AREA_RESULT_TYPES = new Set(['city', 'county', 'state', 'district', 'suburb', 'country']);
const OSM_TYPES = { n: 'node', w: 'way', r: 'relation', node: 'node', way: 'way', relation: 'relation' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const clean = (value, max = 300) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

const firstTag = (tags, keys, max) => {
  for (const key of keys) {
    const value = clean(tags?.[key], max);
    if (value) return value;
  }
  return null;
};

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function osmUrl(osm, lat, lon) {
  if (osm) return `https://www.openstreetmap.org/${osm.type}/${osm.id}`;
  if (lat === null || lon === null) return null;
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`;
}

// Places responses document only address fields; contact details come from
// the raw OpenStreetMap tags when Geoapify includes them.
export function parsePlace(feature) {
  const p = feature?.properties ?? {};
  const raw = p.datasource?.raw && typeof p.datasource.raw === 'object' ? p.datasource.raw : {};
  const osmType = OSM_TYPES[raw.osm_type] ?? null;
  const osmId = Number.isSafeInteger(raw.osm_id) ? Math.abs(raw.osm_id) : null;
  const osm = osmType && osmId ? { type: osmType, id: osmId } : null;
  const lat = finite(p.lat ?? feature?.geometry?.coordinates?.[1]);
  const lon = finite(p.lon ?? feature?.geometry?.coordinates?.[0]);
  const email = clean(p.contact?.email, 200) ?? firstTag(raw, ['email', 'contact:email'], 200);
  const address = clean(p.formatted, 300) ?? clean([p.address_line1, p.address_line2].filter(Boolean).join(', '), 300);

  return {
    placeId: clean(p.place_id, 300),
    name: clean(p.name, 200) ?? firstTag(raw, ['name'], 200),
    categories: Array.isArray(p.categories) ? p.categories.filter((c) => typeof c === 'string').slice(0, 20) : [],
    countryCode: clean(p.country_code, 2)?.toUpperCase() ?? null,
    city: clean(p.city, 120),
    address,
    lat,
    lon,
    osm,
    url: osmUrl(osm, lat, lon),
    website: clean(p.website, 500) ?? firstTag(raw, ['website', 'contact:website', 'url'], 500),
    phone: clean(p.contact?.phone, 60) ?? firstTag(raw, ['phone', 'contact:phone', 'contact:mobile', 'contact:whatsapp'], 60),
    email: email && EMAIL.test(email) ? email : null,
    openingHours: clean(p.opening_hours, 300) ?? firstTag(raw, ['opening_hours'], 300),
    socials: Object.fromEntries(
      [
        ['instagram', firstTag(raw, ['contact:instagram', 'instagram'], 300)],
        ['facebook', firstTag(raw, ['contact:facebook', 'facebook'], 300)],
      ].filter(([, value]) => value),
    ),
    brand: firstTag(raw, ['brand'], 120),
    brandWikidata: firstTag(raw, ['brand:wikidata'], 40),
    operatorType: firstTag(raw, ['operator:type'], 40)?.toLowerCase() ?? null,
    hasRawTags: Object.keys(raw).length > 0,
  };
}

function parseArea(result) {
  if (!result?.place_id) return null;
  return {
    placeId: String(result.place_id),
    name: clean(result.city ?? result.county ?? result.state ?? result.country ?? result.formatted, 200),
    formatted: clean(result.formatted, 300),
    resultType: clean(result.result_type, 40),
    countryCode: clean(result.country_code, 2)?.toUpperCase() ?? null,
    confidence: finite(result.rank?.confidence),
    lat: finite(result.lat),
    lon: finite(result.lon),
  };
}

function parseRetryAfter(headers) {
  const raw = headers?.get?.('retry-after');
  if (raw === null || raw === undefined || raw.trim() === '') return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

const upstreamReason = (payload) => clean(payload?.message ?? payload?.error, 300) ?? undefined;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createGeoapifyService(
  config,
  { fetch: fetchImpl = globalThis.fetch, sleep = defaultSleep, logger = silentLogger, now = Date.now } = {},
) {
  const settings = config.geoapify;
  const configured = Boolean(settings?.apiKey);
  const areaCache = new Map();
  let healthCache = null;

  function requireConfigured() {
    if (!configured) {
      throw new AppError('Geoapify is not configured (missing: GEOAPIFY_API_KEY)', {
        status: 503,
        code: 'SERVICE_NOT_CONFIGURED',
        details: { service: 'Geoapify', missing: ['GEOAPIFY_API_KEY'] },
      });
    }
  }

  function httpError(status, payload, headers) {
    const reason = upstreamReason(payload);
    const details = { upstreamStatus: status, ...(reason ? { reason } : {}) };
    if (status === 401 || status === 403) {
      return new AppError('Geoapify authentication failed - check GEOAPIFY_API_KEY', { status: 502, code: 'GEOAPIFY_AUTH_FAILED', details });
    }
    if (status === 400 || status === 422) {
      return new AppError('Geoapify rejected the request', { status: 502, code: 'GEOAPIFY_BAD_REQUEST', details });
    }
    if (status === 429) {
      const retryAfter = parseRetryAfter(headers);
      return new AppError('Geoapify rate limit or daily credit limit reached - retry later', {
        status: 503,
        code: 'GEOAPIFY_RATE_LIMITED',
        details: { ...details, ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }) },
      });
    }
    return new AppError('Geoapify API returned an error', { status: 502, code: 'GEOAPIFY_API_ERROR', details });
  }

  // The API key travels in the query string, so neither the URL nor the
  // underlying fetch error is ever attached to errors or logs.
  function networkError(error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return new AppError('Geoapify request timed out', { status: 504, code: 'GEOAPIFY_TIMEOUT' });
    }
    return new AppError('Unable to reach the Geoapify API', { status: 503, code: 'GEOAPIFY_UNREACHABLE' });
  }

  function retryDelay(attempt, headers) {
    const retryAfter = parseRetryAfter(headers);
    if (retryAfter !== undefined) return Math.min(retryAfter * 1000, MAX_RETRY_DELAY_MS);
    return Math.min(1000 * 2 ** attempt, MAX_RETRY_DELAY_MS);
  }

  async function request(path, params) {
    const url = new URL(`${settings.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    url.searchParams.set('apiKey', settings.apiKey);

    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < settings.maxRetries;
      let response;
      try {
        response = await fetchImpl(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(settings.timeoutMs),
        });
      } catch (error) {
        const mapped = networkError(error);
        if (!canRetry) throw mapped;
        logger.warn('Geoapify request failed, retrying', { path, attempt, code: mapped.code });
        await sleep(retryDelay(attempt));
        continue;
      }

      if (response.ok) {
        try {
          return await response.json();
        } catch {
          throw new AppError('Geoapify returned a response that is not valid JSON', { status: 502, code: 'GEOAPIFY_INVALID_RESPONSE' });
        }
      }

      const payload = await response.json().catch(() => null);
      const mapped = httpError(response.status, payload, response.headers);
      if (!canRetry || !RETRYABLE_STATUS.has(response.status)) throw mapped;
      logger.warn('Geoapify request failed, retrying', { path, attempt, status: response.status });
      await sleep(retryDelay(attempt, response.headers));
    }
  }

  // Resolves a city (or a whole country) to a Geoapify place id whose boundary
  // filters the Places search. Returns null when nothing suitable is found.
  async function findArea({ name, countryCode, type = 'city' }) {
    requireConfigured();
    const text = clean(name, 200);
    if (!text) throw AppError.badRequest('Area name is required');
    const country = countryCode ? String(countryCode).toLowerCase() : undefined;
    const key = `${type}|${country ?? ''}|${text.toLowerCase()}`;
    const cached = areaCache.get(key);
    if (cached && now() - cached.at < AREA_CACHE_MS) return { ...cached.value, requests: 0 };

    let requests = 0;
    const lookup = async (withType) => {
      requests += 1;
      const data = await request('/v1/geocode/search', {
        text,
        type: withType ? type : undefined,
        filter: country ? `countrycode:${country}` : undefined,
        format: 'json',
        limit: 1,
        lang: 'en',
      });
      const area = parseArea(data?.results?.[0]);
      if (!area || (country && area.countryCode && area.countryCode !== country.toUpperCase())) return null;
      return withType || AREA_RESULT_TYPES.has(area.resultType) ? area : null;
    };

    // Some places (e.g. Jakarta, a province) are not typed as a city.
    const area = (await lookup(true)) ?? (type === 'country' ? null : await lookup(false));
    areaCache.set(key, { at: now(), value: area });
    return area ? { ...area, requests } : { requests };
  }

  async function searchPlaces({ categories, placeId, limit = 20, offset = 0, lang = 'en' }) {
    requireConfigured();
    if (!Array.isArray(categories) || !categories.length) throw AppError.badRequest('At least one place category is required');
    if (!placeId) throw AppError.badRequest('An area place id is required');
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw AppError.badRequest(`limit must be an integer between 1 and ${MAX_PAGE_SIZE}`);
    }
    const started = now();
    const data = await request('/v2/places', {
      categories: categories.join(','),
      filter: `place:${placeId}`,
      limit,
      offset,
      lang,
    });
    const features = Array.isArray(data?.features) ? data.features : [];
    return {
      provider: 'geoapify',
      places: features.map(parsePlace),
      durationMs: now() - started,
    };
  }

  async function healthCheck() {
    if (!configured) {
      return { provider: 'geoapify', configured: false, ok: false, message: 'Missing: GEOAPIFY_API_KEY' };
    }
    if (healthCache && now() - healthCache.at < HEALTH_CACHE_MS) return healthCache.value;
    const started = now();
    let value;
    try {
      const area = await findArea({ name: 'Jakarta', countryCode: 'ID' });
      value = {
        provider: 'geoapify',
        configured: true,
        ok: Boolean(area.placeId),
        latencyMs: now() - started,
        message: area.placeId ? 'API key verified with a geocoding request' : 'Geocoding returned no result for the test city',
      };
    } catch (error) {
      value = { provider: 'geoapify', configured: true, ok: false, latencyMs: now() - started, code: error.code, message: error.message };
    }
    healthCache = { at: now(), value };
    return value;
  }

  return {
    provider: 'geoapify',
    attribution: { text: OSM_ATTRIBUTION, license: OSM_LICENSE, url: OSM_COPYRIGHT_URL, poweredBy: 'Geoapify' },
    isConfigured: () => configured,
    findArea,
    searchPlaces,
    healthCheck,
  };
}
