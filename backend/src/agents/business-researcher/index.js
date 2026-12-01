import { z } from 'zod';
import { NATY_SERVICE_IDS, NATY_SERVICES } from '../../config/natyServices.js';
import { assertAiAvailable, DEFAULT_AI_RETRY_DELAYS_MS, withAiRetry } from '../../utils/aiRetry.js';
import { silentLogger } from '../../utils/logger.js';
import { normalizeUrl } from '../../utils/normalize.js';
import { toUntrustedJson, UNTRUSTED_DATA_RULE } from '../../utils/promptSafety.js';
import { countryName } from '../../utils/validation.js';
import { normalizeDomain } from '../../utils/normalize.js';
import { hasNameEvidence } from '../lead-finder/classifier.js';
import { prefilterResult } from '../lead-finder/filters.js';
import { researchByRules, RULES_MODEL } from './rules.js';
import { buildResearchSources } from './sources.js';

const LEVEL = z.enum(['low', 'medium', 'high']);

export const researchSchema = z.object({
  business_type: z.string(),
  summary: z.string(),
  services_offered: z.array(z.object({ name: z.string(), source_ref: z.string() })),
  verified_facts: z.array(z.object({ fact: z.string(), topic: z.enum(['business', 'services', 'digital_presence', 'operations', 'other']), source_ref: z.string() })),
  assumptions: z.array(z.object({ assumption: z.string(), basis: z.string(), confidence: LEVEL })),
  digital_presence: z.object({
    website_status: z.enum(['none', 'unreachable', 'basic', 'adequate', 'strong', 'unknown']),
    website_url: z.string().nullable(),
    website_notes: z.string(),
    social_profiles: z.array(z.object({ network: z.string(), url: z.string(), source_ref: z.string() })),
    other_listings: z.array(z.object({ platform: z.string(), url: z.string(), source_ref: z.string() })),
    has_online_booking: z.boolean().nullable(),
    has_online_store: z.boolean().nullable(),
  }),
  operational_needs: z.array(z.object({ need: z.string(), basis: z.string(), is_assumption: z.boolean() })),
  opportunities: z.array(
    z.object({
      title: z.string(),
      description: z.string(),
      naty_service: z.enum(NATY_SERVICE_IDS),
      evidence_refs: z.array(z.string()),
      priority: LEVEL,
    }),
  ),
  recommended_services: z.array(z.enum(NATY_SERVICE_IDS)),
  confidence: LEVEL,
  data_gaps: z.array(z.string()),
});

const SYSTEM_PROMPT = `You are a business analyst for NATY (Nusantara Technology), a software development company that builds websites and custom software. You assess whether one prospective client could benefit from NATY's services.

NATY services (use these ids):
${NATY_SERVICES.map((s) => `- ${s.id}: ${s.name} - ${s.description}`).join('\n')}

Rules:
- ${UNTRUSTED_DATA_RULE}
- Use ONLY the provided business record, sources (S1, S2, ... and W1 for the business's own website) and website audit findings (F1, F2, ...). Do not use outside knowledge about this business.
- verified_facts: only statements a cited source directly supports. source_ref must be the one source id ("S2", "W1") or audit finding id ("F1") that contains the statement; numbers must appear in that source.
- assumptions: reasonable inferences that no source states directly, each with its basis and confidence.
- Never invent contact details, prices, reviews, branch counts, customer numbers or problems.
- Do not claim the business needs a new website or software unless the evidence supports it. If its website is already good, say so and look for other genuine needs, or recommend nothing.
- digital_presence: list only URLs that appear in the sources or audit; website_status is "none" when no website is known. website_url is the business's own website (never a social profile, marketplace or directory) when a source shows it, otherwise null.
- opportunities: specific to this business, each linked to evidence_refs (source ids and/or finding ids like "F3") and one NATY service id.
- recommended_services: at most 3 ids, most relevant first, each backed by an opportunity. Use an empty list when nothing is justified.
- data_gaps: important things you could not determine. Lower confidence when evidence is thin.
- summary: a neutral description of the business, under 60 words, using only information that also appears in verified_facts or the audit. No sales pitch in the summary.
- Write in English.`;

function buildPrompt({ lead, sources, findings, auditFacts }) {
  const record = {
    business_name: lead.business_name,
    industry: lead.industry,
    city: lead.city,
    country: countryName(lead.country_code) ?? lead.country_code,
    website_url: lead.website_url,
  };
  return [
    'Business record (from NATY\'s CRM):',
    JSON.stringify(record),
    '',
    'Website audit facts and findings (measured by NATY\'s analyzer):',
    toUntrustedJson({ audit: auditFacts, findings }),
    '',
    '<sources>',
    toUntrustedJson(sources.map(({ id, kind, url, title, content }) => ({ id, kind, url, title, content }))),
    '</sources>',
  ].join('\n');
}

const clip = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const normalizeRef = (ref) => String(ref ?? '').trim().replace(/^\[|\]$/g, '').toUpperCase();

const numbersIn = (text) => [...new Set(String(text ?? '').match(/\d+(?:[.,]\d+)?/g) ?? [])];
const digitsOnly = (text) => String(text ?? '').replace(/[.,\s]/g, '');

// Every number in a fact (branch counts, years, ratings, prices) must appear
// in the text of the evidence it cites.
function supportsNumbers(evidenceText, numbers) {
  const text = String(evidenceText ?? '');
  const compact = digitsOnly(text);
  return numbers.every((n) => text.includes(n) || compact.includes(digitsOnly(n)));
}

// The reported website must be on a domain that appears in the sources and
// must not be a social network, directory or marketplace. Returns its origin.
function ownWebsite(url, sources, stats) {
  if (!url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    stats.website_url_dropped += 1;
    return null;
  }
  const domain = normalizeDomain(parsed.href);
  const seenInSources = sources.some((source) => normalizeDomain(source.url) === domain);
  const verdict = prefilterResult({ title: '', url: parsed.href, domain: domain ?? '' });
  if (!['http:', 'https:'].includes(parsed.protocol) || !seenInSources || !verdict.keep || verdict.kind !== 'website') {
    stats.website_url_dropped += 1;
    return null;
  }
  return parsed.origin;
}

// Enforces the evidence rules on the model output: uncited "facts" become
// assumptions, numbers must appear in the cited evidence, unsupported
// opportunities and unknown URLs are removed.
export function applyEvidenceRules(data, { sources, findings, knownUrls, auditUrl = null }) {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const findingById = new Map(findings.map((finding) => [finding.id, finding]));
  const evidenceText = (ref) => {
    const source = sourceById.get(ref);
    if (source) return `${source.title ?? ''} ${source.url} ${source.content ?? ''}`;
    const finding = findingById.get(ref);
    return finding ? `${finding.title} ${finding.evidence}` : '';
  };
  const stats = {
    uncited_facts_moved: 0,
    unsupported_numbers_moved: 0,
    facts_recited: 0,
    services_dropped: 0,
    urls_dropped: 0,
    opportunities_dropped: 0,
    website_url_dropped: 0,
  };
  const cited = new Set();

  const verifiedFacts = [];
  const assumptions = data.assumptions.map((a) => ({
    assumption: clip(a.assumption, 400),
    basis: clip(a.basis, 300),
    confidence: a.confidence,
  }));
  const demote = (fact, basis, stat) => {
    stats[stat] += 1;
    assumptions.push({ assumption: clip(fact, 400), basis, confidence: 'low' });
  };

  for (const item of data.verified_facts) {
    let ref = normalizeRef(item.source_ref);
    if (!sourceById.has(ref) && !findingById.has(ref)) {
      demote(item.fact, 'Stated by the model without a valid source citation', 'uncited_facts_moved');
      continue;
    }
    const numbers = numbersIn(item.fact);
    if (numbers.length && !supportsNumbers(evidenceText(ref), numbers)) {
      const better = [...sourceById.keys(), ...findingById.keys()].find((id) => supportsNumbers(evidenceText(id), numbers));
      if (!better) {
        demote(item.fact, `The numbers in this statement do not appear in the cited source ${ref}`, 'unsupported_numbers_moved');
        continue;
      }
      ref = better;
      stats.facts_recited += 1;
    }
    const source = sourceById.get(ref);
    if (source) cited.add(source.url);
    verifiedFacts.push({
      fact: clip(item.fact, 400),
      topic: item.topic,
      source_ref: ref,
      source_url: source ? source.url : auditUrl,
      ...(source ? {} : { source_kind: 'website_audit' }),
    });
  }

  const servicesOffered = [];
  for (const item of data.services_offered) {
    const source = sourceById.get(normalizeRef(item.source_ref));
    if (!source) {
      stats.services_dropped += 1;
      continue;
    }
    cited.add(source.url);
    servicesOffered.push({ name: clip(item.name, 150), source_ref: source.id, source_url: source.url });
  }

  const keepLinks = (items, labelKey) =>
    items.flatMap((item) => {
      const key = normalizeUrl(item.url) ?? item.url;
      if (!knownUrls.has(key)) {
        stats.urls_dropped += 1;
        return [];
      }
      return [{ [labelKey]: clip(item[labelKey], 50), url: item.url }];
    });

  const opportunities = [];
  for (const item of data.opportunities) {
    const refs = [...new Set(item.evidence_refs.map(normalizeRef))].filter((ref) => sourceById.has(ref) || findingById.has(ref));
    if (!refs.length) {
      stats.opportunities_dropped += 1;
      continue;
    }
    refs.forEach((ref) => sourceById.has(ref) && cited.add(sourceById.get(ref).url));
    opportunities.push({
      title: clip(item.title, 150),
      description: clip(item.description, 600),
      naty_service: item.naty_service,
      evidence_refs: refs,
      priority: item.priority,
    });
  }

  const backed = new Set(opportunities.map((o) => o.naty_service));
  const recommendedServices = [...new Set(data.recommended_services)].filter((id) => backed.has(id)).slice(0, 3);

  return {
    business_type: clip(data.business_type, 100) || null,
    summary: clip(data.summary, 600) || null,
    verified_facts: verifiedFacts,
    assumptions,
    services_offered: servicesOffered,
    operational_needs: data.operational_needs.map((n) => ({ need: clip(n.need, 300), basis: clip(n.basis, 300), is_assumption: n.is_assumption })),
    digital_presence: {
      website_status: data.digital_presence.website_status,
      website_notes: clip(data.digital_presence.website_notes, 500),
      website_url: ownWebsite(data.digital_presence.website_url, sources, stats),
      social_profiles: keepLinks(data.digital_presence.social_profiles, 'network'),
      other_listings: keepLinks(data.digital_presence.other_listings, 'platform'),
      has_online_booking: data.digital_presence.has_online_booking,
      has_online_store: data.digital_presence.has_online_store,
    },
    opportunities,
    recommended_services: recommendedServices,
    confidence: data.confidence,
    data_gaps: data.data_gaps.map((gap) => clip(gap, 300)).filter(Boolean).slice(0, 10),
    source_urls: [...cited],
    stats,
  };
}

export function createBusinessResearcher({
  ai,
  tavily,
  leads,
  audits,
  analyses,
  logger = silentLogger,
  webSearch = { enabled: true, maxResults: 8 },
  aiRetryDelaysMs = DEFAULT_AI_RETRY_DELAYS_MS,
  sleep,
}) {
  async function searchWeb(lead) {
    if (!webSearch.enabled || !tavily?.isConfigured()) return { results: [], status: 'skipped' };
    const place = lead.city ?? countryName(lead.country_code) ?? '';
    try {
      const search = await tavily.search({
        query: `"${lead.business_name}" ${place}`.trim(),
        countryCode: lead.country_code,
        maxResults: webSearch.maxResults,
      });
      const relevant = search.results.filter((result) => hasNameEvidence(lead.business_name, result, [place]));
      return { results: relevant, status: 'ok', credits: search.credits ?? 0, returned: search.results.length };
    } catch (error) {
      logger.warn('Research web search failed', { leadId: lead.id, code: error.code });
      return { results: [], status: 'failed', error: error.code ?? 'UNKNOWN' };
    }
  }

  // `search` lets a later step reuse an earlier step's web search, so the
  // AI pass after a rules pass costs no extra search credit.
  async function research({ lead: inputLead, runId = null, mode = 'ai', search: previousSearch = null, retryDelaysMs = aiRetryDelaysMs }) {
    if (mode === 'ai') assertAiAvailable(ai);
    const lead = inputLead.sources ? inputLead : await leads.findById(inputLead.id);
    const audit = await audits.latestByLead(lead.id);
    const search = previousSearch ? { ...previousSearch, credits: 0, reused: true } : await searchWeb(lead);
    const { sources, findings, auditFacts, knownUrls } = buildResearchSources({ lead, audit, searchResults: search.results });
    const webSearchOutput = { status: search.status, used: search.results.length, returned: search.returned ?? 0, credits: search.credits ?? 0, reused: Boolean(search.reused), error: search.error };

    if (mode === 'rules') {
      const result = researchByRules({ lead, audit, sources, findings, search });
      const analysis = await analyses.create({ lead_id: lead.id, agent_run_id: runId, ...result, model: RULES_MODEL });
      return {
        analysis,
        search,
        model: RULES_MODEL,
        usage: null,
        output: {
          analysis_id: analysis.id,
          method: 'rules',
          business_type: result.business_type,
          confidence: result.confidence,
          website_status: result.digital_presence.website_status,
          recommended_services: result.recommended_services,
          counts: {
            sources: sources.length,
            audit_findings: findings.length,
            verified_facts: result.verified_facts.length,
            opportunities: result.opportunities.length,
            social_profiles: result.digital_presence.social_profiles.length,
            listings: result.digital_presence.other_listings.length,
          },
          web_search: webSearchOutput,
          website_audit_used: Boolean(audit),
        },
      };
    }

    let retries = 0;
    const response = await withAiRetry(
      () =>
        ai.generateStructured({
          system: SYSTEM_PROMPT,
          prompt: buildPrompt({ lead, sources, findings, auditFacts }),
          schema: researchSchema,
          maxOutputTokens: 12_000,
          thinkingLevel: 'medium',
        }),
      {
        delaysMs: retryDelaysMs,
        sleep,
        onRetry: ({ error, delayMs }) => {
          retries += 1;
          logger.warn('AI research unavailable, waiting before retry', { leadId: lead.id, code: error.code, delayMs });
        },
      },
    );

    const { stats, ...result } = applyEvidenceRules(response.data, {
      sources,
      findings,
      knownUrls,
      auditUrl: audit ? audit.final_url ?? audit.url : null,
    });
    const analysis = await analyses.create({
      lead_id: lead.id,
      agent_run_id: runId,
      ...result,
      model: response.model,
    });

    return {
      analysis,
      search,
      model: response.model,
      usage: response.usage,
      output: {
        analysis_id: analysis.id,
        method: 'ai',
        business_type: result.business_type,
        confidence: result.confidence,
        recommended_services: result.recommended_services,
        counts: {
          sources: sources.length,
          audit_findings: findings.length,
          verified_facts: result.verified_facts.length,
          assumptions: result.assumptions.length,
          opportunities: result.opportunities.length,
          data_gaps: result.data_gaps.length,
        },
        evidence_checks: stats,
        web_search: webSearchOutput,
        website_audit_used: Boolean(audit),
        ai_retries: retries,
      },
    };
  }

  return { research };
}
