import { Router } from 'express';
import { createAgentsController } from '../controllers/agents.controller.js';

export function createAgentRoutes({ requireAuth, ...context }) {
  const router = Router();
  const controller = createAgentsController(context);

  router.use(requireAuth);
  router.post('/discover', controller.discover);
  router.get('/runs', controller.listRuns);
  router.get('/runs/:id', controller.getRun);

  return router;
}
