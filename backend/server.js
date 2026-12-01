import { readFileSync } from 'node:fs';
import { createAgents } from './src/agents/index.js';
import { createApp } from './src/app.js';
import { ConfigError, loadConfig, loadEnvFile } from './src/config/env.js';
import { createRepositories } from './src/repositories/index.js';
import { createServices } from './src/services/index.js';
import { createLogger } from './src/utils/logger.js';
import { createAgentRunner } from './src/workflows/agentRunner.js';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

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
const agentRunner = createAgentRunner({ agentRuns: repositories.agentRuns, logger: logger.child({ component: 'agent_runner' }) });
const app = createApp({ config, services, repositories, agents, agentRunner, logger, version });

if (!config.internalApiKey) {
  logger.warn('INTERNAL_API_KEY is not set - protected endpoints will respond with 503');
}
for (const [name, service] of Object.entries(services)) {
  if (!service.isConfigured()) logger.warn(`${name} is not configured`);
}

if (services.supabase.isConfigured()) {
  repositories.agentRuns
    .failInterrupted()
    .then((count) => {
      if (count) logger.warn('Marked interrupted agent runs as failed', { count });
    })
    .catch((error) => logger.error('Could not clean up interrupted agent runs', { error }));
}

const server = app.listen(config.port, config.host, () => {
  logger.info('Server started', { host: config.host, port: config.port, environment: config.env, version });
});

function shutdown(signal) {
  logger.info('Shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { error: reason });
});
