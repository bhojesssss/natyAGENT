import { Router } from 'express';

export function createAnalyticsRoutes({ repositories, requireAuth }) {
  const router = Router();
  router.use(requireAuth);
  router.get('/', async (_req, res) => {
    res.json({ data: await repositories.analytics.summary() });
  });
  return router;
}
