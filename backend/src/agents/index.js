import { createBusinessResearcher } from './business-researcher/index.js';
import { createLeadFinder } from './lead-finder/index.js';
import { createLeadScorer } from './lead-scorer/index.js';
import { createOutreachGenerator } from './outreach-generator/index.js';
import { createWebsiteAnalyzer } from './website-analyzer/index.js';

export function createAgents({ config, services, repositories, logger }) {
  return {
    leadFinder: createLeadFinder({
      tavily: services.tavily,
      places: services.places,
      ai: services.ai,
      leads: repositories.leads,
      logger: logger.child({ agent: 'lead_finder' }),
      resultsPerQuery: config.leadFinder.resultsPerQuery,
      placeResultsPerQuery: config.geoapify.resultsPerQuery,
    }),
    websiteAnalyzer: createWebsiteAnalyzer({
      fetcher: services.webFetcher,
      pageSpeed: services.pageSpeed,
      audits: repositories.websiteAudits,
      logger: logger.child({ agent: 'website_analyzer' }),
    }),
    businessResearcher: createBusinessResearcher({
      ai: services.ai,
      tavily: services.tavily,
      leads: repositories.leads,
      audits: repositories.websiteAudits,
      analyses: repositories.leadAnalyses,
      logger: logger.child({ agent: 'business_researcher' }),
      webSearch: config.research.webSearch,
    }),
    leadScorer: createLeadScorer({
      ai: services.ai,
      campaigns: repositories.campaigns,
      audits: repositories.websiteAudits,
      analyses: repositories.leadAnalyses,
      scores: repositories.leadScores,
      leads: repositories.leads,
      logger: logger.child({ agent: 'lead_scoring' }),
    }),
    outreachGenerator: createOutreachGenerator({
      ai: services.ai,
      leads: repositories.leads,
      analyses: repositories.leadAnalyses,
      audits: repositories.websiteAudits,
      campaigns: repositories.campaigns,
      outreach: repositories.outreach,
      aiMode: config.ai.mode,
      sender: config.outreach.sender,
      logger: logger.child({ agent: 'outreach_generator' }),
    }),
  };
}
