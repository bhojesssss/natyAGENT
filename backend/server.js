// Entrypoint, locally (node server.js) and on Vercel (default export).
// Vercel's zero-config detection looks for the Express import in this file.
import 'express';
import { readFileSync } from 'node:fs';
import { waitUntil } from '@vercel/functions';
import { createAgents } from './src/agents/index.js';
import { createApp } from './src/createApp.js';
import { ConfigError, loadConfig, loadEnvFile } from './src/config/env.js';
import { createRepositories } from './src/repositories/index.js';
import { createServices } from './src/services/index.js';
import { createLogger } from './src/utils/logger.js';
import { createAgentRunner } from './src/workflows/agentRunner.js';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const onVercel = Boolean(process.env.VERCEL);
// No Vercel function outlives this (Hobby 5 min, Pro up to 30 min).
const VERCEL_RUN_LIMIT_MS = 35 * 60 * 1000;

loadEnvFile();

let config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

const logger = createLogger({ level: config.logLevel, base: { app: 'naty-backend' } });
const services = createServices(config, logger);
const repositories = createRepositories(services);
const agents = createAgents({ config, services, repositories, logger });
// Searches and analyses run after the response; on Vercel waitUntil keeps the
// function alive until they finish (outside Vercel it does nothing).
const agentRunner = createAgentRunner({
  agentRuns: repositories.agentRuns,
  logger: logger.child({ component: 'agent_runner' }),
  keepAlive: onVercel ? waitUntil : undefined,
});
const app = createApp({ config, services, repositories, agents, agentRunner, logger, version });

if (!config.internalApiKey) {
  logger.warn('INTERNAL_API_KEY is not set - protected endpoints will respond with 503');
}
for (const [name, service] of Object.entries(services)) {
  if (!service.isConfigured()) logger.warn(`${name} is not configured`);
}

// A run still marked running after a restart was cut off. On Vercel several
// instances run at once, so only runs older than any function can live count.
if (services.supabase.isConfigured()) {
  repositories.agentRuns
    .failInterrupted(onVercel ? { startedBefore: new Date(Date.now() - VERCEL_RUN_LIMIT_MS).toISOString() } : {})
    .then((count) => {
      if (count) logger.warn('Marked interrupted agent runs as failed', { count });
    })
    .catch((error) => logger.error('Could not clean up interrupted agent runs', { error }));
}

if (!onVercel) {
  const server = app.listen(config.port, config.host, () => {
    logger.info('Server started', { host: config.host, port: config.port, environment: config.env, version });
  });

  const shutdown = (signal) => {
    logger.info('Shutting down', { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { error: reason });
});

export default app;
