import { z } from 'zod';
import { AppError } from '../utils/AppError.js';
import { countryCodeSchema, idParamsSchema, paginationSchema } from '../utils/validation.js';
import { ANALYSIS_STEP_IDS, createLeadAnalysisWorkflow } from '../workflows/leadAnalysis.js';

export const LEAD_STATUSES = [
  'new', 'researching', 'analyzed', 'qualified', 'disqualified',
  'contacted', 'replied', 'meeting', 'won', 'lost', 'archived',
];

const shortText = z.string().trim().min(1).max(100);

export const listLeadsQuerySchema = z.object({
  campaign_id: z.uuid().optional(),
  country: countryCodeSchema.optional(),
  industry: shortText.optional(),
  city: shortText.optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  priority: z.enum(['high', 'medium', 'low']).optional(),
  min_score: z.coerce.number().int().min(0).max(100).optional(),
  has_website: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  q: shortText.optional(),
  sort: z.enum(['discovered_at', 'score', 'name']).default('discovered_at'),
  order: z.enum(['asc', 'desc']).default('desc'),
  ...paginationSchema,
});

export const analyzeLeadSchema = z.strictObject({
  steps: z
    .array(z.enum(ANALYSIS_STEP_IDS))
    .min(1)
    .transform((steps) => ANALYSIS_STEP_IDS.filter((step) => steps.includes(step)))
    .default(ANALYSIS_STEP_IDS),
});

export function createLeadsController({ config, services = {}, repositories, agents, agentRunner }) {
  const { leads, websiteAudits, leadAnalyses, leadScores, outreach } = repositories;
  const aiMode = config?.ai?.mode ?? 'full';
  const workflow = createLeadAnalysisWorkflow({
    agents,
    repositories,
    ai: services.ai,
    aiMode,
    assistMinScore: config?.ai?.assistMinScore ?? 50,
  });

  return {
    async list(req, res) {
      const query = listLeadsQuerySchema.parse(req.query);
      const { rows, total } = await leads.list({
        campaignId: query.campaign_id,
        countryCode: query.country,
        industry: query.industry,
        city: query.city,
        status: query.status,
        priority: query.priority,
        minScore: query.min_score,
        hasWebsite: query.has_website,
        search: query.q,
        sort: query.sort,
        order: query.order,
        limit: query.limit,
        offset: query.offset,
      });
      res.json({ data: rows, pagination: { limit: query.limit, offset: query.offset, total } });
    },

    async get(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const lead = await leads.findById(id);
      if (!lead) throw AppError.notFound('Lead not found');
      const [latestWebsiteAudit, latestAnalysis, latestScore, drafts, logs, suppression] = await Promise.all([
        websiteAudits ? websiteAudits.latestByLead(id) : null,
        leadAnalyses ? leadAnalyses.latestByLead(id) : null,
        leadScores ? leadScores.latestByLead(id) : null,
        outreach ? outreach.listDrafts({ leadId: id, limit: 10, offset: 0 }) : null,
        outreach ? outreach.listLogs({ leadId: id, limit: 30 }) : null,
        outreach ? outreach.findSuppression({ leadId: id, email: lead.public_email, phone: lead.public_phone }) : null,
      ]);
      res.json({
        data: {
          ...lead,
          latest_website_audit: latestWebsiteAudit,
          latest_analysis: latestAnalysis,
          latest_score: latestScore,
          ...(outreach
            ? { outreach: { drafts: drafts.rows, logs, suppressed: suppression ? { reason: suppression.reason, since: suppression.created_at } : null } }
            : {}),
        },
      });
    },

    async analyze(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const { steps } = analyzeLeadSchema.parse(req.body ?? {});
      const lead = await leads.findById(id);
      if (!lead) throw AppError.notFound('Lead not found');

      const run = await agentRunner.start({
        agentName: 'system',
        campaignId: lead.campaign_id,
        leadId: id,
        lockKey: `lead_analysis:${id}`,
        input: { pipeline: 'lead_analysis', lead_id: id, steps, ai_mode: aiMode },
        task: (pipelineRun) => workflow.run({ lead, parentRun: pipelineRun, steps }),
      });
      res.status(202).location(`/api/agents/runs/${run.id}`).json({ data: run });
    },
  };
}
