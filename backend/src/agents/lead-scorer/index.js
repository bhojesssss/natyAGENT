import { z } from 'zod';
import { AppError } from '../../utils/AppError.js';
import { assertAiAvailable, DEFAULT_AI_RETRY_DELAYS_MS, withAiRetry } from '../../utils/aiRetry.js';
import { silentLogger } from '../../utils/logger.js';
import { toUntrustedJson, UNTRUSTED_DATA_RULE } from '../../utils/promptSafety.js';
import { countryName } from '../../utils/validation.js';
import { industryGroup, RULES_MODEL } from '../business-researcher/rules.js';
import { priorityFor, SCORE_CRITERIA, scoreInfoAvailability, scoreRuleCriteria, scoreWebsiteOpportunity } from './rules.js';

export const DEFAULT_MIN_SCORE = 60;
const AI_CRITERIA = ['digital_potential', 'service_fit', 'buying_potential'];

const criterionSchema = z.object({
  points: z.number().int(),
  explanation: z.string(),
  evidence_refs: z.array(z.string()),
});

export const scoringSchema = z.object({
  digital_potential: criterionSchema,
  service_fit: criterionSchema,
  buying_potential: criterionSchema,
  confidence: z.enum(['low', 'medium', 'high']),
  notes: z.string(),
});

const SYSTEM_PROMPT = `You score how promising one prospective client is for NATY, a software development company (websites, web applications, custom software). The score estimates a sales opportunity; it is not a guarantee of purchase.

Score exactly these three criteria with whole numbers:

digital_potential (0-${SCORE_CRITERIA.digital_potential.max}): how much this business would benefit from digital solutions.
  0 = no evidence of any need; 5-10 = routine needs only; 11-18 = clear needs such as online booking, product catalogue, several locations or high customer volume; 19-25 = strong evidence of complex or multi-location operations that software would clearly improve.
service_fit (0-${SCORE_CRITERIA.service_fit.max}): how well NATY's services match the identified opportunities.
  0 = nothing fits; 5-10 = a generic fit; 11-15 = a clear match with one evidenced opportunity; 16-20 = several strong matches backed by high-priority opportunities.
buying_potential (0-${SCORE_CRITERIA.buying_potential.max}): evidence the business can and may pay for software.
  0 = no evidence; 3-7 = an established operating business (physical location, active presence); 8-12 = signs of investment such as several branches, advertising, promotions, membership programmes or growth; 13-15 = explicit signals such as opening new branches, hiring for digital roles or looking for vendors.

Rules:
- ${UNTRUSTED_DATA_RULE}
- Award points only for criteria supported by evidence ids: V# (verified facts), O# (evidence-backed opportunities) or F# (measured website audit findings). A# items are assumptions: you may mention them, but they are not evidence on their own.
- Give 0 when there is no supporting evidence. Do not reward the same evidence twice across criteria without reason.
- Website quality and public information availability are scored separately by fixed rules; do not score them here.
- explanation: one or two sentences citing the evidence ids. notes: any caveat about data quality.
- Write in English.`;

const clip = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const normalizeRef = (ref) => String(ref ?? '').trim().replace(/^\[|\]$/g, '').toUpperCase();

export function buildEvidence({ analysis, audit }) {
  const verified = (analysis.verified_facts ?? []).map((f, i) => ({ id: `V${i + 1}`, fact: f.fact, topic: f.topic, source_url: f.source_url }));
  const opportunities = (analysis.opportunities ?? []).map((o, i) => ({
    id: `O${i + 1}`,
    title: o.title,
    description: o.description,
    naty_service: o.naty_service,
    priority: o.priority,
  }));
  const assumptions = (analysis.assumptions ?? []).map((a, i) => ({ id: `A${i + 1}`, assumption: a.assumption, confidence: a.confidence }));
  const findings = (audit?.findings ?? []).map((f, i) => ({ id: `F${i + 1}`, severity: f.severity, title: f.title, evidence: f.evidence }));
  return {
    items: { verified, opportunities, assumptions, findings },
    evidenceIds: new Set([...verified, ...opportunities, ...findings].map((item) => item.id)),
    assumptionIds: new Set(assumptions.map((item) => item.id)),
  };
}

// Points without evidence become 0 and every value is clamped to its cap.
export function validateAiCriteria(data, { evidenceIds, assumptionIds }) {
  const stats = { unsupported_points_removed: 0, points_clamped: 0 };
  const criteria = {};
  for (const key of AI_CRITERIA) {
    const { max } = SCORE_CRITERIA[key];
    const item = data[key];
    const refs = [...new Set(item.evidence_refs.map(normalizeRef))];
    const evidence = refs.filter((ref) => evidenceIds.has(ref));
    let points = Math.round(item.points);
    if (points < 0 || points > max) {
      points = Math.min(max, Math.max(0, points));
      stats.points_clamped += 1;
    }
    if (points > 0 && !evidence.length) {
      points = 0;
      stats.unsupported_points_removed += 1;
    }
    criteria[key] = {
      points,
      basis: 'ai',
      explanation: clip(item.explanation, 400),
      evidence: refs.filter((ref) => evidenceIds.has(ref) || assumptionIds.has(ref)),
    };
  }
  return { criteria, stats };
}

function buildPrompt({ lead, analysis, evidence, ruleScores }) {
  const business = {
    business_name: lead.business_name,
    industry: lead.industry,
    city: lead.city,
    country: countryName(lead.country_code) ?? lead.country_code,
    business_type: analysis.business_type,
    summary: analysis.summary,
    website_status: analysis.digital_presence?.website_status ?? 'unknown',
    recommended_services: analysis.recommended_services,
    research_confidence: analysis.confidence,
    data_gaps: analysis.data_gaps ?? [],
  };
  return [
    'Already scored by fixed rules (context only):',
    JSON.stringify(ruleScores),
    '',
    '<evidence>',
    toUntrustedJson({ business, ...evidence.items }),
    '</evidence>',
  ].join('\n');
}

export function createLeadScorer({
  ai,
  campaigns,
  audits,
  analyses,
  scores,
  leads,
  logger = silentLogger,
  aiRetryDelaysMs = DEFAULT_AI_RETRY_DELAYS_MS,
  sleep,
}) {
  async function judgeWithAi({ lead, analysis, evidence, ruleCriteria, retryDelaysMs }) {
    let retries = 0;
    const response = await withAiRetry(
      () =>
        ai.generateStructured({
          system: SYSTEM_PROMPT,
          prompt: buildPrompt({
            lead,
            analysis,
            evidence,
            ruleScores: Object.fromEntries(Object.entries(ruleCriteria).map(([k, v]) => [k, { points: v.points, max: SCORE_CRITERIA[k].max }])),
          }),
          schema: scoringSchema,
          maxOutputTokens: 4096,
          thinkingLevel: 'low',
        }),
      {
        delaysMs: retryDelaysMs,
        sleep,
        onRetry: ({ error, delayMs }) => {
          retries += 1;
          logger.warn('AI scoring unavailable, waiting before retry', { leadId: lead.id, code: error.code, delayMs });
        },
      },
    );

    const { criteria, stats } = validateAiCriteria(response.data, evidence);
    return {
      criteria,
      stats,
      confidence: response.data.confidence,
      notes: clip(response.data.notes, 500),
      model: response.model,
      usage: response.usage,
      retries,
    };
  }

  // mode "rules" scores the three judged criteria with scoreRuleCriteria and
  // makes no AI request.
  async function score({ lead, runId = null, mode = 'ai', retryDelaysMs = aiRetryDelaysMs }) {
    const analysis = await analyses.latestByLead(lead.id);
    if (!analysis) {
      throw new AppError('Run business research before scoring this lead', { status: 409, code: 'ANALYSIS_REQUIRED' });
    }
    if (mode === 'ai') assertAiAvailable(ai);
    const [audit, campaign] = await Promise.all([
      audits.latestByLead(lead.id),
      lead.campaign_id ? campaigns.findById(lead.campaign_id) : null,
    ]);

    const ruleCriteria = {
      website_opportunity: scoreWebsiteOpportunity({ lead, audit, analysis }),
      info_availability: scoreInfoAvailability({ lead, audit, analysis }),
    };
    const evidence = buildEvidence({ analysis, audit });

    const judged =
      mode === 'rules'
        ? {
            criteria: scoreRuleCriteria({ group: industryGroup({ industry: lead.industry, businessType: analysis.business_type }), evidence }),
            stats: null,
            confidence: analysis.confidence === 'high' ? 'medium' : analysis.confidence ?? 'low',
            notes: 'Scored by fixed rules from the evidence; no AI judgement.',
            model: RULES_MODEL,
            usage: null,
            retries: 0,
          }
        : await judgeWithAi({ lead, analysis, evidence, ruleCriteria, retryDelaysMs });
    const stats = judged.stats;
    const criteria = Object.fromEntries(
      Object.keys(SCORE_CRITERIA).map((key) => {
        const item = ruleCriteria[key] ?? judged.criteria[key];
        return [key, { ...item, max: SCORE_CRITERIA[key].max }];
      }),
    );
    const total = Object.values(criteria).reduce((sum, item) => sum + item.points, 0);
    const priority = priorityFor(total);
    const minScore = campaign?.min_score ?? DEFAULT_MIN_SCORE;
    const qualified = total >= minScore;

    const saved = await scores.create({
      lead_id: lead.id,
      analysis_id: analysis.id,
      agent_run_id: runId,
      website_opportunity: criteria.website_opportunity.points,
      digital_potential: criteria.digital_potential.points,
      service_fit: criteria.service_fit.points,
      info_availability: criteria.info_availability.points,
      buying_potential: criteria.buying_potential.points,
      total_score: total,
      priority,
      reasoning: {
        method: mode === 'rules' ? 'rules' : 'ai',
        criteria,
        confidence: judged.confidence,
        notes: judged.notes,
        research_confidence: analysis.confidence,
        research_model: analysis.model ?? null,
        min_score: minScore,
        qualified,
        evidence_checks: stats,
        disclaimer: 'Estimated sales opportunity, not a guarantee of purchasing intent.',
      },
      model: judged.model,
    });

    await leads.updateScore(lead.id, { latest_score: total, priority });
    await leads.updateStatus(lead.id, qualified ? 'qualified' : 'analyzed', {
      from: qualified ? ['new', 'researching', 'analyzed'] : ['new', 'researching', 'qualified'],
    });

    return {
      score: saved,
      model: judged.model,
      usage: judged.usage,
      output: {
        score_id: saved.id,
        method: mode === 'rules' ? 'rules' : 'ai',
        total_score: total,
        priority,
        qualified,
        min_score: minScore,
        criteria: Object.fromEntries(Object.entries(criteria).map(([k, v]) => [k, `${v.points}/${v.max}`])),
        confidence: judged.confidence,
        evidence_checks: stats,
        ai_retries: judged.retries,
      },
    };
  }

  return { score };
}
