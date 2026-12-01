import { Router } from 'express';
import { requireApiKey } from '../middlewares/auth.js';
import { createAgentRoutes } from './agents.routes.js';
import { createAnalyticsRoutes } from './analytics.routes.js';
import { createCampaignRoutes } from './campaigns.routes.js';
import { createHealthRoutes } from './health.routes.js';
import { createLeadRoutes } from './leads.routes.js';
import { createOutreachRoutes } from './outreach.routes.js';

export function createApiRouter({ config, services, repositories, agents, agentRunner, version }) {
  const router = Router();
  const requireAuth = requireApiKey(config);

  router.use('/health', createHealthRoutes({ config, services, version, requireAuth }));
  router.use('/campaigns', createCampaignRoutes({ repositories, requireAuth }));
  router.use('/leads', createLeadRoutes({ config, services, repositories, agents, agentRunner, requireAuth }));
  router.use('/agents', createAgentRoutes({ config, services, repositories, agents, agentRunner, requireAuth }));
  router.use('/analytics', createAnalyticsRoutes({ repositories, requireAuth }));
  router.use('/outreach', createOutreachRoutes({ config, services, repositories, agents, requireAuth }));

  return router;
}
