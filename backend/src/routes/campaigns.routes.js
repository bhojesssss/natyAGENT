import { Router } from 'express';
import { CAMPAIGN_ACTIONS, createCampaignsController } from '../controllers/campaigns.controller.js';
import { industryOptions } from '../agents/lead-finder/industries.js';

export function createCampaignRoutes({ repositories, requireAuth }) {
  const router = Router();
  const controller = createCampaignsController({ campaigns: repositories.campaigns });

  router.use(requireAuth);
  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/industries', (req, res) => res.json({ data: industryOptions() }));
  router.get('/:id', controller.get);
  router.patch('/:id', controller.update);
  for (const action of Object.keys(CAMPAIGN_ACTIONS)) {
    router.post(`/:id/${action}`, controller.transition(action));
  }

  return router;
}
