// Scoring model from CLAUDE.md §5 (Lead Scoring). The two measurable
// criteria are always computed by rules; the other three are judged by the AI,
// or by scoreRuleCriteria below when AI is off or unavailable.

export const SCORE_CRITERIA = {
  website_opportunity: { max: 25, method: 'rule' },
  digital_potential: { max: 25, method: 'ai' },
  service_fit: { max: 20, method: 'ai' },
  info_availability: { max: 15, method: 'rule' },
  buying_potential: { max: 15, method: 'ai' },
};

export function priorityFor(total) {
  if (total >= 80) return 'high';
  if (total >= 60) return 'medium';
  return 'low';
}

const SEVERITY_WEIGHT = { high: 6, medium: 3, low: 1, info: 0 };
const UNREACHABLE_POINTS = 23;
const HTTP_ERROR_POINTS = 22;
const NO_WEBSITE_POINTS = 20;
const RESEARCH_ESTIMATE = { basic: 12, adequate: 6, strong: 2, unknown: 10, none: NO_WEBSITE_POINTS, unreachable: UNREACHABLE_POINTS };

const findingRefs = (audit, predicate) =>
  (audit?.findings ?? []).flatMap((finding, index) => (predicate(finding) ? [`F${index + 1}`] : []));

// Website opportunity (max 25): measured audit evidence first, the research
// estimate only when the website could not be measured.
export function scoreWebsiteOpportunity({ lead, audit, analysis }) {
  const max = SCORE_CRITERIA.website_opportunity.max;
  const status = analysis?.digital_presence?.website_status ?? 'unknown';
  const measurable = audit && lead.website_url && !(audit.findings ?? []).some((f) => ['robots_disallowed', 'analyzer_blocked'].includes(f.id));

  if (measurable && audit.is_reachable === false) {
    return {
      points: UNREACHABLE_POINTS,
      basis: 'audit',
      explanation: 'The website could not be loaded during the audit.',
      evidence: findingRefs(audit, (f) => f.id === 'site_unreachable'),
    };
  }
  if (measurable && audit.http_status >= 400) {
    return {
      points: HTTP_ERROR_POINTS,
      basis: 'audit',
      explanation: `The homepage returned HTTP ${audit.http_status}.`,
      evidence: findingRefs(audit, (f) => f.id === 'http_error'),
    };
  }
  if (measurable) {
    const issues = (audit.findings ?? []).filter((f) => SEVERITY_WEIGHT[f.severity] > 0);
    const raw = issues.reduce((sum, f) => sum + SEVERITY_WEIGHT[f.severity], 0);
    const counts = ['high', 'medium', 'low'].map((s) => `${issues.filter((f) => f.severity === s).length} ${s}`).join(', ');
    return {
      points: Math.min(max, raw),
      basis: 'audit',
      explanation: `Website audit issues: ${counts} (weights 6/3/1).`,
      evidence: findingRefs(audit, (f) => SEVERITY_WEIGHT[f.severity] > 0),
    };
  }
  if (!lead.website_url && status === 'none') {
    return {
      points: NO_WEBSITE_POINTS,
      basis: 'research',
      explanation: 'No website was found for this business.',
      evidence: ['analysis.digital_presence'],
    };
  }
  return {
    points: RESEARCH_ESTIMATE[status] ?? RESEARCH_ESTIMATE.unknown,
    basis: 'research_estimate',
    explanation: `Website not measured; research describes it as "${status}".`,
    evidence: ['analysis.digital_presence'],
  };
}

const CONTACT_PATTERN = /\b(phone|telepon|telp|whatsapp|wa\.me|email|e-mail|contact|kontak)\b|\+?\d[\d\s-]{7,}\d/i;

// Public business information availability (max 15): what NATY could
// actually verify about the business from public sources.
export function scoreInfoAvailability({ lead, audit, analysis }) {
  const parts = [];
  const facts = analysis?.verified_facts ?? [];
  const presence = analysis?.digital_presence ?? {};
  const signals = audit?.raw_result?.signals;

  if ((lead.website_url && audit?.is_reachable) || ['basic', 'adequate', 'strong'].includes(presence.website_status)) {
    parts.push({ points: 4, item: 'website' });
  }
  const socialCount = (presence.social_profiles ?? []).length + (presence.other_listings ?? []).length + Object.keys(signals?.socialProfiles ?? {}).length;
  if (socialCount > 0) parts.push({ points: 3, item: 'social profiles or listings' });
  if (lead.city || lead.address || facts.some((f) => /\b(jalan|jl\.?|street|road|address|alamat|located)\b/i.test(f.fact))) {
    parts.push({ points: 2, item: 'location' });
  }
  const links = signals?.links ?? {};
  if (lead.public_phone || lead.public_email || links.phone || links.email || links.whatsapp || signals?.forms || facts.some((f) => CONTACT_PATTERN.test(f.fact))) {
    parts.push({ points: 3, item: 'contact channel' });
  }
  if ((analysis?.services_offered ?? []).length || facts.some((f) => f.topic === 'services')) {
    parts.push({ points: 2, item: 'services described' });
  }
  if ((analysis?.source_urls ?? []).length >= 3) parts.push({ points: 1, item: 'three or more sources' });

  const points = Math.min(SCORE_CRITERIA.info_availability.max, parts.reduce((sum, p) => sum + p.points, 0));
  return {
    points,
    basis: 'rule',
    explanation: parts.length ? `Found: ${parts.map((p) => `${p.item} (+${p.points})`).join(', ')}.` : 'Little public information found.',
    evidence: parts.map((p) => p.item),
  };
}

// Rule versions of the three criteria the AI otherwise judges. Each point
// needs an evidence id from buildEvidence (V# verified fact, O# opportunity,
// F# audit finding); the industry group only sets how much a fact is worth.
const CUSTOMER_FACING = new Set(['food', 'health', 'beauty', 'hospitality', 'education', 'retail']);
const OPPORTUNITY_POINTS = { high: 6, medium: 4, low: 2 };
const FIRST_SERVICE_POINTS = { high: 12, medium: 9, low: 6 };
const PRESENCE_FACT = /\b(profile|listed on (?!openstreetmap)|links to a .* profile)\b/i;
const PLATFORM_FACT = /\blisted on (gofood|grabfood|shopee|tokopedia|traveloka|tiket\.com|agoda|booking\.com|halodoc|alodokter)\b/i;
const OPERATING_FACT = /^(address listed|opening hours listed)/i;
const WEBSITE_FACT = /^the website .* loads\b/i;
const INVESTMENT_FACT = /\b(shopping cart|checkout|at least one form)\b/i;

function criterion(parts, max, emptyExplanation) {
  const points = Math.min(max, parts.reduce((sum, part) => sum + part.points, 0));
  return {
    points,
    basis: 'rule',
    explanation: parts.length ? parts.map((part) => `${part.label} (+${part.points})`).join('; ') + '.' : emptyExplanation,
    evidence: [...new Set(parts.flatMap((part) => part.evidence))],
  };
}

export function scoreRuleCriteria({ group, evidence }) {
  const { verified, opportunities } = evidence.items;
  const businessFact = verified.find((v) => v.topic === 'business');
  // Prefer a social profile as presence evidence so a platform listing can
  // count separately below instead of being rewarded twice.
  const presenceFacts = verified.filter((v) => v.topic === 'digital_presence' && PRESENCE_FACT.test(v.fact));
  const presenceFact = presenceFacts.find((v) => /\bprofile\b/i.test(v.fact)) ?? presenceFacts[0];

  const digital = [];
  if (businessFact) {
    digital.push(CUSTOMER_FACING.has(group)
      ? { label: `customer-facing ${group} business`, points: 8, evidence: [businessFact.id] }
      : { label: 'operating business', points: 5, evidence: [businessFact.id] });
  }
  let opportunityPoints = 0;
  const opportunityRefs = [];
  for (const o of opportunities) {
    const add = Math.min(OPPORTUNITY_POINTS[o.priority] ?? 0, 12 - opportunityPoints);
    if (add <= 0) break;
    opportunityPoints += add;
    opportunityRefs.push(o.id);
  }
  if (opportunityPoints) digital.push({ label: `${opportunityRefs.length} evidenced opportunit${opportunityRefs.length > 1 ? 'ies' : 'y'}`, points: opportunityPoints, evidence: opportunityRefs });
  if (presenceFact) digital.push({ label: 'already uses online channels', points: 3, evidence: [presenceFact.id] });

  const fit = [];
  const services = [];
  for (const o of opportunities) {
    if (services.some((s) => s.service === o.naty_service)) continue;
    services.push({ service: o.naty_service, id: o.id, priority: o.priority });
  }
  if (services.length) {
    fit.push({ label: `main service fit (${services[0].priority} priority)`, points: FIRST_SERVICE_POINTS[services[0].priority] ?? 6, evidence: [services[0].id] });
    const extra = services.slice(1);
    if (extra.length) fit.push({ label: `${extra.length} further matching service(s)`, points: 4 * extra.length, evidence: extra.map((s) => s.id) });
  }

  const buying = [];
  const operating = verified.find((v) => OPERATING_FACT.test(v.fact));
  if (operating) buying.push({ label: 'operating location', points: 3, evidence: [operating.id] });
  const websiteFact = verified.find((v) => WEBSITE_FACT.test(v.fact));
  if (websiteFact) buying.push({ label: 'has invested in a website', points: 3, evidence: [websiteFact.id] });
  if (presenceFact) buying.push({ label: 'active online presence', points: 3, evidence: [presenceFact.id] });
  const platformFact = verified.find((v) => PLATFORM_FACT.test(v.fact) && v.id !== presenceFact?.id);
  if (platformFact) buying.push({ label: 'pays for sales or booking platforms', points: 2, evidence: [platformFact.id] });
  const investmentFact = verified.find((v) => INVESTMENT_FACT.test(v.fact));
  if (investmentFact) buying.push({ label: 'website already has forms or checkout', points: 2, evidence: [investmentFact.id] });

  return {
    digital_potential: criterion(digital, SCORE_CRITERIA.digital_potential.max, 'No evidence about the business or its needs.'),
    service_fit: criterion(fit, SCORE_CRITERIA.service_fit.max, 'No evidenced opportunity matches a NATY service.'),
    buying_potential: criterion(buying, SCORE_CRITERIA.buying_potential.max, 'No evidence of investment or activity.'),
  };
}
