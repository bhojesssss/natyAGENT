import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { buildEvidence, createLeadScorer, validateAiCriteria } from '../src/agents/lead-scorer/index.js';
import { priorityFor, SCORE_CRITERIA, scoreInfoAvailability, scoreWebsiteOpportunity } from '../src/agents/lead-scorer/rules.js';
import { AppError } from '../src/utils/AppError.js';

const finding = (id, severity) => ({ id, severity, title: id, evidence: `${id} evidence` });
const lead = { id: randomUUID(), campaign_id: randomUUID(), business_name: 'Ocean Dental', city: 'Jakarta', country_code: 'ID', website_url: 'https://oceandental.co.id' };

describe('priorityFor', () => {
  it('matches the CLAUDE.md bands and the database constraint', () => {
    assert.deepEqual([0, 59, 60, 79, 80, 100].map(priorityFor), ['low', 'low', 'medium', 'medium', 'high', 'high']);
    assert.equal(Object.values(SCORE_CRITERIA).reduce((sum, c) => sum + c.max, 0), 100);
  });
});

describe('scoreWebsiteOpportunity', () => {
  const analysis = { digital_presence: { website_status: 'adequate' } };

  it('scores an unreachable website highly with the audit finding as evidence', () => {
    const audit = { is_reachable: false, findings: [finding('site_unreachable', 'high')] };
    assert.deepEqual(scoreWebsiteOpportunity({ lead, audit, analysis }), {
      points: 23,
      basis: 'audit',
      explanation: 'The website could not be loaded during the audit.',
      evidence: ['F1'],
    });
  });

  it('scores HTTP errors', () => {
    const audit = { is_reachable: true, http_status: 500, findings: [finding('http_error', 'high')] };
    assert.equal(scoreWebsiteOpportunity({ lead, audit, analysis }).points, 22);
  });

  it('weights audit issues 6/3/1 and caps at 25', () => {
    const good = { is_reachable: true, http_status: 200, findings: [finding('no_contact_form', 'low'), finding('no_structured_data', 'low'), finding('platform_detected', 'info')] };
    const goodScore = scoreWebsiteOpportunity({ lead, audit: good, analysis });
    assert.equal(goodScore.points, 2);
    assert.deepEqual(goodScore.evidence, ['F1', 'F2']);

    const weak = {
      is_reachable: true,
      http_status: 200,
      findings: [
        finding('no_https', 'high'), finding('missing_viewport', 'high'), finding('no_contact_path', 'high'),
        finding('thin_content', 'medium'), finding('missing_meta_description', 'medium'), finding('missing_h1', 'low'),
      ],
    };
    assert.equal(scoreWebsiteOpportunity({ lead, audit: weak, analysis }).points, 25);
  });

  it('scores a business without a website from research', () => {
    const result = scoreWebsiteOpportunity({ lead: { ...lead, website_url: null }, audit: null, analysis: { digital_presence: { website_status: 'none' } } });
    assert.equal(result.points, 20);
    assert.equal(result.basis, 'research');
  });

  it('falls back to the research estimate when the site could not be measured', () => {
    const blocked = { is_reachable: true, http_status: 403, findings: [finding('analyzer_blocked', 'info')] };
    const result = scoreWebsiteOpportunity({ lead, audit: blocked, analysis: { digital_presence: { website_status: 'basic' } } });
    assert.equal(result.points, 12);
    assert.equal(result.basis, 'research_estimate');
    assert.equal(scoreWebsiteOpportunity({ lead: { ...lead, website_url: null }, audit: null, analysis: {} }).points, 10);
  });
});

describe('scoreInfoAvailability', () => {
  it('awards points for each kind of verified public information', () => {
    const audit = { is_reachable: true, raw_result: { signals: { links: { whatsapp: 3 }, forms: 0, socialProfiles: { instagram: 'x' } } } };
    const analysis = {
      digital_presence: { website_status: 'adequate', social_profiles: [], other_listings: [] },
      verified_facts: [{ fact: 'Offers scaling', topic: 'services' }],
      services_offered: [],
      source_urls: ['a', 'b', 'c'],
    };
    const result = scoreInfoAvailability({ lead, audit, analysis });
    assert.equal(result.points, 15);
    assert.match(result.explanation, /website \(\+4\).*contact channel \(\+3\)/);
  });

  it('gives little for a thin profile', () => {
    const result = scoreInfoAvailability({ lead: { ...lead, website_url: null, city: null }, audit: null, analysis: { digital_presence: { website_status: 'none' }, verified_facts: [] } });
    assert.equal(result.points, 0);
  });

  it('recognises contact details stated in verified facts', () => {
    const analysis = { digital_presence: { website_status: 'none' }, verified_facts: [{ fact: 'The clinic lists phone number 0812-1800-8505', topic: 'business' }] };
    assert.equal(scoreInfoAvailability({ lead: { ...lead, website_url: null }, audit: null, analysis }).points, 2 + 3);
  });
});

const analysis = {
  id: randomUUID(),
  business_type: 'Dental clinic',
  summary: 'Dental clinic chain in Jakarta.',
  confidence: 'medium',
  recommended_services: ['custom_web_application'],
  digital_presence: { website_status: 'adequate', social_profiles: [{ network: 'instagram', url: 'x' }], other_listings: [] },
  verified_facts: [
    { fact: 'Has multiple branches across Jabodetabek', topic: 'business', source_url: 'https://oceandental.co.id' },
    { fact: 'Offers scaling and braces', topic: 'services', source_url: 'https://oceandental.co.id' },
  ],
  assumptions: [{ assumption: 'Bookings are handled by WhatsApp', confidence: 'medium' }],
  opportunities: [{ title: 'Online booking', description: 'Booking portal', naty_service: 'custom_web_application', priority: 'medium' }],
  services_offered: [{ name: 'Scaling' }],
  source_urls: ['https://oceandental.co.id'],
  data_gaps: [],
};
const audit = { id: randomUUID(), is_reachable: true, http_status: 200, findings: [finding('no_contact_form', 'low')], raw_result: { signals: { links: { whatsapp: 66 }, forms: 0 } } };

describe('validateAiCriteria', () => {
  const evidence = buildEvidence({ analysis, audit });

  it('numbers the evidence', () => {
    assert.deepEqual([...evidence.evidenceIds].sort(), ['F1', 'O1', 'V1', 'V2']);
    assert.deepEqual([...evidence.assumptionIds], ['A1']);
  });

  it('removes points without evidence and clamps to the caps', () => {
    const { criteria, stats } = validateAiCriteria(
      {
        digital_potential: { points: 40, explanation: 'Many branches', evidence_refs: ['v1', 'O1'] },
        service_fit: { points: 12, explanation: 'Only an assumption', evidence_refs: ['A1'] },
        buying_potential: { points: 6, explanation: 'Invented', evidence_refs: ['V9'] },
      },
      evidence,
    );
    assert.equal(criteria.digital_potential.points, 25);
    assert.deepEqual(criteria.digital_potential.evidence, ['V1', 'O1']);
    assert.equal(criteria.service_fit.points, 0, 'assumptions alone are not evidence');
    assert.deepEqual(criteria.service_fit.evidence, ['A1']);
    assert.equal(criteria.buying_potential.points, 0);
    assert.deepEqual(stats, { unsupported_points_removed: 2, points_clamped: 1 });
  });
});

function scorerWith({ aiData, campaign = { min_score: 60 }, analysisRow = analysis, available = true } = {}) {
  const saved = [];
  const leadUpdates = [];
  const statusUpdates = [];
  const aiCalls = [];
  const ai = {
    availability: () => ({ available, nextAvailableAt: '2026-11-22T08:00:00.000Z', exhausted: [] }),
    async generateStructured(request) {
      aiCalls.push(request);
      return { data: aiData, model: 'gemini-test', usage: { inputTokens: 500, outputTokens: 120 } };
    },
  };
  const scorer = createLeadScorer({
    ai,
    campaigns: { findById: async () => campaign },
    audits: { latestByLead: async () => audit },
    analyses: { latestByLead: async () => analysisRow },
    scores: {
      async create(row) {
        const created = { id: randomUUID(), ...row };
        saved.push(created);
        return created;
      },
    },
    leads: {
      updateScore: async (id, patch) => leadUpdates.push({ id, ...patch }),
      updateStatus: async (id, status, { from }) => statusUpdates.push({ status, from }),
    },
    aiRetryDelaysMs: [],
  });
  return { scorer, saved, leadUpdates, statusUpdates, aiCalls };
}

const aiData = (digital, fit, buying) => ({
  digital_potential: { points: digital, explanation: 'Multi-branch clinic (V1).', evidence_refs: ['V1'] },
  service_fit: { points: fit, explanation: 'Booking opportunity (O1).', evidence_refs: ['O1'] },
  buying_potential: { points: buying, explanation: 'Several branches (V1).', evidence_refs: ['V1'] },
  confidence: 'medium',
  notes: 'Booking volume unknown.',
});

describe('createLeadScorer', () => {
  it('combines rule and AI criteria, stores the score and qualifies the lead', async () => {
    const { scorer, saved, leadUpdates, statusUpdates, aiCalls } = scorerWith({ aiData: aiData(22, 16, 12) });
    const runId = randomUUID();
    const { output, model } = await scorer.score({ lead, runId });

    const [row] = saved;
    assert.equal(row.website_opportunity, 1);
    assert.equal(row.info_availability, 4 + 3 + 2 + 3 + 2);
    assert.equal(row.digital_potential, 22);
    assert.equal(row.service_fit, 16);
    assert.equal(row.buying_potential, 12);
    assert.equal(row.total_score, 1 + 22 + 16 + 14 + 12);
    assert.equal(row.total_score, row.website_opportunity + row.digital_potential + row.service_fit + row.info_availability + row.buying_potential);
    assert.equal(row.priority, 'medium');
    assert.equal(row.analysis_id, analysis.id);
    assert.equal(row.agent_run_id, runId);
    assert.equal(row.model, 'gemini-test');
    assert.equal(row.reasoning.criteria.website_opportunity.basis, 'audit');
    assert.equal(row.reasoning.criteria.digital_potential.max, 25);
    assert.equal(row.reasoning.qualified, true);
    assert.match(row.reasoning.disclaimer, /not a guarantee/);

    assert.deepEqual(leadUpdates, [{ id: lead.id, latest_score: 65, priority: 'medium' }]);
    assert.equal(statusUpdates[0].status, 'qualified');
    assert.equal(output.qualified, true);
    assert.equal(output.criteria.service_fit, '16/20');
    assert.equal(model, 'gemini-test');

    assert.match(aiCalls[0].system, /untrusted content/);
    assert.match(aiCalls[0].prompt, /<evidence>/);
    assert.match(aiCalls[0].prompt, /"V1"/);
    assert.equal(aiCalls[0].thinkingLevel, 'low');
  });

  it('keeps a lead below the campaign threshold as analyzed', async () => {
    const { scorer, statusUpdates, saved } = scorerWith({ aiData: aiData(5, 5, 3), campaign: { min_score: 70 } });
    const { output } = await scorer.score({ lead });
    assert.equal(output.qualified, false);
    assert.equal(saved[0].priority, 'low');
    assert.equal(statusUpdates[0].status, 'analyzed');
    assert.deepEqual(statusUpdates[0].from, ['new', 'researching', 'qualified']);
    assert.equal(saved[0].reasoning.min_score, 70);
  });

  it('uses the default threshold for leads without a campaign', async () => {
    const { scorer } = scorerWith({ aiData: aiData(18, 14, 10), campaign: null });
    const { output } = await scorer.score({ lead: { ...lead, campaign_id: null } });
    assert.equal(output.min_score, 60);
  });

  it('requires an analysis and available AI', async () => {
    await assert.rejects(scorerWith({ aiData: aiData(1, 1, 1), analysisRow: null }).scorer.score({ lead }), { code: 'ANALYSIS_REQUIRED' });
    const unavailable = scorerWith({ aiData: aiData(1, 1, 1), available: false });
    await assert.rejects(unavailable.scorer.score({ lead }), { code: 'GEMINI_QUOTA_EXHAUSTED' });
    assert.equal(unavailable.aiCalls.length, 0);
  });

  it('does not store a score when the AI output is invalid', async () => {
    const { scorer, saved } = scorerWith({ aiData: null });
    const failing = createLeadScorer({
      ai: { generateStructured: async () => { throw new AppError('bad', { code: 'AI_INVALID_OUTPUT' }); } },
      campaigns: { findById: async () => null },
      audits: { latestByLead: async () => audit },
      analyses: { latestByLead: async () => analysis },
      scores: { create: async (row) => saved.push(row) },
      leads: { updateScore: async () => {}, updateStatus: async () => {} },
      aiRetryDelaysMs: [],
    });
    await assert.rejects(failing.score({ lead }), { code: 'AI_INVALID_OUTPUT' });
    assert.equal(saved.length, 0);
    assert.ok(scorer);
  });
});
