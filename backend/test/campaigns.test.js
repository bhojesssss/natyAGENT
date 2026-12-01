import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { INDUSTRY_CATALOG, INDUSTRY_GROUP_LINKS, STARTER_INDUSTRIES } from '../src/agents/lead-finder/industries.js';
import { placeCategoriesFor } from '../src/agents/lead-finder/categories.js';
import { createApp } from '../src/createApp.js';
import { loadConfig } from '../src/config/env.js';
import { AppError } from '../src/utils/AppError.js';
import { silentLogger } from '../src/utils/logger.js';

const API_KEY = 'test-internal-api-key-0123456789abcdef';

function createMemoryCampaignRepository() {
  const rows = new Map();
  return {
    rows,
    async create(input) {
      const now = new Date().toISOString();
      const row = { id: randomUUID(), status: 'draft', description: null, ...input, created_at: now, updated_at: now };
      rows.set(row.id, row);
      return row;
    },
    async list({ status, countryCode, limit, offset }) {
      const all = [...rows.values()]
        .filter((r) => (!status || r.status === status) && (!countryCode || r.target_country_code === countryCode))
        .reverse();
      return { rows: all.slice(offset, offset + limit), total: all.length };
    },
    async findById(id) {
      return rows.get(id) ?? null;
    },
    async update(id, patch) {
      const row = rows.get(id);
      if (!row) throw AppError.notFound('Campaign not found');
      if (row.status === 'archived') throw AppError.conflict('Archived campaigns cannot be edited', 'CAMPAIGN_ARCHIVED');
      Object.assign(row, patch);
      return row;
    },
    async transition(id, { from, to }) {
      const row = rows.get(id);
      if (!row) throw AppError.notFound('Campaign not found');
      if (!from.includes(row.status)) {
        throw AppError.conflict('invalid', 'INVALID_STATUS_TRANSITION', { currentStatus: row.status });
      }
      row.status = to;
      return row;
    },
  };
}

describe('Campaign API', () => {
  let server;
  let baseUrl;
  let repo;

  const call = async (method, path, body, { auth = true } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (auth) headers['x-api-key'] = API_KEY;
    const res = await fetch(`${baseUrl}/api/campaigns${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };

  const createDraft = async (overrides = {}) =>
    (await call('POST', '/', { name: 'Klinik Gigi Jakarta', target_country_code: 'ID', ...overrides })).body.data;

  before(async () => {
    repo = createMemoryCampaignRepository();
    const config = loadConfig({ NODE_ENV: 'test', INTERNAL_API_KEY: API_KEY, RATE_LIMIT_MAX: '1000' });
    const app = createApp({ config, services: {}, repositories: { campaigns: repo }, logger: silentLogger });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(() => repo.rows.clear());
  after(() => server.close());

  it('requires the API key', async () => {
    const res = await call('GET', '/', undefined, { auth: false });
    assert.equal(res.status, 401);
  });

  it('creates a campaign with defaults and normalised input', async () => {
    const res = await call('POST', '/', {
      name: '  Klinik Gigi Jakarta ',
      target_country_code: 'id',
      target_cities: ['Jakarta', 'jakarta', ' Bandung '],
      target_industries: ['Dental clinic'],
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('location'), `/api/campaigns/${res.body.data.id}`);
    const campaign = res.body.data;
    assert.equal(campaign.name, 'Klinik Gigi Jakarta');
    assert.equal(campaign.target_country_code, 'ID');
    assert.deepEqual(campaign.target_cities, ['Jakarta', 'Bandung']);
    assert.equal(campaign.lead_limit, 50);
    assert.equal(campaign.min_score, 60);
    assert.equal(campaign.preferred_language, 'id');
    assert.equal(campaign.status, 'draft');
  });

  it('defaults to English outside Indonesia and respects an explicit language', async () => {
    assert.equal((await createDraft({ target_country_code: 'SG' })).preferred_language, 'en');
    assert.equal((await createDraft({ target_country_code: 'AU', preferred_language: 'id' })).preferred_language, 'id');
  });

  it('rejects invalid campaign payloads', async () => {
    const invalid = [
      [{ target_country_code: 'ID' }, 'name'],
      [{ name: 'x', target_country_code: 'XX' }, 'target_country_code'],
      [{ name: 'x', target_country_code: 'Indonesia' }, 'target_country_code'],
      [{ name: 'x', target_country_code: 'ID', lead_limit: 0 }, 'lead_limit'],
      [{ name: 'x', target_country_code: 'ID', lead_limit: 1001 }, 'lead_limit'],
      [{ name: 'x', target_country_code: 'ID', min_score: 101 }, 'min_score'],
      [{ name: 'x', target_country_code: 'ID', lead_limit: 10.5 }, 'lead_limit'],
      [{ name: 'x', target_country_code: 'ID', preferred_language: 'fr' }, 'preferred_language'],
      [{ name: 'x', target_country_code: 'ID', target_cities: 'Jakarta' }, 'target_cities'],
      [{ name: 'x', target_country_code: 'ID', status: 'active' }, ''],
    ];
    for (const [payload, path] of invalid) {
      const res = await call('POST', '/', payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      assert.ok(res.body.error.details.some((d) => d.path === path), `${JSON.stringify(payload)} -> ${JSON.stringify(res.body.error.details)}`);
    }
    assert.equal(repo.rows.size, 0);
  });

  it('rejects malformed JSON', async () => {
    const res = await fetch(`${baseUrl}/api/campaigns`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
      body: '{"name":',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_JSON');
  });

  it('lists campaigns with filters and pagination', async () => {
    await createDraft({ name: 'A', target_country_code: 'ID' });
    await createDraft({ name: 'B', target_country_code: 'SG' });
    await createDraft({ name: 'C', target_country_code: 'ID' });

    const all = await call('GET', '/?limit=2');
    assert.equal(all.status, 200);
    assert.equal(all.body.data.length, 2);
    assert.deepEqual(all.body.pagination, { limit: 2, offset: 0, total: 3 });

    const indonesia = await call('GET', '/?country=id');
    assert.deepEqual(indonesia.body.data.map((c) => c.name).sort(), ['A', 'C']);

    assert.equal((await call('GET', '/?status=running')).status, 400);
    assert.equal((await call('GET', '/?limit=500')).status, 400);
  });

  it('gets a campaign by id', async () => {
    const created = await createDraft();
    const res = await call('GET', `/${created.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.id, created.id);

    assert.equal((await call('GET', `/${randomUUID()}`)).status, 404);
    const malformed = await call('GET', '/not-a-uuid');
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error.details[0].path, 'id');
  });

  it('updates editable fields only', async () => {
    const created = await createDraft();
    const res = await call('PATCH', `/${created.id}`, { min_score: 75, target_cities: ['Surabaya'] });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.min_score, 75);
    assert.deepEqual(res.body.data.target_cities, ['Surabaya']);

    assert.equal((await call('PATCH', `/${created.id}`, {})).status, 400);
    const statusPatch = await call('PATCH', `/${created.id}`, { status: 'active' });
    assert.equal(statusPatch.status, 400);
    assert.match(statusPatch.body.error.details[0].message, /status/);
  });

  it('follows the campaign status lifecycle', async () => {
    const { id } = await createDraft();

    assert.equal((await call('POST', `/${id}/pause`)).status, 409);
    assert.equal((await call('POST', `/${id}/activate`)).body.data.status, 'active');
    assert.equal((await call('POST', `/${id}/pause`)).body.data.status, 'paused');
    assert.equal((await call('POST', `/${id}/resume`)).body.data.status, 'active');
    assert.equal((await call('POST', `/${id}/complete`)).body.data.status, 'completed');

    const resumeCompleted = await call('POST', `/${id}/resume`);
    assert.equal(resumeCompleted.status, 409);
    assert.equal(resumeCompleted.body.error.code, 'INVALID_STATUS_TRANSITION');

    assert.equal((await call('POST', `/${id}/archive`)).body.data.status, 'archived');
    const editArchived = await call('PATCH', `/${id}`, { name: 'New name' });
    assert.equal(editArchived.status, 409);
    assert.equal(editArchived.body.error.code, 'CAMPAIGN_ARCHIVED');
  });

  it('serves the industry suggestions with the place-matching rules', async () => {
    const res = await call('GET', '/industries');
    assert.equal(res.status, 200);
    const { industries, place_rules: rules, starters, group_links: links } = res.body.data;
    assert.equal(industries.length, INDUSTRY_CATALOG.length);
    assert.deepEqual(starters, STARTER_INDUSTRIES);
    assert.deepEqual(links, INDUSTRY_GROUP_LINKS);
    assert.equal(industries.find((entry) => entry.id === 'Cafe').places, true);
    assert.equal(industries.find((entry) => entry.id === 'Kontraktor').places, false);

    const matches = (text) => rules.some((rule) => new RegExp(rule.pattern).test(text));
    assert.equal(matches('klinik gigi'), true);
    assert.equal(matches('kontraktor'), false);
    assert.equal((await call('GET', '/industries', undefined, { auth: false })).status, 401);
  });

  it('returns 404 for unknown actions and campaigns', async () => {
    const { id } = await createDraft();
    assert.equal((await call('POST', `/${id}/explode`)).status, 404);
    assert.equal((await call('POST', `/${randomUUID()}/activate`)).status, 404);
  });
});

describe('industry catalog', () => {
  it('gives each industry an Indonesian and English label that the Lead Finder maps the same way', () => {
    const seen = new Set();
    for (const entry of INDUSTRY_CATALOG) {
      const key = entry.id.toLowerCase();
      assert.ok(!seen.has(key), `duplicate industry ${entry.id}`);
      seen.add(key);
      assert.ok(entry.group in INDUSTRY_GROUP_LINKS, `unknown group ${entry.group}`);
      assert.deepEqual(placeCategoriesFor(entry.en).sort(), placeCategoriesFor(entry.id).sort(), `${entry.id} / ${entry.en}`);
    }
    for (const starter of STARTER_INDUSTRIES) assert.ok(seen.has(starter.toLowerCase()), starter);
    for (const linked of Object.values(INDUSTRY_GROUP_LINKS).flat()) assert.ok(linked in INDUSTRY_GROUP_LINKS, linked);
  });

  it('marks the industries that map search cannot find', () => {
    const webOnly = INDUSTRY_CATALOG.filter((entry) => placeCategoriesFor(entry.id).length === 0).map((entry) => entry.id);
    assert.deepEqual(webOnly, ['Kontraktor', 'Pabrik', 'Event organizer', 'Percetakan']);
  });
});
