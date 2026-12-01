import { z } from 'zod';
import { planDiscoveryQueries, selectPendingQueries } from '../agents/lead-finder/index.js';
import { assertAiAvailable } from '../utils/aiRetry.js';
import { AppError } from '../utils/AppError.js';
import { idParamsSchema, paginationSchema } from '../utils/validation.js';

export const AGENT_NAMES = [
  'lead_finder', 'website_analyzer', 'business_researcher', 'lead_scoring', 'outreach_generator', 'follow_up', 'system',
];
export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'];

export const discoverSchema = z.strictObject({
  campaign_id: z.uuid('campaign_id must be a UUID'),
  max_queries: z.number().int().min(1).max(20).optional(),
});

export const listRunsQuerySchema = z.object({
  campaign_id: z.uuid().optional(),
  lead_id: z.uuid().optional(),
  agent: z.enum(AGENT_NAMES).optional(),
  status: z.enum(RUN_STATUSES).optional(),
  ...paginationSchema,
});

export function createAgentsController({ config, services, repositories, agents, agentRunner }) {
  const { campaigns, leads, agentRuns } = repositories;

  return {
    async discover(req, res) {
      const { campaign_id: campaignId, max_queries: maxQueries } = discoverSchema.parse(req.body ?? {});

      const campaign = await campaigns.findById(campaignId);
      if (!campaign) throw AppError.notFound('Campaign not found');
      if (campaign.status !== 'active') {
        throw AppError.conflict(
          `Campaign must be active to discover leads (current status: ${campaign.status})`,
          'CAMPAIGN_NOT_ACTIVE',
          { status: campaign.status },
        );
      }
      if (!campaign.target_industries?.length) {
        throw new AppError('Add at least one target industry to the campaign before discovering leads', {
          status: 422,
          code: 'CAMPAIGN_INCOMPLETE',
        });
      }
      // Geoapify needs no AI; web search needs Tavily plus Gemini to classify
      // the results. Either source alone is enough to start a run.
      const placesReady = Boolean(services.places?.isConfigured());
      const searchConfigured = config.ai?.mode !== 'off' && Boolean(services.tavily?.isConfigured() && services.ai?.isConfigured());
      if (!placesReady && config.ai?.mode === 'off') {
        throw new AppError('With AI_MODE=off, lead discovery needs Geoapify (web search discovery requires Gemini)', {
          status: 503,
          code: 'SERVICE_NOT_CONFIGURED',
          details: { service: 'Geoapify', missing: ['GEOAPIFY_API_KEY'] },
        });
      }
      if (!placesReady) {
        for (const [name, service] of [['Tavily', services.tavily], ['Gemini', services.ai]]) {
          if (!service?.isConfigured()) throw AppError.notConfigured(name);
        }
        assertAiAvailable(services.ai);
      }
      const searchReady = searchConfigured && services.ai.availability?.().available !== false;

      const lockKey = `lead_finder:${campaign.id}`;
      if (agentRunner.isLocked(lockKey) || (await agentRuns.findActive({ agentName: 'lead_finder', campaignId }))) {
        throw AppError.conflict('A discovery run is already in progress for this campaign', 'RUN_IN_PROGRESS');
      }

      const existingLeads = await leads.countByCampaign(campaign.id);
      if (existingLeads >= campaign.lead_limit) {
        throw AppError.conflict('This campaign has already reached its lead limit', 'LEAD_LIMIT_REACHED', {
          leadLimit: campaign.lead_limit,
          existingLeads,
        });
      }

      const executed = await agentRuns.executedQueries({ agentName: 'lead_finder', campaignId });
      const queries = selectPendingQueries(
        planDiscoveryQueries(campaign, { places: placesReady, search: searchReady }),
        executed,
        maxQueries ?? config.leadFinder.maxQueriesPerRun,
      );
      if (!queries.length) {
        // Only web search queries are left and Gemini is out of quota for now.
        if (searchConfigured && !searchReady) assertAiAvailable(services.ai);
        throw AppError.conflict(
          'Every search query for this campaign has already been used. Add cities or industries to find more leads.',
          'NO_PENDING_QUERIES',
        );
      }

      const run = await agentRunner.start({
        agentName: 'lead_finder',
        campaignId,
        lockKey,
        input: {
          campaign_id: campaignId,
          queries: queries.map((query) => query.text),
          sources: { places: placesReady, web_search: searchReady },
          lead_limit: campaign.lead_limit,
          existing_leads: existingLeads,
        },
        task: () => agents.leadFinder.run({ campaign, queries }),
      });
      res.status(202).location(`/api/agents/runs/${run.id}`).json({ data: run });
    },

    async getRun(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const run = await agentRuns.findById(id);
      if (!run) throw AppError.notFound('Agent run not found');
      res.json({ data: run });
    },

    async listRuns(req, res) {
      const query = listRunsQuerySchema.parse(req.query);
      const { rows, total } = await agentRuns.list({
        campaignId: query.campaign_id,
        leadId: query.lead_id,
        agentName: query.agent,
        status: query.status,
        limit: query.limit,
        offset: query.offset,
      });
      res.json({ data: rows, pagination: { limit: query.limit, offset: query.offset, total } });
    },
  };
}
