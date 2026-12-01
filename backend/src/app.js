import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { createErrorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { createApiRouter } from './routes/index.js';
import { AppError } from './utils/AppError.js';

export function createApp({
  config,
  services,
  repositories = {},
  agents = {},
  agentRunner,
  logger,
  version = '0.0.0',
}) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    req.id = randomUUID();
    res.setHeader('x-request-id', req.id);
    const started = Date.now();
    const path = req.originalUrl.split('?')[0];
    res.on('finish', () => {
      logger.info('HTTP request', {
        requestId: req.id,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    next();
  });

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.corsAllowedOrigins.includes(origin)) return callback(null, true);
        return callback(new AppError('Origin not allowed by CORS policy', { status: 403, code: 'CORS_FORBIDDEN' }));
      },
      allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    }),
  );
  app.use(
    '/api',
    rateLimit({
      windowMs: config.rateLimit.windowMs,
      limit: config.rateLimit.max,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, _res, next) =>
        next(new AppError('Too many requests, please slow down', { status: 429, code: 'RATE_LIMITED' })),
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', createApiRouter({ config, services, repositories, agents, agentRunner, version }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
