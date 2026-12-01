import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { createBusinessResearcher } from '../src/agents/business-researcher/index.js';
import { domainMatchesName, industryGroup, researchByRules, RULES_MODEL } from '../src/agents/business-researcher/rules.js';
import { buildResearchSources } from '../src/agents/business-researcher/sources.js';
import { buildEvidence, createLeadScorer } from '../src/agents/lead-scorer/index.js';
import { scoreRuleCriteria } from '../src/agents/lead-scorer/rules.js';
import { createApp } from '../src/createApp.js';
import { loadConfig } from '../src/config/env.js';
import { AppError } from '../src/utils/AppError.js';
import { silentLogger } from '../src/utils/logger.js';
import { createAgentRunner } from '../src/workflows/agentRunner.js';
import { createLeadAnalysisWorkflow } from '../src/workflows/leadAnalysis.js';

const osmLead = {
  id: randomUUID(),
  campaign_id: randomUUID(),
  business_name: 'Kopi Guyu',
  industry: 'Cafe',
  city: 'Bandung',
  country_code: 'ID',
  website_url: null,
  website_domain: null,
  sources: [
    {
      source_type: 'geoapify',
      source_url: 'https://www.openstreetmap.org/node/1',
      raw_data: {
        provider: 'geoapify',
        title: 'Kopi Guyu',
        snippet: 'OpenStreetMap listing (via Geoapify) for "Kopi Guyu". Address: Jalan Maleer 289, Bandung. Phone listed: 022-555.',
        categories: ['catering', 'catering.cafe'],
        address: 'Jalan Maleer 289, Bandung',
        contact: { website: null, phone: '022-555', email: null, opening_hours: 'Mo-Su 08:00-22:00', socials: {} },
      },
    },
  ],
};

const searchResult = (title, url, snippet = '') => ({ title, url, domain: new URL(url).hostname.replace(/^www\./, ''), snippet, score: 0.5 });
const cafeSearch = [
  searchResult('Kopi Guyu (@kopiguyu) • Instagram', 'https://www.instagram.com/kopiguyu', 'Kopi Guyu Bandung'),
  searchResult('Kopi Guyu - GoFood', 'https://gofood.co.id/bandung/restaurant/kopi-guyu-123', 'Kopi Guyu menu'),
  searchResult('Kopi Guyu review', 'https://blog.example.com/kopi-guyu', 'Kopi Guyu is nice'),
];

function rulesResearch(lead, { audit = null, results = [], status = 'ok' } = {}) {
  const built = buildResearchSources({ lead, audit, searchResults: results });
  return { built, result: researchByRules({ lead, audit, sources: built.sources, findings: built.findings, search: { status, results } }) };
}

const dentalLead = {
  id: randomUUID(),
  business_name: 'Ocean Dental',
  industry: 'Klinik gigi',
  city: 'Jakarta',
  country_code: 'ID',
  website_url: 'https://oceandental.co.id',
  website_domain: 'oceandental.co.id',
  sources: [{ source_type: 'tavily', source_url: 'https://oceandental.co.id', raw_data: { title: 'Ocean Dental', snippet: 'Klinik gigi keluarga' } }],
};
const finding = (id, severity) => ({ id, category: 'x', severity, title: id, evidence: `${id} evidence` });
const dentalAudit = {
  url: 'https://oceandental.co.id',
  final_url: 'http://oceandental.co.id/',
  is_reachable: true,
  http_status: 200,
  uses_https: false,
  findings: [finding('no_https', 'high'), finding('missing_viewport', 'high'), finding('no_contact_path', 'high'), finding('outdated_copyright', 'medium')],
  raw_result: {
    signals: {
      title: 'Ocean Dental',
      metaDescription: 'Klinik gigi',
      textExcerpt: 'Selamat datang di Ocean Dental',
      platform: 'wordpress',
      forms: 0,
      links: { phone: 1, whatsapp: 0, email: 0 },
      socialProfiles: { instagram: 'https://instagram.com/oceandental' },
      hasEcommerceSignals: false,
    },
  },
};

describe('rules research', () => {
  it('builds cited facts, presence and opportunities for a place without a website', () => {
    const { built, result } = rulesResearch(osmLead, { results: cafeSearch });
    const ids = Object.fromEntries(built.sources.map((s) => [s.url, s.id]));
    assert.deepEqual(result.verified_facts.map((f) => [f.fact, f.source_ref]), [
      ['Listed on OpenStreetMap as: cafe.', 'S1'],
      ['Address listed: Jalan Maleer 289, Bandung.', 'S1'],
      ['Phone number listed: 022-555.', 'S1'],
      ['Opening hours listed: Mo-Su 08:00-22:00.', 'S1'],
      ['Has an Instagram profile: https://www.instagram.com/kopiguyu.', ids['https://www.instagram.com/kopiguyu']],
      ['Listed on GoFood.', ids['https://gofood.co.id/bandung/restaurant/kopi-guyu-123']],
    ]);
    assert.equal(result.digital_presence.website_status, 'none');
    assert.equal(result.digital_presence.website_url, null);
    assert.deepEqual(result.digital_presence.social_profiles, [{ network: 'Instagram', url: 'https://www.instagram.com/kopiguyu' }]);
    assert.deepEqual(result.digital_presence.other_listings, [{ platform: 'GoFood', url: 'https://gofood.co.id/bandung/restaurant/kopi-guyu-123' }]);
    assert.deepEqual(result.opportunities.map((o) => [o.naty_service, o.priority]), [['business_website', 'high'], ['ecommerce_website', 'medium']]);
    assert.match(result.opportunities[0].description, /may still have one/);
    assert.deepEqual(result.recommended_services, ['business_website', 'ecommerce_website']);
    assert.equal(result.confidence, 'medium');
    assert.equal(result.business_type, 'Cafe');
    assert.match(result.summary, /^Kopi Guyu is a cafe in Bandung, Indonesia\. No own website was found/);
    assert.ok(result.operational_needs.every((need) => need.is_assumption));
    assert.equal(result.services_offered.length, 0, 'rules never guess the services offered');
  });

  it('does not conclude "no website" without a web search', () => {
    const { result } = rulesResearch(osmLead, { status: 'skipped' });
    assert.equal(result.digital_presence.website_status, 'unknown');
    assert.equal(result.opportunities.length, 0);
    assert.ok(result.data_gaps.some((gap) => /web search not run/.test(gap)));
    assert.equal(result.confidence, 'low', 'neither an audit nor a web search backs the facts');
  });

  it('turns audit findings into evidence-backed opportunities', () => {
    const { result } = rulesResearch(dentalLead, { audit: dentalAudit });
    assert.equal(result.digital_presence.website_status, 'basic');
    assert.equal(result.digital_presence.has_online_booking, false);
    assert.deepEqual(result.opportunities.map((o) => [o.naty_service, o.priority, o.evidence_refs]), [
      ['business_website', 'high', ['F1', 'F2', 'F3', 'F4']],
      ['custom_web_application', 'medium', ['W1']],
      ['landing_page', 'low', ['F3']],
    ]);
    assert.ok(result.verified_facts.some((f) => f.fact === 'The website oceandental.co.id loads over plain HTTP.' && f.source_ref === 'W1'));
    assert.ok(result.verified_facts.some((f) => f.fact === 'The website links to an Instagram profile.'));
    assert.ok(result.verified_facts.some((f) => f.fact === 'The business website oceandental.co.id was found through web search.' && f.source_ref === 'S1'));
  });

  it('proposes an own website only when its domain carries the business name', () => {
    const { result } = rulesResearch(osmLead, { results: [searchResult('Kopi Guyu Official', 'https://kopiguyu.id/menu', 'Kopi Guyu Bandung')] });
    assert.equal(result.digital_presence.website_url, 'https://kopiguyu.id');
    assert.equal(result.digital_presence.website_status, 'unknown');
    assert.equal(result.opportunities.length, 0);

    assert.equal(domainMatchesName('kopiguyu.id', 'Kopi Guyu'), true);
    assert.equal(domainMatchesName('oceandental.co.id', 'Ocean Dental'), true);
    assert.equal(domainMatchesName('guyu-kopi.com', 'Kopi Guyu'), true);
    assert.equal(domainMatchesName('blog.example.com', 'Kopi Guyu'), false);
    assert.equal(domainMatchesName('klinikgigi.id', 'Klinik Gigi'), true);
    assert.equal(domainMatchesName('klinik.id', 'Klinik Gigi'), false);
  });

  it('groups industries for opportunity rules', () => {
    assert.equal(industryGroup({ industry: 'Klinik kecantikan' }), 'beauty');
    assert.equal(industryGroup({ industry: 'Klinik gigi' }), 'health');
    assert.equal(industryGroup({ industry: 'Places', categories: ['catering.cafe'] }), 'food');
    assert.equal(industryGroup({ industry: 'Distributor' }), 'retail');
    assert.equal(industryGroup({ industry: 'Kontraktor' }), 'other');
  });
});

describe('rules scoring', () => {
  it('awards points only with evidence ids', () => {
    const { result } = rulesResearch(osmLead, { results: cafeSearch });
    const criteria = scoreRuleCriteria({ group: 'food', evidence: buildEvidence({ analysis: result, audit: null }) });
    assert.deepEqual(
      Object.fromEntries(Object.entries(criteria).map(([k, v]) => [k, [v.points, v.basis, v.evidence]])),
      {
        digital_potential: [21, 'rule', ['V1', 'O1', 'O2', 'V5']],
        service_fit: [16, 'rule', ['O1', 'O2']],
        buying_potential: [8, 'rule', ['V2', 'V5', 'V6']],
      },
    );
    assert.match(criteria.digital_potential.explanation, /customer-facing food business \(\+8\)/);
  });

  it('gives zero without evidence', () => {
    const empty = scoreRuleCriteria({ group: 'other', evidence: buildEvidence({ analysis: {}, audit: null }) });
    assert.deepEqual(Object.values(empty).map((c) => c.points), [0, 0, 0]);
  });
});

function memory() {
  const rows = [];
  return {
    rows,
    async create(row) {
      const saved = { id: randomUUID(), created_at: new Date().toISOString(), ...row };
      rows.push(saved);
      return saved;
    },
    async latestByLead(leadId) {
      return [...rows].reverse().find((row) => row.lead_id === leadId) ?? null;
    },
  };
}

const failingAi = { isConfigured: () => true, availability: () => ({ available: true }), generateStructured: async () => assert.fail('no AI call in rules mode') };

describe('rules mode agents', () => {
  it('researches without AI and reuses an earlier web search', async () => {
    const analyses = memory();
    let searches = 0;
    const tavily = { isConfigured: () => true, search: async () => { searches += 1; return { results: cafeSearch, credits: 1 }; } };
    const researcher = createBusinessResearcher({ ai: failingAi, tavily, leads: {}, audits: { latestByLead: async () => null }, analyses });
    const first = await researcher.research({ lead: osmLead, mode: 'rules' });
    assert.equal(first.model, RULES_MODEL);
    assert.equal(first.output.method, 'rules');
    assert.equal(analyses.rows[0].model, RULES_MODEL);
    assert.equal(analyses.rows[0].digital_presence.website_status, 'none');
    assert.equal(searches, 1);

    await researcher.research({ lead: osmLead, mode: 'rules', search: first.search });
    assert.equal(searches, 1, 'the second pass reuses the search');
    assert.equal(analyses.rows.length, 2);
  });

  it('scores without AI and records the method', async () => {
    const { result } = rulesResearch(osmLead, { results: cafeSearch });
    const analyses = memory();
    await analyses.create({ lead_id: osmLead.id, ...result, model: RULES_MODEL });
    const scores = memory();
    const statusLog = [];
    const scorer = createLeadScorer({
      ai: failingAi,
      campaigns: { findById: async () => ({ min_score: 60 }) },
      audits: { latestByLead: async () => null },
      analyses,
      scores,
      leads: { updateScore: async () => ({}), updateStatus: async (id, status) => statusLog.push(status) },
    });
    const outcome = await scorer.score({ lead: osmLead, mode: 'rules' });
    assert.equal(outcome.model, RULES_MODEL);
    assert.equal(outcome.output.method, 'rules');
    const saved = scores.rows[0];
    assert.equal(saved.reasoning.method, 'rules');
    assert.equal(saved.website_opportunity, 20);
    assert.equal(saved.digital_potential, 21);
    assert.equal(saved.service_fit, 16);
    assert.equal(saved.buying_potential, 8);
    assert.equal(saved.total_score, saved.website_opportunity + saved.digital_potential + saved.service_fit + saved.info_availability + saved.buying_potential);
    assert.equal(saved.priority, saved.total_score >= 80 ? 'high' : saved.total_score >= 60 ? 'medium' : 'low');
    assert.deepEqual(statusLog, [saved.total_score >= 60 ? 'qualified' : 'analyzed']);
  });
});

function memoryAgentRuns() {
  const rows = new Map();
  return {
    rows,
    async create(run) {
      const row = { id: randomUUID(), ...run };
      rows.set(row.id, row);
      return { ...row };
    },
    async update(id, patch) {
      Object.assign(rows.get(id), patch);
      return { ...rows.get(id) };
    },
  };
}

function workflowHarness({ aiMode, aiAvailable = true, ruleScore = 64, aiScore = 72, failAi = null, assistMinScore = 50 }) {
  const calls = [];
  const statusLog = [];
  const step = (name) => async ({ lead, mode, search }) => {
    calls.push({ step: name, mode: mode ?? null, reusedSearch: Boolean(search) });
    if (mode === 'ai' && failAi === name) throw new AppError('overloaded', { code: 'GEMINI_OVERLOADED', status: 503 });
    if (name === 'research') return { analysis: { digital_presence: {} }, search: { status: 'ok', results: [] }, output: { method: mode }, model: mode === 'ai' ? 'gemini-test' : RULES_MODEL };
    if (name === 'scoring') return { output: { method: mode, total_score: mode === 'ai' ? aiScore : ruleScore }, model: mode === 'ai' ? 'gemini-test' : RULES_MODEL };
    return { output: { status: 'audited' } };
  };
  const workflow = createLeadAnalysisWorkflow({
    agents: { websiteAnalyzer: { analyze: step('website') }, businessResearcher: { research: step('research') }, leadScorer: { score: step('scoring') } },
    repositories: {
      agentRuns: memoryAgentRuns(),
      leads: {
        updateStatus: async (id, status) => statusLog.push(status),
        findByWebsiteDomain: async () => [],
        setWebsiteIfMissing: async () => null,
      },
    },
    ai: { isConfigured: () => true, availability: () => ({ available: aiAvailable }) },
    aiMode,
    assistMinScore,
  });
  const run = () => workflow.run({ lead: { ...osmLead }, parentRun: { id: randomUUID() }, steps: ['website_analysis', 'business_research', 'lead_scoring'] });
  return { calls, statusLog, run };
}

const trace = (calls) => calls.map((c) => `${c.step}${c.mode ? `:${c.mode}` : ''}`);

describe('hybrid analysis workflow', () => {
  it('off: rules only', async () => {
    const h = workflowHarness({ aiMode: 'off' });
    const { output } = await h.run();
    assert.deepEqual(trace(h.calls), ['website', 'research:rules', 'scoring:rules']);
    assert.equal(output.ai_mode, 'off');
    assert.equal(output.ai_assist, undefined);
  });

  it('assist: adds an AI pass for promising leads, reusing the web search', async () => {
    const h = workflowHarness({ aiMode: 'assist' });
    const { output, model } = await h.run();
    assert.deepEqual(trace(h.calls), ['website', 'research:rules', 'scoring:rules', 'research:ai', 'scoring:ai']);
    assert.equal(h.calls[3].reusedSearch, true);
    assert.deepEqual(output.ai_assist, { status: 'succeeded', rule_score: 64, ai_score: 72 });
    assert.equal(model, `${RULES_MODEL},gemini-test`);
    assert.deepEqual(h.statusLog, ['researching', 'analyzed']);
  });

  it('assist: skips the AI below the threshold or when it is unavailable', async () => {
    const low = workflowHarness({ aiMode: 'assist', ruleScore: 30 });
    assert.deepEqual((await low.run()).output.ai_assist, { status: 'skipped', reason: 'below_threshold', rule_score: 30, threshold: 50 });
    assert.deepEqual(trace(low.calls), ['website', 'research:rules', 'scoring:rules']);

    const down = workflowHarness({ aiMode: 'assist', aiAvailable: false });
    assert.equal((await down.run()).output.ai_assist.reason, 'ai_unavailable');
    assert.deepEqual(trace(down.calls), ['website', 'research:rules', 'scoring:rules']);
  });

  it('assist: keeps the rule result when the AI fails', async () => {
    const research = workflowHarness({ aiMode: 'assist', failAi: 'research' });
    const outcome = await research.run();
    assert.deepEqual(outcome.output.ai_assist, { status: 'failed', step: 'business_research', code: 'GEMINI_OVERLOADED', rule_score: 64 });
    assert.deepEqual(research.statusLog, ['researching', 'analyzed']);

    const scoring = workflowHarness({ aiMode: 'assist', failAi: 'scoring' });
    const scored = await scoring.run();
    assert.deepEqual(trace(scoring.calls), ['website', 'research:rules', 'scoring:rules', 'research:ai', 'scoring:ai', 'scoring:rules']);
    assert.equal(scored.output.ai_assist.step, 'lead_scoring');
  });

  it('full: uses the AI and falls back to rules for the rest of the pipeline', async () => {
    const ok = workflowHarness({ aiMode: 'full' });
    await ok.run();
    assert.deepEqual(trace(ok.calls), ['website', 'research:ai', 'scoring:ai']);

    const failing = workflowHarness({ aiMode: 'full', failAi: 'research' });
    const { output } = await failing.run();
    assert.deepEqual(trace(failing.calls), ['website', 'research:ai', 'research:rules', 'scoring:rules']);
    assert.deepEqual(output.ai_fallback, { step: 'business_research', code: 'GEMINI_OVERLOADED' });
    assert.deepEqual(output.steps.map((s) => [s.mode ?? '-', s.status]), [['-', 'succeeded'], ['ai', 'failed'], ['rules', 'succeeded'], ['rules', 'succeeded']]);

    const down = workflowHarness({ aiMode: 'full', aiAvailable: false });
    await down.run();
    assert.deepEqual(trace(down.calls), ['website', 'research:rules', 'scoring:rules']);
  });
});

describe('AI_MODE in the API', () => {
  const API_KEY = 'test-internal-api-key-0123456789abcdef';

  async function startApp({ env, services }) {
    const runner = createAgentRunner({ agentRuns: { ...memoryAgentRuns(), findById: async () => null, findActive: async () => null, executedQueries: async () => [] } });
    const campaign = { id: randomUUID(), status: 'active', target_country_code: 'ID', target_cities: ['Bandung'], target_industries: ['Cafe', 'Kontraktor'], preferred_language: 'id', lead_limit: 10 };
    const lead = { id: randomUUID(), campaign_id: campaign.id, business_name: 'Kopi Guyu', sources: [] };
    const repositories = {
      campaigns: { findById: async (id) => (id === campaign.id ? campaign : null) },
      leads: { countByCampaign: async () => 0, findById: async (id) => (id === lead.id ? lead : null), updateStatus: async () => ({}) },
      agentRuns: runner && { findActive: async () => null, executedQueries: async () => [], create: async (r) => ({ id: randomUUID(), ...r }), update: async (id, p) => ({ id, ...p }) },
    };
    const agents = {
      leadFinder: { run: async ({ queries }) => ({ output: { queries_executed: queries.map((q) => q.text) } }) },
      websiteAnalyzer: { analyze: async () => ({ output: {} }) },
      businessResearcher: { research: async ({ mode }) => ({ analysis: { digital_presence: {} }, output: { method: mode } }) },
      leadScorer: { score: async ({ mode }) => ({ output: { method: mode, total_score: 40 } }) },
    };
    const agentRunner = createAgentRunner({ agentRuns: repositories.agentRuns });
    const config = loadConfig({ NODE_ENV: 'test', INTERNAL_API_KEY: API_KEY, RATE_LIMIT_MAX: '1000', ...env });
    const server = createApp({ config, services, repositories, agents, agentRunner, logger: silentLogger }).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const call = async (path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
        body: JSON.stringify(body ?? {}),
      });
      return { status: res.status, body: await res.json() };
    };
    return { server, call, campaign, lead, agentRunner };
  }

  it('analyses leads without Gemini and discovers only through Geoapify when AI is off', async () => {
    const services = {
      ai: { isConfigured: () => false },
      tavily: { isConfigured: () => true },
      places: { isConfigured: () => true },
    };
    const app = await startApp({ env: { AI_MODE: 'off' }, services });
    try {
      const analyze = await app.call(`/leads/${app.lead.id}/analyze`);
      assert.equal(analyze.status, 202, 'analysis no longer requires Gemini');
      assert.equal(analyze.body.data.input.ai_mode, 'off');

      const discover = await app.call('/agents/discover', { campaign_id: app.campaign.id, max_queries: 20 });
      assert.equal(discover.status, 202);
      assert.deepEqual(discover.body.data.input.sources, { places: true, web_search: false });
      assert.ok(discover.body.data.input.queries.every((q) => q.startsWith('places:')));
      await app.agentRunner.whenIdle();
    } finally {
      app.server.close();
    }
  });

  it('explains that AI_MODE=off needs Geoapify for discovery', async () => {
    const services = { ai: { isConfigured: () => true }, tavily: { isConfigured: () => true }, places: { isConfigured: () => false } };
    const app = await startApp({ env: { AI_MODE: 'off' }, services });
    try {
      const discover = await app.call('/agents/discover', { campaign_id: app.campaign.id });
      assert.equal(discover.status, 503);
      assert.match(discover.body.error.message, /AI_MODE=off/);
    } finally {
      app.server.close();
    }
  });
});

describe('rules research details', () => {
  it('ignores amenity tags when describing the business', () => {
    const lead = structuredClone(osmLead);
    lead.sources[0].raw_data.categories = ['catering', 'catering.cafe', 'internet_access', 'internet_access.free', 'wheelchair.yes'];
    const { result } = rulesResearch(lead, { results: [] });
    assert.equal(result.verified_facts[0].fact, 'Listed on OpenStreetMap as: cafe.');
  });

  it('counts a social profile and a platform listing as separate buying signals', () => {
    const { result } = rulesResearch(osmLead, { results: [cafeSearch[1], cafeSearch[0]] });
    const criteria = scoreRuleCriteria({ group: 'food', evidence: buildEvidence({ analysis: result, audit: null }) });
    const evidence = criteria.buying_potential.evidence;
    assert.equal(new Set(evidence).size, evidence.length);
    assert.equal(criteria.buying_potential.points, 8);
  });
});

describe('assist pass retries', () => {
  it('tries the optional AI pass once instead of waiting for retries', async () => {
    const seen = [];
    const record = (name) => async (args) => {
      seen.push({ name, mode: args.mode, retryDelaysMs: args.retryDelaysMs });
      if (name === 'research') return { analysis: { digital_presence: {} }, search: { status: 'ok', results: [] }, output: {} };
      return { output: { total_score: 70 } };
    };
    const workflow = createLeadAnalysisWorkflow({
      agents: { websiteAnalyzer: { analyze: async () => ({ output: {} }) }, businessResearcher: { research: record('research') }, leadScorer: { score: record('scoring') } },
      repositories: { agentRuns: memoryAgentRuns(), leads: { updateStatus: async () => ({}), findByWebsiteDomain: async () => [], setWebsiteIfMissing: async () => null } },
      ai: { isConfigured: () => true, availability: () => ({ available: true }) },
      aiMode: 'assist',
    });
    await workflow.run({ lead: { ...osmLead }, parentRun: { id: randomUUID() }, steps: ['business_research', 'lead_scoring'] });
    assert.deepEqual(seen, [
      { name: 'research', mode: 'rules', retryDelaysMs: undefined },
      { name: 'scoring', mode: 'rules', retryDelaysMs: undefined },
      { name: 'research', mode: 'ai', retryDelaysMs: [] },
      { name: 'scoring', mode: 'ai', retryDelaysMs: [] },
    ]);
  });
});
