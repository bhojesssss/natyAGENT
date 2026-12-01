import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { buildResearchSources } from '../src/agents/business-researcher/sources.js';
import { ALL_PLACE_CATEGORIES, placeCategoriesFor } from '../src/agents/lead-finder/categories.js';
import { buildDiscoveryQueries, buildPlaceQueries, createLeadFinder, planDiscoveryQueries } from '../src/agents/lead-finder/index.js';
import { scoreInfoAvailability } from '../src/agents/lead-scorer/rules.js';
import { loadConfig } from '../src/config/env.js';
import { createGeoapifyService, parsePlace } from '../src/services/geoapify.js';
import { mapDbError } from '../src/services/supabase.js';
import { AppError } from '../src/utils/AppError.js';

const API_KEY = 'geo-test-key-0123456789';
const settings = { apiKey: API_KEY, baseUrl: 'https://api.geoapify.test', timeoutMs: 1000, maxRetries: 2, resultsPerQuery: 50 };

const feature = ({ name, osmId, website, phone, email, brand, country = 'id', city = 'Bandung', categories = ['catering', 'catering.cafe'], properties = {} }) => ({
  type: 'Feature',
  properties: {
    name,
    country_code: country,
    city,
    formatted: `${name ?? 'Unnamed'}, Jalan Braga 1, Bandung`,
    lat: -6.9175,
    lon: 107.6091,
    categories,
    place_id: `pid-${osmId}`,
    datasource: {
      sourcename: 'openstreetmap',
      raw: {
        osm_id: osmId,
        osm_type: 'n',
        ...(name ? { name } : {}),
        ...(website ? { website } : {}),
        ...(phone ? { phone } : {}),
        ...(email ? { 'contact:email': email } : {}),
        ...(brand ? { 'brand:wikidata': brand } : {}),
      },
    },
    ...properties,
  },
  geometry: { type: 'Point', coordinates: [107.6091, -6.9175] },
});

function jsonResponse(status, body, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body };
}

function fakeFetch(responses) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(new URL(String(url)));
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetch, calls };
}

const service = (responses, extra = {}) => {
  const { fetch, calls } = fakeFetch(responses);
  const sleeps = [];
  const geo = createGeoapifyService({ geoapify: { ...settings, ...extra } }, { fetch, sleep: async (ms) => sleeps.push(ms) });
  return { geo, calls, sleeps };
};

describe('Geoapify config', () => {
  it('reads Geoapify settings and rejects Supabase keys', () => {
    const config = loadConfig({ NODE_ENV: 'test', GEOAPIFY_API_KEY: 'abc', GEOAPIFY_RESULTS_PER_QUERY: '80', GEOAPIFY_API_BASE_URL: 'https://example.test/' });
    assert.deepEqual(config.geoapify, { apiKey: 'abc', baseUrl: 'https://example.test', timeoutMs: 20000, maxRetries: 2, resultsPerQuery: 80 });
    assert.throws(() => loadConfig({ NODE_ENV: 'test', GEOAPIFY_API_KEY: 'sb_secret_x' }), /GEOAPIFY_API_KEY/);
    assert.throws(() => loadConfig({ NODE_ENV: 'test', GEOAPIFY_RESULTS_PER_QUERY: '501' }));
  });
});

describe('createGeoapifyService', () => {
  it('finds an area, retrying without the city type, and caches it', async () => {
    const { geo, calls } = service([
      jsonResponse(200, { results: [] }),
      jsonResponse(200, { results: [{ place_id: 'jkt', state: 'Jakarta', result_type: 'state', country_code: 'id', formatted: 'Jakarta, Indonesia', rank: { confidence: 1 } }] }),
    ]);
    const area = await geo.findArea({ name: 'Jakarta', countryCode: 'ID' });
    assert.equal(area.placeId, 'jkt');
    assert.equal(area.resultType, 'state');
    assert.equal(area.requests, 2);
    assert.equal(calls[0].pathname, '/v1/geocode/search');
    assert.equal(calls[0].searchParams.get('type'), 'city');
    assert.equal(calls[0].searchParams.get('filter'), 'countrycode:id');
    assert.equal(calls[0].searchParams.get('format'), 'json');
    assert.equal(calls[0].searchParams.get('apiKey'), API_KEY);
    assert.equal(calls[1].searchParams.get('type'), null);

    const cached = await geo.findArea({ name: 'jakarta', countryCode: 'ID' });
    assert.equal(cached.placeId, 'jkt');
    assert.equal(cached.requests, 0);
    assert.equal(calls.length, 2);
  });

  it('ignores areas in another country or of the wrong kind', async () => {
    const { geo } = service([
      jsonResponse(200, { results: [{ place_id: 'x', city: 'Bandung', result_type: 'city', country_code: 'my' }] }),
      jsonResponse(200, { results: [{ place_id: 'y', street: 'Jalan Bandung', result_type: 'street', country_code: 'id' }] }),
    ]);
    const area = await geo.findArea({ name: 'Bandung', countryCode: 'ID' });
    assert.equal(area.placeId, undefined);
    assert.equal(area.requests, 2);
  });

  it('searches places inside an area and parses OpenStreetMap tags', async () => {
    const { geo, calls } = service([
      jsonResponse(200, {
        type: 'FeatureCollection',
        features: [
          feature({ name: 'Kopi Braga', osmId: 101, website: 'kopibraga.id', phone: '+62 22 1234', email: 'halo@kopibraga.id' }),
          feature({ name: 'Kopi Kenangan', osmId: -202, brand: 'Q111', email: 'not-an-email' }),
          feature({ name: 'Override', osmId: 303, properties: { website: 'https://override.id', contact: { phone: '0812' } } }),
        ],
      }),
    ]);
    const result = await geo.searchPlaces({ categories: ['catering.cafe', 'catering.restaurant'], placeId: 'bdg', limit: 50, offset: 100, lang: 'id' });
    const params = calls[0].searchParams;
    assert.equal(calls[0].pathname, '/v2/places');
    assert.equal(params.get('categories'), 'catering.cafe,catering.restaurant');
    assert.equal(params.get('filter'), 'place:bdg');
    assert.equal(params.get('limit'), '50');
    assert.equal(params.get('offset'), '100');
    assert.equal(params.get('lang'), 'id');

    const [braga, chain, override] = result.places;
    assert.deepEqual(braga.osm, { type: 'node', id: 101 });
    assert.equal(braga.url, 'https://www.openstreetmap.org/node/101');
    assert.equal(braga.website, 'kopibraga.id');
    assert.equal(braga.phone, '+62 22 1234');
    assert.equal(braga.email, 'halo@kopibraga.id');
    assert.equal(braga.countryCode, 'ID');
    assert.equal(chain.brandWikidata, 'Q111');
    assert.equal(chain.osm.id, 202);
    assert.equal(chain.email, null, 'invalid e-mail addresses are dropped');
    assert.equal(override.website, 'https://override.id');
    assert.equal(override.phone, '0812');
  });

  it('falls back to a map link when a place has no OpenStreetMap id', () => {
    const place = parsePlace({ properties: { name: 'X', lat: 1.5, lon: 2.5 } });
    assert.equal(place.osm, null);
    assert.equal(place.url, 'https://www.openstreetmap.org/?mlat=1.5&mlon=2.5#map=19/1.5/2.5');
    assert.equal(place.hasRawTags, false);
  });

  it('maps errors without exposing the API key', async () => {
    const { geo } = service([jsonResponse(401, { statusCode: 401, message: `Invalid apiKey ${API_KEY}` })]);
    const error = await geo.searchPlaces({ categories: ['catering.cafe'], placeId: 'p' }).catch((e) => e);
    assert.equal(error.code, 'GEOAPIFY_AUTH_FAILED');
    assert.ok(!error.message.includes(API_KEY));
    assert.equal(error.cause, undefined);

    const bad = service([jsonResponse(400, { message: 'Unknown category foo.bar' })]);
    const badError = await bad.geo.searchPlaces({ categories: ['foo.bar'], placeId: 'p' }).catch((e) => e);
    assert.equal(badError.code, 'GEOAPIFY_BAD_REQUEST');
    assert.equal(badError.details.reason, 'Unknown category foo.bar');
    assert.equal(bad.calls.length, 1, '400 is not retried');
  });

  it('retries rate limits and network failures', async () => {
    const timeout = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    const { geo, calls, sleeps } = service([jsonResponse(429, {}, { 'retry-after': '2' }), timeout, jsonResponse(200, { features: [] })]);
    const result = await geo.searchPlaces({ categories: ['catering.cafe'], placeId: 'p' });
    assert.deepEqual(result.places, []);
    assert.equal(calls.length, 3);
    assert.deepEqual(sleeps, [2000, 2000]);

    const failing = service([timeout, timeout, timeout]);
    await assert.rejects(failing.geo.searchPlaces({ categories: ['catering.cafe'], placeId: 'p' }), { code: 'GEOAPIFY_TIMEOUT' });
  });

  it('reports missing configuration', async () => {
    const geo = createGeoapifyService({ geoapify: { ...settings, apiKey: undefined } }, { fetch: async () => assert.fail('no request') });
    assert.equal(geo.isConfigured(), false);
    await assert.rejects(geo.searchPlaces({ categories: ['catering.cafe'], placeId: 'p' }), { code: 'SERVICE_NOT_CONFIGURED' });
    assert.deepEqual(await geo.healthCheck(), { provider: 'geoapify', configured: false, ok: false, message: 'Missing: GEOAPIFY_API_KEY' });
  });

  it('validates search input', async () => {
    const { geo } = service([]);
    await assert.rejects(geo.searchPlaces({ categories: [], placeId: 'p' }), { code: 'BAD_REQUEST' });
    await assert.rejects(geo.searchPlaces({ categories: ['catering.cafe'], placeId: 'p', limit: 501 }), { code: 'BAD_REQUEST' });
  });
});

describe('placeCategoriesFor', () => {
  const cases = [
    ['Klinik gigi', ['healthcare.dentist']],
    ['Dental clinic', ['healthcare.dentist']],
    ['Klinik', ['healthcare.clinic_or_praxis']],
    ['Klinik kecantikan', ['service.beauty']],
    ['Kafé', ['catering.cafe']],
    ['Coffee shop', ['catering.cafe']],
    ['Interior design', ['commercial.furniture_and_interior']],
    ['Kontraktor', []],
    ['Software house', []],
    ['', []],
  ];
  for (const [industry, expected] of cases) {
    it(`maps "${industry}"`, () => assert.deepEqual(placeCategoriesFor(industry), expected));
  }

  it('combines specific matches and uses well-formed category keys', () => {
    assert.deepEqual(placeCategoriesFor('Restoran & Cafe').sort(), ['catering.cafe', 'catering.fast_food', 'catering.restaurant']);
    for (const category of ALL_PLACE_CATEGORIES) assert.match(category, /^[a-z_]+(\.[a-z_]+)*$/);
    assert.ok(!ALL_PLACE_CATEGORIES.some((c) => c.startsWith('office.it')), 'IT companies are competitors');
  });
});

const campaign = {
  id: randomUUID(),
  target_country_code: 'ID',
  target_cities: ['Jakarta', 'Bandung'],
  target_industries: ['Klinik gigi', 'Kontraktor'],
  preferred_language: 'id',
  lead_limit: 50,
};

describe('place query planning', () => {
  it('covers every mapped industry and city before deeper pages', () => {
    const queries = buildPlaceQueries(campaign);
    assert.equal(queries.length, 10);
    assert.deepEqual(queries.slice(0, 3).map((q) => q.text), ['places: Klinik gigi @ Jakarta #1', 'places: Klinik gigi @ Bandung #1', 'places: Klinik gigi @ Jakarta #2']);
    assert.deepEqual(queries[0], {
      source: 'places',
      text: 'places: Klinik gigi @ Jakarta #1',
      industry: 'Klinik gigi',
      city: 'Jakarta',
      area: { name: 'Jakarta', type: 'city' },
      categories: ['healthcare.dentist'],
      page: 0,
    });
  });

  it('uses the whole country when no city is targeted', () => {
    const [query] = buildPlaceQueries({ ...campaign, target_cities: [] }, { toPage: 1 });
    assert.deepEqual(query.area, { name: 'Indonesia', type: 'country' });
    assert.equal(query.city, null);
  });

  it('orders Places before web search and keeps web search for unmapped industries', () => {
    const plan = planDiscoveryQueries(campaign, { places: true, search: true }).map((q) => q.text);
    assert.deepEqual(plan.slice(0, 4), ['places: Klinik gigi @ Jakarta #1', 'places: Klinik gigi @ Bandung #1', 'Kontraktor Jakarta', 'Kontraktor Bandung']);
    assert.equal(plan.at(-1), 'Klinik gigi Bandung website resmi');
    assert.deepEqual(planDiscoveryQueries(campaign, { places: false, search: true }), buildDiscoveryQueries(campaign));
    assert.ok(planDiscoveryQueries(campaign, { places: true, search: false }).every((q) => q.source === 'places'));
  });
});

function memoryLeads(existing = []) {
  const rows = [...existing];
  const sources = [];
  return {
    rows,
    sources,
    async countByCampaign(campaignId) {
      return rows.filter((row) => row.campaign_id === campaignId).length;
    },
    async findPotentialDuplicates({ domains, sourceIds, normalizedNames, countryCode }) {
      return {
        byDomain: rows.filter((row) => row.website_domain && domains.includes(row.website_domain)),
        byName: rows.filter((row) => normalizedNames.includes(row.normalized_name) && row.country_code === countryCode),
        bySource: sources.filter((source) => sourceIds.includes(source.external_id)),
      };
    },
    async createWithSource(leadRow, source) {
      const created = { id: randomUUID(), ...leadRow };
      rows.push(created);
      sources.push({ ...source, lead_id: created.id });
      return { lead: created };
    },
  };
}

function fakePlaces({ areas = {}, pages = {} }) {
  const calls = { findArea: [], searchPlaces: [] };
  return {
    calls,
    isConfigured: () => true,
    async findArea(request) {
      calls.findArea.push(request);
      const area = areas[request.name];
      if (area instanceof Error) throw area;
      return area ? { ...area, requests: 1 } : { requests: 1 };
    },
    async searchPlaces(request) {
      calls.searchPlaces.push(request);
      const page = pages[request.offset];
      if (page instanceof Error) throw page;
      return { places: (page ?? []).map(parsePlace) };
    },
  };
}

const noAi = {
  isConfigured: () => true,
  availability: () => ({ available: true }),
  async generateStructured() {
    assert.fail('Places discovery must not call the AI');
  },
};

const cafeCampaign = { ...campaign, target_cities: ['Bandung'], target_industries: ['Cafe'] };

describe('Lead Finder with Places', () => {
  it('creates leads from places without AI, with OpenStreetMap attribution', async () => {
    const existing = { id: randomUUID(), campaign_id: randomUUID(), normalized_name: 'kopi lama', country_code: 'ID', city: 'Bandung' };
    const leads = memoryLeads([existing]);
    const places = fakePlaces({
      areas: { Bandung: { placeId: 'bdg', name: 'Bandung', formatted: 'Bandung, West Java, Indonesia' } },
      pages: {
        0: [
          feature({ name: 'Kopi Braga', osmId: 1, website: 'www.KopiBraga.id/menu', phone: '022-123' }),
          feature({ name: 'Warung Kopi Asih', osmId: 2 }),
          feature({ name: 'Kopi Kenangan', osmId: 3, brand: 'Q1' }),
          feature({ name: undefined, osmId: 4 }),
          feature({ name: 'Kopi KL', osmId: 5, country: 'my' }),
          feature({ name: 'Kopi Insta', osmId: 6, website: 'https://instagram.com/kopiinsta' }),
          feature({ name: 'Kopi Lama', osmId: 7 }),
          feature({ name: 'NATY Coffee', osmId: 8, website: 'https://natynext.com' }),
        ],
      },
    });
    const finder = createLeadFinder({ places, ai: noAi, leads, tavily: null });
    const queries = buildPlaceQueries(cafeCampaign, { toPage: 1 });
    const { output } = await finder.run({ campaign: cafeCampaign, queries });

    assert.deepEqual(leads.rows.slice(1).map((row) => row.business_name), ['Kopi Braga', 'Kopi Insta', 'Warung Kopi Asih']);
    const braga = leads.rows.find((row) => row.business_name === 'Kopi Braga');
    assert.equal(braga.website_url, 'https://kopibraga.id');
    assert.equal(braga.website_domain, 'kopibraga.id');
    assert.equal(braga.public_phone, '022-123');
    assert.equal(braga.city, 'Bandung');
    assert.match(braga.address, /Jalan Braga/);

    const insta = leads.rows.find((row) => row.business_name === 'Kopi Insta');
    assert.equal(insta.website_url, null, 'a social profile is not a website');
    const instaSource = leads.sources.find((source) => source.lead_id === insta.id);
    assert.equal(instaSource.raw_data.contact.socials.website_field, 'https://instagram.com/kopiinsta');

    const source = leads.sources.find((s) => s.lead_id === braga.id);
    assert.equal(source.source_type, 'geoapify');
    assert.equal(source.external_id, 'osm:node/1');
    assert.equal(source.source_url, 'https://www.openstreetmap.org/node/1');
    assert.equal(source.raw_data.attribution, '© OpenStreetMap contributors');
    assert.match(source.raw_data.snippet, /OpenStreetMap listing/);

    assert.deepEqual(output.totals.places_rejected, { chain_branch: 1, unnamed: 1, other_country: 1, own_business: 1 });
    assert.equal(output.totals.duplicates, 1);
    assert.equal(output.totals.leads_created, 3);
    assert.equal(output.totals.geoapify_requests, 2);
    assert.deepEqual(output.queries_executed, ['places: Cafe @ Bandung #1']);
    assert.deepEqual(output.queries_exhausted, ['places: Cafe @ Bandung #2', 'places: Cafe @ Bandung #3', 'places: Cafe @ Bandung #4', 'places: Cafe @ Bandung #5']);
    assert.equal(places.calls.searchPlaces[0].lang, 'id');
    assert.equal(places.calls.searchPlaces[0].limit, 50);
    assert.deepEqual(places.calls.findArea[0], { name: 'Bandung', countryCode: 'ID', type: 'city' });
  });

  it('skips public facilities such as community health centres and state schools', async () => {
    const leads = memoryLeads();
    const places = fakePlaces({
      areas: { Bandung: { placeId: 'bdg', name: 'Bandung' } },
      pages: {
        0: [
          feature({ name: 'Puskesmas Citarip', osmId: 31 }),
          feature({ name: 'SD Negeri 2 Bandung', osmId: 32 }),
          feature({ name: 'SMPN 5 Bandung', osmId: 33 }),
          feature({ name: 'Klinik Dinas', osmId: 34, properties: { datasource: { raw: { osm_id: 34, osm_type: 'n', name: 'Klinik Dinas', 'operator:type': 'Government' } } } }),
          feature({ name: 'Madrasah Ibtidaiyah Miftahussalam', osmId: 35 }),
          feature({ name: 'Kopi Negeri Sembilan', osmId: 36 }),
        ],
      },
    });
    const finder = createLeadFinder({ places, ai: noAi, leads });
    const { output } = await finder.run({ campaign: cafeCampaign, queries: buildPlaceQueries(cafeCampaign, { toPage: 1 }) });
    assert.deepEqual(output.totals.places_rejected, { public_facility: 4 });
    assert.deepEqual(leads.rows.map((row) => row.business_name).sort(), ['Kopi Negeri Sembilan', 'Madrasah Ibtidaiyah Miftahussalam']);
  });

  it('pages through full result sets and skips places already stored', async () => {
    const leads = memoryLeads();
    const page = [feature({ name: 'A Cafe', osmId: 11 }), feature({ name: 'B Cafe', osmId: 12 })];
    const places = fakePlaces({ areas: { Bandung: { placeId: 'bdg', name: 'Bandung' } }, pages: { 0: page, 2: page } });
    const finder = createLeadFinder({ places, ai: noAi, leads, placeResultsPerQuery: 2 });
    const queries = buildPlaceQueries(cafeCampaign, { toPage: 2 });
    const { output } = await finder.run({ campaign: cafeCampaign, queries });
    assert.deepEqual(places.calls.searchPlaces.map((c) => c.offset), [0, 2]);
    assert.equal(places.calls.findArea.length, 1, 'the area is resolved once per run');
    assert.equal(output.totals.leads_created, 2);
    assert.equal(output.totals.duplicates, 2);
    assert.deepEqual(output.queries_exhausted, []);
  });

  it('records unknown areas as executed and retries failed lookups later', async () => {
    const places = fakePlaces({ areas: {} });
    const finder = createLeadFinder({ places, ai: noAi, leads: memoryLeads() });
    const { output } = await finder.run({ campaign: cafeCampaign, queries: buildPlaceQueries(cafeCampaign, { toPage: 1 }) });
    assert.equal(output.queries[0].error, 'AREA_NOT_FOUND');
    assert.deepEqual(output.queries_executed, ['places: Cafe @ Bandung #1']);
    assert.equal(places.calls.searchPlaces.length, 0);

    const failing = fakePlaces({ areas: { Bandung: new AppError('down', { code: 'GEOAPIFY_UNREACHABLE', status: 503 }) } });
    const failingFinder = createLeadFinder({ places: failing, ai: noAi, leads: memoryLeads() });
    const error = await failingFinder.run({ campaign: cafeCampaign, queries: buildPlaceQueries(cafeCampaign, { toPage: 1 }) }).catch((e) => e);
    assert.equal(error.code, 'DISCOVERY_FAILED');
    assert.equal(error.partialOutput.errors[0].stage, 'geocode');
    assert.deepEqual(error.partialOutput.queries_executed, []);
  });

  it('keeps running Places queries when Gemini is out of quota', async () => {
    const places = fakePlaces({ areas: { Bandung: { placeId: 'bdg', name: 'Bandung' } }, pages: { 0: [feature({ name: 'A Cafe', osmId: 21 })] } });
    const tavily = { isConfigured: () => true, search: async () => assert.fail('no web search without AI') };
    const ai = { ...noAi, availability: () => ({ available: false }) };
    const finder = createLeadFinder({ places, tavily, ai, leads: memoryLeads() });
    const queries = planDiscoveryQueries({ ...cafeCampaign, target_industries: ['Cafe', 'Kontraktor'] }, { places: true, search: true }).slice(0, 2);
    const { output } = await finder.run({ campaign: cafeCampaign, queries });
    assert.equal(output.totals.leads_created, 1);
    assert.equal(output.stopped_reason, 'ai_quota_exhausted');
    assert.deepEqual(output.queries_executed, ['places: Cafe @ Bandung #1']);
  });
});

describe('Places leads downstream', () => {
  it('feeds the OpenStreetMap listing to research as a numbered source', () => {
    const lead = {
      sources: [
        {
          source_type: 'geoapify',
          source_url: 'https://www.openstreetmap.org/node/1',
          raw_data: { title: 'Kopi Braga', snippet: 'OpenStreetMap listing (via Geoapify) for "Kopi Braga". Phone listed: 022-123.' },
        },
      ],
    };
    const { sources } = buildResearchSources({ lead, audit: null });
    assert.equal(sources[0].id, 'S1');
    assert.equal(sources[0].kind, 'discovery');
    assert.match(sources[0].content, /Phone listed/);
  });

  it('counts a listed phone as a contact channel and an address as a location', () => {
    const analysis = { digital_presence: { website_status: 'none' }, verified_facts: [] };
    const bare = { website_url: null, city: null };
    assert.equal(scoreInfoAvailability({ lead: bare, audit: null, analysis }).points, 0);
    const listed = { ...bare, address: 'Jalan Braga 1, Bandung', public_phone: '022-123' };
    assert.equal(scoreInfoAvailability({ lead: listed, audit: null, analysis }).points, 2 + 3);
  });

  it('reports an outdated schema when the source type is not allowed yet', () => {
    const error = mapDbError({ code: '23514', message: 'new row for relation "lead_sources" violates check constraint "lead_sources_source_type_check"' }, 'create lead source');
    assert.equal(error.code, 'DB_SCHEMA_OUTDATED');
    assert.equal(mapDbError({ code: '23514', message: 'violates check constraint "leads_status_check"' }, 'x').code, 'DB_CHECK_VIOLATION');
  });
});

import { brandKey, isChainName } from '../src/agents/lead-finder/chains.js';

describe('chain detection', () => {
  it('matches known chains by prefix, ambiguous words only exactly', () => {
    assert.equal(isChainName('tomoro coffe'), true);
    assert.equal(isChainName('tomoro'), true);
    assert.equal(isChainName('kopi kenangan dago'), true);
    assert.equal(isChainName('dunkin donuts'), true);
    assert.equal(isChainName('roti'), true);
    assert.equal(isChainName('roti bakar 88'), false);
    assert.equal(isChainName('yogya'), true);
    assert.equal(isChainName('yogya bakery'), false);
    assert.equal(isChainName('kopi guyu'), false);
    assert.equal(isChainName('jabarano coffee'), false, 'mid-sized local chains can still be clients');
  });

  it('ignores generic or very short brand names', () => {
    assert.equal(brandKey('Kopi'), null);
    assert.equal(brandKey('ABC'), null);
    assert.equal(brandKey('Es Kopi Nusantara'), 'es kopi nusantara');
  });

  it('rejects untagged branches of a chain seen with a Wikidata brand in the same run', async () => {
    const tagged = feature({ name: 'Kedai Nusantara Dago', osmId: 41, brand: 'Q9' });
    tagged.properties.datasource.raw.brand = 'Kedai Nusantara';
    const leads = memoryLeads();
    const places = fakePlaces({
      areas: { Bandung: { placeId: 'bdg', name: 'Bandung' } },
      pages: {
        0: [
          tagged,
          feature({ name: 'Kedai Nusantara Braga', osmId: 42 }),
          feature({ name: 'Tomoro Coffe', osmId: 43 }),
          feature({ name: 'Kopi Guyu', osmId: 44 }),
        ],
      },
    });
    const finder = createLeadFinder({ places, ai: noAi, leads });
    const { output } = await finder.run({ campaign: cafeCampaign, queries: buildPlaceQueries(cafeCampaign, { toPage: 1 }) });
    assert.deepEqual(output.totals.places_rejected, { chain_branch: 3 });
    assert.deepEqual(leads.rows.map((row) => row.business_name), ['Kopi Guyu']);
  });
});
