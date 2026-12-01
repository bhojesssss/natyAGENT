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
  };
}

describe('Lead analysis pipeline API', () => {
  let server;
  let baseUrl;
  let runner;
  let statusLog;
  let failAt;
  let discoveredWebsite;
  let websiteOwners;
  let websiteUpdates;
  const lead = { id: randomUUID(), campaign_id: randomUUID(), business_name: 'Ocean Dental', website_url: 'https://oceandental.co.id', status: 'new', sources: [] };
  const noWebsiteLead = { ...lead, id: randomUUID(), business_name: 'Jakarta Dental Care', website_url: null };
  const calls = [];
  const audit = { id: randomUUID(), lead_id: lead.id, findings: [{ id: 'no_whatsapp_link' }] };
  const analysis = { id: randomUUID(), lead_id: lead.id, recommended_services: ['business_website'] };
  const score = { id: randomUUID(), lead_id: lead.id, total_score: 64, priority: 'medium' };

  before(async () => {
    const agentRuns = memoryAgentRuns();
    runner = createAgentRunner({ agentRuns });
    const leadsById = new Map([[lead.id, lead], [noWebsiteLead.id, noWebsiteLead]]);
    const repositories = {
      leads: {
        findById: async (id) => (leadsById.has(id) ? { ...leadsById.get(id) } : null),
        updateStatus: async (id, status, { from }) => {
          statusLog.push({ status, from });
          return { id, status };
        },
        findByWebsiteDomain: async () => websiteOwners,
        setWebsiteIfMissing: async (id, website) => {
          websiteUpdates.push({ id, ...website });
          return { ...leadsById.get(id), ...website };
        },
      },
      websiteAudits: { latestByLead: async (id) => (id === lead.id ? audit : null) },
      leadAnalyses: { latestByLead: async (id) => (id === lead.id ? analysis : null) },
      leadScores: { latestByLead: async (id) => (id === lead.id ? score : null) },
      agentRuns,
    };
    const step = (name, result) => async ({ lead: target, runId }) => {
      calls.push({ step: name, leadId: target.id, websiteUrl: target.website_url, runId });
      if (failAt === name) throw new AppError(`${name} failed`, { code: 'GEMINI_OVERLOADED', status: 503 });
      return result();
    };
    const agents = {
      websiteAnalyzer: { analyze: step('website', () => ({ output: { status: 'audited', audit_id: audit.id } })) },
      businessResearcher: {
        research: step('research', () => ({
          analysis: { ...analysis, digital_presence: { website_url: discoveredWebsite } },
          output: { analysis_id: analysis.id },
          model: 'gemini-test',
          usage: { inputTokens: 900, outputTokens: 300 },
        })),
      },
      leadScorer: {
        score: step('scoring', () => ({
          output: { total_score: 64, priority: 'medium' },
          model: 'gemini-test',
          usage: { inputTokens: 400, outputTokens: 100 },
        })),
      },
    };
    const services = { ai: { isConfigured: () => true } };
    const config = loadConfig({ NODE_ENV: 'test', INTERNAL_API_KEY: API_KEY, RATE_LIMIT_MAX: '1000', AI_MODE: 'off' });
    const app = createApp({ config, services, repositories, agents, agentRunner: runner, logger: silentLogger });
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  });

  beforeEach(() => {
    calls.length = 0;
    statusLog = [];
    failAt = null;
    discoveredWebsite = null;
    websiteOwners = [];
    websiteUpdates = [];
  });

  after(() => server.close());

  const call = async (method, path, body) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'x-api-key': API_KEY, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const runPipeline = async (leadId, body) => {
    const res = await call('POST', `/leads/${leadId}/analyze`, body);
    await runner.whenIdle();
    return { res, pipeline: (await call('GET', `/agents/runs/${res.body.data.id}`)).body.data };
  };

  it('runs website analysis, research and scoring, recording every step', async () => {
    const { res, pipeline } = await runPipeline(lead.id);
    assert.equal(res.status, 202);
    assert.equal(res.body.data.agent_name, 'system');
    assert.deepEqual(res.body.data.input.steps, ['website_analysis', 'business_research', 'lead_scoring']);
    assert.deepEqual(calls.map((c) => c.step), ['website', 'research', 'scoring']);

    assert.equal(pipeline.status, 'succeeded');
    assert.equal(pipeline.input_tokens, 1300);
    assert.deepEqual(pipeline.output.steps.map((s) => [s.agent, s.status]), [
      ['website_analyzer', 'succeeded'],
      ['business_researcher', 'succeeded'],
      ['lead_scoring', 'succeeded'],
    ]);
    assert.equal(pipeline.output.website_discovery, null);

    const stepRun = (await call('GET', `/agents/runs/${calls[2].runId}`)).body.data;
    assert.equal(stepRun.agent_name, 'lead_scoring');
    assert.equal(stepRun.input.parent_run_id, res.body.data.id);
    assert.deepEqual(statusLog.map((s) => s.status), ['researching', 'analyzed']);
  });

  it('adopts a website found by research and audits it before scoring', async () => {
    discoveredWebsite = 'https://jakartadentalcare.id';
    const { pipeline } = await runPipeline(noWebsiteLead.id);
    assert.equal(pipeline.status, 'succeeded');
    assert.deepEqual(websiteUpdates, [
      { id: noWebsiteLead.id, website_url: 'https://jakartadentalcare.id', website_domain: 'jakartadentalcare.id' },
    ]);
    assert.deepEqual(calls.map((c) => [c.step, c.websiteUrl]), [
      ['website', null],
      ['research', null],
      ['website', 'https://jakartadentalcare.id'],
      ['research', 'https://jakartadentalcare.id'],
      ['scoring', 'https://jakartadentalcare.id'],
    ]);
    assert.deepEqual(pipeline.output.website_discovery, { url: 'https://jakartadentalcare.id', applied: true });
    const followUp = (await call('GET', `/agents/runs/${calls[2].runId}`)).body.data;
    assert.equal(followUp.input.reason, 'website_found_by_research');
  });

  it('does not adopt a website whose domain belongs to another lead', async () => {
    discoveredWebsite = 'https://jakartadentalcare.id';
    websiteOwners = [{ id: randomUUID(), business_name: 'Other lead' }];
    const { pipeline } = await runPipeline(noWebsiteLead.id);
    assert.deepEqual(websiteUpdates, []);
    assert.equal(pipeline.output.website_discovery.applied, false);
    assert.equal(pipeline.output.website_discovery.reason, 'domain_used_by_other_lead');
    assert.deepEqual(calls.map((c) => c.step), ['website', 'research', 'scoring']);
  });

  it('runs only the requested steps in pipeline order', async () => {
    const res = await call('POST', `/leads/${lead.id}/analyze`, { steps: ['lead_scoring', 'website_analysis'] });
    await runner.whenIdle();
    assert.deepEqual(res.body.data.input.steps, ['website_analysis', 'lead_scoring']);
    assert.deepEqual(calls.map((c) => c.step), ['website', 'scoring']);
    assert.deepEqual(statusLog, [], 'without research the pipeline leaves the status to the scorer');

    assert.equal((await call('POST', `/leads/${lead.id}/analyze`, { steps: [] })).status, 400);
    assert.equal((await call('POST', `/leads/${lead.id}/analyze`, { steps: ['magic'] })).status, 400);
  });

  it('restores the status to new when research fails', async () => {
    failAt = 'research';
    const { pipeline } = await runPipeline(lead.id);
    assert.equal(pipeline.status, 'failed');
    assert.equal(pipeline.error.code, 'ANALYSIS_FAILED');
    assert.equal(pipeline.error.details.cause.code, 'GEMINI_OVERLOADED');
    assert.deepEqual(pipeline.output.steps.map((s) => s.status), ['succeeded', 'failed']);
    assert.deepEqual(statusLog.map((s) => s.status), ['researching', 'new']);
  });

  it('keeps the lead analyzed when only scoring fails', async () => {
    failAt = 'scoring';
    const { pipeline } = await runPipeline(lead.id);
    assert.equal(pipeline.status, 'failed');
    assert.equal(pipeline.error.details.step, 'lead_scoring');
    assert.deepEqual(statusLog.map((s) => s.status), ['researching', 'analyzed']);
  });

  it('continues when the optional website step fails', async () => {
    failAt = 'website';
    const { pipeline } = await runPipeline(lead.id);
    assert.equal(pipeline.status, 'succeeded');
    assert.deepEqual(pipeline.output.steps.map((s) => s.status), ['failed', 'succeeded', 'succeeded']);
  });

  it('returns 404 for unknown leads', async () => {
    assert.equal((await call('POST', `/leads/${randomUUID()}/analyze`)).status, 404);
  });

  it('includes the latest audit, analysis and score in the lead detail', async () => {
    const res = await call('GET', `/leads/${lead.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.latest_website_audit.id, audit.id);
    assert.equal(res.body.data.latest_analysis.id, analysis.id);
    assert.equal(res.body.data.latest_score.id, score.id);
  });
});
