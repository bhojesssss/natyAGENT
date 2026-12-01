import { AppError } from '../../utils/AppError.js';
import { DEFAULT_AI_RETRY_DELAYS_MS, withAiRetry } from '../../utils/aiRetry.js';
import { silentLogger } from '../../utils/logger.js';
import { normalizeBusinessName, normalizeDomain, normalizeText, normalizeUrl } from '../../utils/normalize.js';
import { countryName } from '../../utils/validation.js';
import { classifyResults, hasNameEvidence } from './classifier.js';
import { isSocialDomain, prefilterResult } from './filters.js';
import { notableBrandKeys, placeVerdict, toPlaceCandidate } from './places.js';
import { PLACE_QUERY_PAGES, placeQueryText } from './queries.js';

export { buildDiscoveryQueries, buildPlaceQueries, planDiscoveryQueries, selectPendingQueries } from './queries.js';

const increment = (counter, key) => {
  counter[key] = (counter[key] ?? 0) + 1;
};

const errorEntry = (query, stage, error) => ({
  query,
  stage,
  code: error?.code ?? 'INTERNAL_ERROR',
  message: error instanceof AppError ? error.message : 'Unexpected error',
});

function mentionsCity(result, city) {
  const needle = normalizeText(city);
  return Boolean(needle) && normalizeText(`${result.title} ${result.snippet}`).includes(needle);
}

function sameBusinessName(a, b) {
  if (a.normalized_name !== b.normalized_name || a.country_code !== b.country_code) return false;
  if (!a.city || !b.city) return true;
  return normalizeText(a.city) === normalizeText(b.city);
}

function toCandidate({ result, classification, campaign, query, search, model }) {
  const isWebsite = classification.category === 'business_website' && !isSocialDomain(result.domain);
  const city = classification.city ?? (query.city && mentionsCity(result, query.city) ? query.city : null);
  return {
    score: result.score ?? 0,
    lead: {
      campaign_id: campaign.id,
      business_name: classification.businessName,
      normalized_name: normalizeBusinessName(classification.businessName),
      industry: query.industry,
      country_code: campaign.target_country_code,
      city,
      website_url: isWebsite ? new URL(result.url).origin : null,
      website_domain: isWebsite ? normalizeDomain(result.url) : null,
      status: 'new',
    },
    source: {
      source_type: 'tavily',
      source_url: result.url,
      external_id: normalizeUrl(result.url),
      retrieved_at: new Date().toISOString(),
      raw_data: {
        query: query.text,
        title: result.title,
        snippet: result.snippet,
        score: result.score,
        search_request_id: search.requestId,
        classification: {
          category: classification.category,
          industry: classification.industry,
          confidence: classification.confidence,
          reason: classification.reason,
          model,
        },
      },
    },
  };
}

export function createLeadFinder({
  tavily,
  places,
  ai,
  leads,
  logger = silentLogger,
  resultsPerQuery = 20,
  placeResultsPerQuery = 50,
  aiRetryDelaysMs = DEFAULT_AI_RETRY_DELAYS_MS,
  sleep,
}) {
  function classifyWithRetry(args, totals) {
    return withAiRetry(() => classifyResults(args), {
      delaysMs: aiRetryDelaysMs,
      sleep,
      onRetry: ({ error, delayMs }) => {
        totals.ai_retries += 1;
        logger.warn('AI classification unavailable, waiting before retry', { query: args.query.text, code: error.code, delayMs });
      },
    });
  }

  async function run({ campaign, queries }) {
    let remaining = campaign.lead_limit - (await leads.countByCampaign(campaign.id));
    const genericPlaceWords = [...(campaign.target_cities ?? []), countryName(campaign.target_country_code) ?? ''];

    const totals = {
      results_seen: 0,
      kept_after_prefilter: 0,
      prefilter_rejected: {},
      classifier_rejected: {},
      unclassified: 0,
      no_name_evidence: 0,
      lead_candidates: 0,
      duplicates: 0,
      leads_created: 0,
      tavily_credits: 0,
      ai_retries: 0,
      places_results: 0,
      places_rejected: {},
      geoapify_requests: 0,
    };
    const usage = { inputTokens: 0, outputTokens: 0 };
    const models = new Set();
    const queryReports = [];
    const queriesExecuted = [];
    const queriesExhausted = [];
    const errors = [];
    const leadIds = [];
    const accepted = { domains: new Set(), sources: new Set(), names: [] };
    let stoppedReason = null;
    const areas = new Map();
    const seenBrands = new Set();
    const lang = campaign.preferred_language === 'id' ? 'id' : 'en';

    async function persist(candidates, report) {
      const unique = (values) => [...new Set(values.filter(Boolean))];
      const existing = await leads.findPotentialDuplicates({
        domains: unique(candidates.map((c) => c.lead.website_domain)),
        sourceIds: unique(candidates.map((c) => c.source.external_id)),
        normalizedNames: unique(candidates.map((c) => c.lead.normalized_name)),
        countryCode: campaign.target_country_code,
      });
      const knownDomains = new Set([...existing.byDomain.map((row) => row.website_domain), ...accepted.domains]);
      const knownSources = new Set([...existing.bySource.map((row) => row.external_id), ...accepted.sources]);
      const knownNames = [...existing.byName, ...accepted.names];

      for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
        if (remaining <= 0) return;
        const { lead, source } = candidate;
        const duplicate =
          (lead.website_domain && knownDomains.has(lead.website_domain)) ||
          knownSources.has(source.external_id) ||
          knownNames.some((row) => sameBusinessName(row, lead));
        if (duplicate) {
          report.duplicates += 1;
          totals.duplicates += 1;
          continue;
        }

        let created;
        try {
          created = await leads.createWithSource(lead, source);
        } catch (error) {
          errors.push(errorEntry(report.query, 'persist', error));
          continue;
        }
        if (created.duplicate) {
          report.duplicates += 1;
          totals.duplicates += 1;
          continue;
        }

        if (lead.website_domain) knownDomains.add(lead.website_domain);
        knownSources.add(source.external_id);
        knownNames.push(lead);
        if (lead.website_domain) accepted.domains.add(lead.website_domain);
        accepted.sources.add(source.external_id);
        accepted.names.push(lead);
        leadIds.push(created.lead.id);
        report.created += 1;
        totals.leads_created += 1;
        remaining -= 1;
      }
    }

    async function resolveArea(query) {
      const key = `${query.area.type}|${query.area.name.toLowerCase()}`;
      if (!areas.has(key)) {
        const area = await places.findArea({ name: query.area.name, countryCode: campaign.target_country_code, type: query.area.type });
        totals.geoapify_requests += area.requests ?? 0;
        areas.set(key, area.placeId ? area : null);
      }
      return areas.get(key);
    }

    async function runPlaceQuery(query) {
      const report = { query: query.text, source: 'places', results: 0, candidates: 0, created: 0, duplicates: 0 };
      queryReports.push(report);
      if (!places?.isConfigured()) {
        report.error = 'SERVICE_NOT_CONFIGURED';
        errors.push(errorEntry(query.text, 'places', AppError.notConfigured('Geoapify')));
        return;
      }

      let area;
      try {
        area = await resolveArea(query);
      } catch (error) {
        report.error = error.code ?? 'INTERNAL_ERROR';
        errors.push(errorEntry(query.text, 'geocode', error));
        return;
      }
      if (!area) {
        // Retrying cannot help, so the query counts as executed.
        report.error = 'AREA_NOT_FOUND';
        queriesExecuted.push(query.text);
        return;
      }
      report.area = area.formatted ?? area.name;

      let search;
      try {
        search = await places.searchPlaces({
          categories: query.categories,
          placeId: area.placeId,
          limit: placeResultsPerQuery,
          offset: query.page * placeResultsPerQuery,
          lang,
        });
      } catch (error) {
        report.error = error.code ?? 'INTERNAL_ERROR';
        errors.push(errorEntry(query.text, 'places', error));
        return;
      }
      totals.geoapify_requests += 1;
      queriesExecuted.push(query.text);
      if (search.places.length < placeResultsPerQuery) {
        for (let page = query.page + 1; page < PLACE_QUERY_PAGES; page += 1) {
          queriesExhausted.push(placeQueryText(query.industry, query.area.name, page));
        }
      }
      report.results = search.places.length;
      totals.results_seen += search.places.length;
      totals.places_results += search.places.length;

      for (const key of notableBrandKeys(search.places)) seenBrands.add(key);
      const candidates = [];
      for (const place of search.places) {
        const verdict = placeVerdict(place, campaign, { seenBrands: [...seenBrands] });
        if (verdict.keep) candidates.push(toPlaceCandidate({ place, campaign, query }));
        else increment(totals.places_rejected, verdict.reason);
      }
      report.candidates = candidates.length;
      totals.lead_candidates += candidates.length;
      if (!candidates.length) return;
      try {
        await persist(candidates, report);
      } catch (error) {
        errors.push(errorEntry(query.text, 'persist', error));
      }
    }

    let aiStopped = false;
    for (const query of queries) {
      if (remaining <= 0) break;
      if (query.source === 'places') {
        await runPlaceQuery(query);
        continue;
      }
      if (aiStopped || ai.availability?.().available === false) {
        stoppedReason = 'ai_quota_exhausted';
        aiStopped = true;
        continue;
      }
      const report = { query: query.text, results: 0, candidates: 0, created: 0, duplicates: 0 };
      queryReports.push(report);

      let search;
      try {
        search = await tavily.search({
          query: query.text,
          countryCode: campaign.target_country_code,
          maxResults: resultsPerQuery,
        });
      } catch (error) {
        report.error = error.code ?? 'INTERNAL_ERROR';
        errors.push(errorEntry(query.text, 'search', error));
        continue;
      }
      totals.tavily_credits += search.credits ?? 0;
      report.results = search.results.length;
      totals.results_seen += search.results.length;

      const kept = [];
      for (const result of search.results) {
        const verdict = prefilterResult(result);
        if (verdict.keep) kept.push(result);
        else increment(totals.prefilter_rejected, verdict.reason);
      }
      totals.kept_after_prefilter += kept.length;
      if (!kept.length) {
        queriesExecuted.push(query.text);
        continue;
      }

      let classification;
      try {
        classification = await classifyWithRetry({ ai, results: kept, campaign, query }, totals);
      } catch (error) {
        // Not marked as executed, so the next run retries this query.
        report.error = error.code ?? 'INTERNAL_ERROR';
        errors.push(errorEntry(query.text, 'classify', error));
        if (error.code === 'GEMINI_QUOTA_EXHAUSTED') {
          // No point spending more search credits on results nobody can classify.
          stoppedReason = 'ai_quota_exhausted';
          aiStopped = true;
        }
        continue;
      }
      queriesExecuted.push(query.text);
      models.add(classification.meta.model);
      usage.inputTokens += classification.meta.usage?.inputTokens ?? 0;
      usage.outputTokens += classification.meta.usage?.outputTokens ?? 0;

      const candidates = [];
      kept.forEach((result, index) => {
        const verdict = classification.classifications[index];
        if (!verdict) {
          totals.unclassified += 1;
        } else if (!verdict.isLeadCandidate) {
          increment(totals.classifier_rejected, verdict.category);
        } else if (!hasNameEvidence(verdict.businessName, result, genericPlaceWords)) {
          totals.no_name_evidence += 1;
        } else {
          candidates.push(
            toCandidate({ result, classification: verdict, campaign, query, search, model: classification.meta.model }),
          );
        }
      });
      report.candidates = candidates.length;
      totals.lead_candidates += candidates.length;
      if (!candidates.length) continue;

      try {
        await persist(candidates, report);
      } catch (error) {
        errors.push(errorEntry(query.text, 'persist', error));
      }
    }

    const output = {
      queries_executed: queriesExecuted,
      queries_exhausted: queriesExhausted,
      queries: queryReports,
      totals,
      lead_ids: leadIds,
      limit_reached: remaining <= 0,
      stopped_reason: stoppedReason,
      errors,
    };
    logger.info('Lead Finder run finished', { campaignId: campaign.id, created: totals.leads_created, errors: errors.length });

    if (!queriesExecuted.length && errors.length) {
      const failure = new AppError('Lead discovery failed for every query', {
        status: 502,
        code: 'DISCOVERY_FAILED',
        details: { errors },
      });
      failure.partialOutput = output;
      throw failure;
    }
    return { output, model: [...models].join(',') || null, usage };
  }

  return { run };
}
