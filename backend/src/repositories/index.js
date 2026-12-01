import { createAgentRunRepository } from './agentRun.repository.js';
import { createAnalyticsRepository } from './analytics.repository.js';
import { createCampaignRepository } from './campaign.repository.js';
import { createLeadRepository } from './lead.repository.js';
import { createLeadAnalysisRepository } from './leadAnalysis.repository.js';
import { createLeadScoreRepository } from './leadScore.repository.js';
import { createOutreachRepository } from './outreach.repository.js';
import { createWebsiteAuditRepository } from './websiteAudit.repository.js';

export function createRepositories(services) {
  return {
    campaigns: createCampaignRepository(services.supabase),
    leads: createLeadRepository(services.supabase),
    agentRuns: createAgentRunRepository(services.supabase),
    websiteAudits: createWebsiteAuditRepository(services.supabase),
    leadAnalyses: createLeadAnalysisRepository(services.supabase),
    leadScores: createLeadScoreRepository(services.supabase),
    analytics: createAnalyticsRepository(services.supabase),
    outreach: createOutreachRepository(services.supabase),
  };
}
