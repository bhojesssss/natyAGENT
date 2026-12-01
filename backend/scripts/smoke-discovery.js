// Live end-to-end check of lead discovery: creates a "[smoke-test]" campaign,
// runs the Lead Finder for one query through the HTTP API and prints what it
// found. Costs 1 Tavily credit and 1 Gemini request.
// Data is deleted afterwards unless --keep is passed. Development database only.
import { createAgents } from '../src/agents/index.js';
import { createApp } from '../src/createApp.js';
import { ConfigError, loadConfig, loadEnvFile } from '../src/config/env.js';
import { createRepositories } from '../src/repositories/index.js';
import { createServices } from '../src/services/index.js';
import { createLogger } from '../src/utils/logger.js';
import { createAgentRunner } from '../src/workflows/agentRunner.js';

const keep = process.argv.includes('--keep');
const arg = (name, fallback) => {
  const match = process.argv.find((value) => value.startsWith(`--${name}=`));
  return match ? match.slice(name.length + 3) : fallback;
};

loadEnvFile();
let config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
if (config.isProduction || !config.internalApiKey) {
  console.error('Run against a development environment with INTERNAL_API_KEY set.');
  process.exit(1);
}

const logger = createLogger({ level: 'warn' });
const services = createServices(config, logger);
const repositories = createRepositories(services);
const agents = createAgents({ config, services, repositories, logger });
const agentRunner = createAgentRunner({ agentRuns: repositories.agentRuns, logger });
const app = createApp({ config, services, repositories, agents, agentRunner, logger });
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-api-key': config.internalApiKey },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

let campaignId;
let failed = false;
try {
  const created = await call('POST', '/campaigns', {
    name: '[smoke-test] Lead discovery',
    target_country_code: arg('country', 'ID'),
    target_cities: [arg('city', 'Jakarta')],
    target_industries: [arg('industry', 'Klinik gigi')],
    lead_limit: 10,
  });
  if (created.status !== 201) throw new Error(`Create campaign failed: ${JSON.stringify(created.body)}`);
  campaignId = created.body.data.id;
  await call('POST', `/campaigns/${campaignId}/activate`);

  const started = await call('POST', '/agents/discover', { campaign_id: campaignId, max_queries: 1 });
  console.log(`POST /api/agents/discover -> ${started.status}`, JSON.stringify(started.body.data?.input ?? started.body));
  if (started.status !== 202) throw new Error('Discovery did not start');

  const runId = started.body.data.id;
  const deadline = Date.now() + 240_000;
  let run;
  do {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    run = (await call('GET', `/agents/runs/${runId}`)).body.data;
  } while (run.status === 'running' && Date.now() < deadline);

  console.log(`\nRun ${run.status} in ${run.duration_ms ?? '?'} ms | model: ${run.model} | tokens in/out: ${run.input_tokens}/${run.output_tokens}`);
  if (run.error) console.log('Error:', JSON.stringify(run.error));
  if (run.output) {
    console.log('Totals:', JSON.stringify(run.output.totals, null, 2));
    if (run.output.errors?.length) console.log('Query errors:', JSON.stringify(run.output.errors));
  }
  failed = run.status !== 'succeeded';

  const leads = await call('GET', `/leads?campaign_id=${campaignId}&limit=50`);
  console.log(`\nLeads created (${leads.body.pagination.total}):`);
  for (const lead of leads.body.data) {
    const detail = (await call('GET', `/leads/${lead.id}`)).body.data;
    const source = detail.sources[0];
    const c = source?.raw_data?.classification ?? {};
    console.log(`- ${lead.business_name} | ${lead.website_url ?? '(no website)'} | city: ${lead.city ?? '-'} | ${c.category} (${c.confidence})`);
    console.log(`    source: ${source?.source_url}`);
    console.log(`    reason: ${c.reason}`);
  }
} catch (error) {
  failed = true;
  console.error('Smoke test failed:', error.message);
} finally {
  if (campaignId && !keep) {
    const db = services.supabase.getClient();
    const leadDelete = await db.from('leads').delete().eq('campaign_id', campaignId);
    const runDelete = await db.from('agent_runs').delete().eq('campaign_id', campaignId);
    const campaignDelete = await db.from('campaigns').delete().eq('id', campaignId);
    const cleanupError = leadDelete.error ?? runDelete.error ?? campaignDelete.error;
    console.log(cleanupError ? `\nCleanup failed: ${cleanupError.message}` : '\nCleanup: smoke-test campaign, leads and runs deleted');
  } else if (campaignId) {
    console.log(`\nKept smoke-test campaign ${campaignId}`);
  }
  server.close();
}
process.exit(failed ? 1 : 0);
