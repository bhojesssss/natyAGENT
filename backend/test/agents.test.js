import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../src/createApp.js';
import { loadConfig } from '../src/config/env.js';
import { AppError } from '../src/utils/AppError.js';
import { silentLogger } from '../src/utils/logger.js';
import { createAgentRunner } from '../src/workflows/agentRunner.js';

const API_KEY = 'test-internal-api-key-0123456789abcdef';

function memoryAgentRuns() {
  const rows = new Map();
  return {
    rows,
    // Returns copies, like a real database round trip.
    async create(run) {
      const row = { id: randomUUID(), started_at: new Date().toISOString(), output: null, error: null, ...run };
      rows.set(row.id, row);
      return { ...row };
    },
    async update(id, patch) {
      Object.assign(rows.get(id), patch);
      return { ...rows.get(id) };
    },
    async findById(id) {
      return rows.has(id) ? { ...rows.get(id) } : null;
    },
    async list({ campaignId, limit, offset }) {
      const all = [...rows.values()].filter((row) => !campaignId || row.campaign_id === campaignId);
      return { rows: all.slice(offset, offset + limit), total: all.length };
    },
    async findActive({ agentName, campaignId }) {
      return [...rows.values()].find((r) => r.agent_name === agentName && r.campaign_id === campaignId && ['queued', 'running'].includes(r.status)) ?? null;
    },
    async executedQueries({ campaignId }) {
      return [...rows.values()]
        .filter((r) => r.campaign_id === campaignId && r.status === 'succeeded')
        .flatMap((r) => [...(r.output?.queries_executed ?? []), ...(r.output?.queries_exhausted ?? [])]);
    },
  };
}

describe('createAgentRunner', () => {
  it('records a successful run with output and token usage', async () => {
    const agentRuns = memoryAgentRuns();
    const runner = createAgentRunner({ agentRuns });
    const run = await runner.start({
      agentName: 'lead_finder',
      input: { a: 1 },
      task: async () => ({ output: { done: true }, model: 'gemini-test', usage: { inputTokens: 10, outputTokens: 5 } }),
    });
    assert.equal(run.status, 'running');
    await runner.whenIdle();
    const stored = agentRuns.rows.get(run.id);
    assert.equal(stored.status, 'succeeded');
    assert.deepEqual(stored.output, { done: true });
    assert.equal(stored.model, 'gemini-test');
    assert.equal(stored.input_tokens, 10);
    assert.equal(stored.output_tokens, 5);
    assert.ok(stored.finished_at);
    assert.ok(Number.isInteger(stored.duration_ms));
  });

  it('hands each background run to keepAlive (waitUntil on Vercel) until it is recorded', async () => {
    const agentRuns = memoryAgentRuns();
    const kept = [];
    const runner = createAgentRunner({ agentRuns, keepAlive: (promise) => kept.push(promise) });
    const run = await runner.start({ agentName: 'lead_finder', task: async () => ({ output: { ok: true } }) });
    assert.equal(kept.length, 1);
    await kept[0];
    assert.equal(agentRuns.rows.get(run.id).status, 'succeeded');
  });

  it('records failures without leaking unexpected error messages', async () => {
    const agentRuns = memoryAgentRuns();
    const runner = createAgentRunner({ agentRuns });
    const known = await runner.start({
      agentName: 'lead_finder',
      task: async () => {
        const error = new AppError('Lead discovery failed', { code: 'DISCOVERY_FAILED', status: 502 });
        error.partialOutput = { errors: [1] };
        throw error;
      },
    });
    const unknown = await runner.start({
      agentName: 'lead_finder',
      task: async () => {
        throw new Error('secret connection string postgres://user:pass@host');
      },
    });
    await runner.whenIdle();
    assert.equal(agentRuns.rows.get(known.id).status, 'failed');
    assert.equal(agentRuns.rows.get(known.id).error.code, 'DISCOVERY_FAILED');
    assert.deepEqual(agentRuns.rows.get(known.id).output, { errors: [1] });
    assert.deepEqual(agentRuns.rows.get(unknown.id).error, { code: 'INTERNAL_ERROR', message: 'Unexpected error during the agent run' });
  });

  it('prevents concurrent runs with the same lock key and releases it afterwards', async () => {
    const runner = createAgentRunner({ agentRuns: memoryAgentRuns() });
    let release;
    const blocked = new Promise((resolve) => {
      release = resolve;
    });
    await runner.start({ agentName: 'lead_finder', lockKey: 'k', task: () => blocked.then(() => ({ output: {} })) });
    await assert.rejects(runner.start({ agentName: 'lead_finder', lockKey: 'k', task: async () => ({}) }), { code: 'RUN_IN_PROGRESS' });
    release();
    await runner.whenIdle();
    assert.equal(runner.isLocked('k'), false);
  });

  it('releases the lock when the run cannot be created', async () => {
    const runner = createAgentRunner({
      agentRuns: {
        async create() {
          throw new AppError('db down', { code: 'DB_ERROR', status: 502 });
        },
      },
    });
    await assert.rejects(runner.start({ agentName: 'lead_finder', lockKey: 'k', task: async () => ({}) }), { code: 'DB_ERROR' });
    assert.equal(runner.isLocked('k'), false);
  });
});

describe('Agents and Leads API', () => {
  let server;
  let baseUrl;
  let state;

  const call = async (method, path, body) => {
    const res = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };

  const activeCampaign = (overrides = {}) => {
    const row = {
      id: randomUUID(),
      status: 'active',
      target_country_code: 'ID',
      target_cities: ['Jakarta'],
      target_industries: ['Klinik gigi'],
      preferred_language: 'id',
      lead_limit: 10,
      ...overrides,
    };
    state.campaigns.set(row.id, row);
    return row;
  };

  before(async () => {
    state = { campaigns: new Map(), leadCount: 0, leadRows: [], lastListArgs: null, finderCalls: [], configured: true, placesConfigured: false, aiAvailability: { available: true } };
    const agentRuns = memoryAgentRuns();
    state.agentRuns = agentRuns;
    const repositories = {
      campaigns: { findById: async (id) => state.campaigns.get(id) ?? null },
      leads: {
        countByCampaign: async () => state.leadCount,
        list: async (args) => {
          state.lastListArgs = args;
          return { rows: state.leadRows, total: state.leadRows.length };
        },
        findById: async (id) => state.leadRows.find((row) => row.id === id) ?? null,
      },
      agentRuns,
    };
    const services = {
      tavily: { isConfigured: () => state.configured },
      ai: { isConfigured: () => true, availability: () => state.aiAvailability },
      places: { isConfigured: () => state.placesConfigured },
    };
    const agents = {
      leadFinder: {
        run: async ({ campaign, queries }) => {
          state.finderCalls.push({ campaign, queries });
          return { output: { queries_executed: queries.map((q) => q.text), totals: { leads_created: 1 } }, model: 'gemini-test', usage: {} };
        },
      },
    };
    state.runner = createAgentRunner({ agentRuns });
    const config = loadConfig({ NODE_ENV: 'test', INTERNAL_API_KEY: API_KEY, RATE_LIMIT_MAX: '1000', LEAD_FINDER_MAX_QUERIES_PER_RUN: '2' });
    const app = createApp({ config, services, repositories, agents, agentRunner: state.runner, logger: silentLogger });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(() => {
    state.campaigns.clear();
    state.agentRuns.rows.clear();
    state.finderCalls.length = 0;
    state.leadCount = 0;
    state.configured = true;
    state.placesConfigured = false;
    state.aiAvailability = { available: true };
  });

  after(() => server.close());

  it('starts a discovery run and records it', async () => {
    const campaign = activeCampaign();
    const res = await call('POST', '/agents/discover', { campaign_id: campaign.id });
    assert.equal(res.status, 202);
    assert.equal(res.headers.get('location'), `/api/agents/runs/${res.body.data.id}`);
    assert.equal(res.body.data.agent_name, 'lead_finder');
    assert.deepEqual(res.body.data.input.queries, ['Klinik gigi Jakarta', 'Klinik gigi di Jakarta']);

    await state.runner.whenIdle();
    const run = await call('GET', `/agents/runs/${res.body.data.id}`);
    assert.equal(run.body.data.status, 'succeeded');
    assert.deepEqual(run.body.data.output.queries_executed, ['Klinik gigi Jakarta', 'Klinik gigi di Jakarta']);

    const next = await call('POST', '/agents/discover', { campaign_id: campaign.id, max_queries: 5 });
    assert.equal(next.status, 202);
    assert.deepEqual(next.body.data.input.queries, ['Klinik gigi Jakarta website resmi'], 'later runs continue with unused queries');
    await state.runner.whenIdle();

    const exhausted = await call('POST', '/agents/discover', { campaign_id: campaign.id });
    assert.equal(exhausted.status, 409);
    assert.equal(exhausted.body.error.code, 'NO_PENDING_QUERIES');

    const runs = await call('GET', `/agents/runs?campaign_id=${campaign.id}`);
    assert.equal(runs.body.pagination.total, 2);
  });

  it('validates discovery preconditions', async () => {
    assert.equal((await call('POST', '/agents/discover', {})).status, 400);
    assert.equal((await call('POST', '/agents/discover', { campaign_id: 'x' })).status, 400);
    assert.equal((await call('POST', '/agents/discover', { campaign_id: randomUUID(), extra: 1 })).status, 400);
    assert.equal((await call('POST', '/agents/discover', { campaign_id: randomUUID() })).status, 404);

    const draft = activeCampaign({ status: 'draft' });
    const notActive = await call('POST', '/agents/discover', { campaign_id: draft.id });
    assert.equal(notActive.status, 409);
    assert.equal(notActive.body.error.code, 'CAMPAIGN_NOT_ACTIVE');

    const noIndustry = activeCampaign({ target_industries: [] });
    const incomplete = await call('POST', '/agents/discover', { campaign_id: noIndustry.id });
    assert.equal(incomplete.status, 422);
    assert.equal(incomplete.body.error.code, 'CAMPAIGN_INCOMPLETE');

    const full = activeCampaign({ lead_limit: 3 });
    state.leadCount = 3;
    const limit = await call('POST', '/agents/discover', { campaign_id: full.id });
    assert.equal(limit.status, 409);
    assert.equal(limit.body.error.code, 'LEAD_LIMIT_REACHED');
    state.leadCount = 0;

    state.configured = false;
    const unconfigured = await call('POST', '/agents/discover', { campaign_id: activeCampaign().id });
    assert.equal(unconfigured.status, 503);
    assert.equal(unconfigured.body.error.code, 'SERVICE_NOT_CONFIGURED');
    assert.equal(state.finderCalls.length, 0);
  });

  it('discovers through Geoapify when web search is unavailable', async () => {
    state.placesConfigured = true;
    state.configured = false;
    const campaign = activeCampaign();
    const res = await call('POST', '/agents/discover', { campaign_id: campaign.id });
    assert.equal(res.status, 202);
    assert.deepEqual(res.body.data.input.queries, ['places: Klinik gigi @ Jakarta #1', 'places: Klinik gigi @ Jakarta #2']);
    assert.deepEqual(res.body.data.input.sources, { places: true, web_search: false });
    await state.runner.whenIdle();

    state.configured = true;
    state.aiAvailability = { available: false, nextAvailableAt: '2026-11-24T08:00:00.000Z', exhausted: [] };
    const next = await call('POST', '/agents/discover', { campaign_id: campaign.id, max_queries: 20 });
    assert.equal(next.status, 202);
    assert.deepEqual(next.body.data.input.queries, ['places: Klinik gigi @ Jakarta #3', 'places: Klinik gigi @ Jakarta #4', 'places: Klinik gigi @ Jakarta #5']);
    await state.runner.whenIdle();

    const quota = await call('POST', '/agents/discover', { campaign_id: campaign.id });
    assert.equal(quota.status, 503, 'only web search is left and Gemini is out of quota');
    assert.equal(quota.body.error.code, 'GEMINI_QUOTA_EXHAUSTED');

    state.aiAvailability = { available: true };
    const search = await call('POST', '/agents/discover', { campaign_id: campaign.id });
    assert.deepEqual(search.body.data.input.queries, ['Klinik gigi Jakarta', 'Klinik gigi di Jakarta']);
  });

  it('rejects a second run while one is active', async () => {
    const campaign = activeCampaign();
    await state.agentRuns.create({ agent_name: 'lead_finder', campaign_id: campaign.id, status: 'running' });
    const res = await call('POST', '/agents/discover', { campaign_id: campaign.id });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'RUN_IN_PROGRESS');
  });

  it('returns 404 for unknown runs', async () => {
    assert.equal((await call('GET', `/agents/runs/${randomUUID()}`)).status, 404);
  });

  it('lists leads with parsed filters', async () => {
    const res = await call('GET', '/leads?country=id&min_score=60&has_website=false&q=dental&sort=score&order=asc&limit=5');
    assert.equal(res.status, 200);
    assert.deepEqual(state.lastListArgs, {
      campaignId: undefined,
      countryCode: 'ID',
      industry: undefined,
      city: undefined,
      status: undefined,
      priority: undefined,
      minScore: 60,
      hasWebsite: false,
      search: 'dental',
      sort: 'score',
      order: 'asc',
      limit: 5,
      offset: 0,
    });
    assert.equal((await call('GET', '/leads?sort=random')).status, 400);
    assert.equal((await call('GET', '/leads?status=hot')).status, 400);
  });

  it('gets a lead with its sources', async () => {
    const leadRow = { id: randomUUID(), business_name: 'Ocean Dental', sources: [{ source_type: 'tavily' }] };
    state.leadRows = [leadRow];
    const res = await call('GET', `/leads/${leadRow.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.sources.length, 1);
    assert.equal((await call('GET', `/leads/${randomUUID()}`)).status, 404);
  });
});
