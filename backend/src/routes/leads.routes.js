import { Router } from 'express';
import { createLeadsController } from '../controllers/leads.controller.js';
import { createOutreachController } from '../controllers/outreach.controller.js';

export function createLeadRoutes({ config, services, repositories, agents, agentRunner, requireAuth }) {
  const router = Router();
  const controller = createLeadsController({ config, services, repositories, agents, agentRunner });

  router.use(requireAuth);
  router.get('/', controller.list);
  router.get('/:id', controller.get);
  router.post('/:id/analyze', controller.analyze);
  const outreach = createOutreachController({ config, services, repositories, agents });
  router.post('/:id/generate-outreach', outreach.generate);
  router.post('/:id/communication', outreach.recordCommunication);

  return router;
}
