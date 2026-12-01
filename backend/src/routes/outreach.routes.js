import { Router } from 'express';
import { createOutreachController } from '../controllers/outreach.controller.js';

export function createOutreachRoutes({ config, services, repositories, agents, requireAuth }) {
  const router = Router();
  const controller = createOutreachController({ config, services, repositories, agents });

  router.use(requireAuth);
  router.get('/', controller.list);
  router.get('/sending', controller.sendingStatus);
  router.get('/:id', controller.get);
  router.patch('/:id', controller.update);
  router.post('/:id/approve', controller.approve);
  router.post('/:id/reject', controller.reject);
  router.post('/:id/send', controller.send);
  router.post('/:id/mark-sent', controller.markSent);

  return router;
}
