import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller.js';

export function createHealthRoutes({ config, services, version, requireAuth }) {
  const router = Router();
  const controller = createHealthController({ config, services, version });

  router.get('/', controller.liveness);
  router.get('/integrations', requireAuth, controller.integrations);

  return router;
}
