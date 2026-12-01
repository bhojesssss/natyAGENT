// Live end-to-end check of the Website Analyzer through the HTTP API.
// Creates "[smoke-test]" leads for the given websites, runs
// POST /api/leads/:id/analyze, prints the audits and deletes the data
// (unless --keep). Usage: node scripts/smoke-website.js --url=https://example.com
import { createAgents } from '../src/agents/index.js';
import { createApp } from '../src/createApp.js';
import { ConfigError, loadConfig, loadEnvFile } from '../src/config/env.js';
import { createRepositories } from '../src/repositories/index.js';
import { createServices } from '../src/services/index.js';
import { createLogger } from '../src/utils/logger.js';
import { normalizeBusinessName, normalizeDomain, normalizeUrl } from '../src/utils/normalize.js';
import { createAgentRunner } from '../src/workflows/agentRunner.js';

const DEFAULT_URLS = ['https://oceandental.co.id', 'https://www.satudental.com', 'https://smartdental.co.id'];
const urls = process.argv.filter((a) => a.startsWith('--url=')).map((a) => a.slice(6));
const targets = urls.length ? urls : DEFAULT_URLS;
const keep = process.argv.includes('--keep');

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

const logger = createLogger({ level: 'error' });
const services = createServices(config, logger);
const repositories = createRepositories(services);
const agents = createAgents({ config, services, repositories, logger });
const agentRunner = createAgentRunner({ agentRuns: repositories.agentRuns, logger });
const app = createApp({ config, services, repositories, agents, agentRunner, logger });
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path) => {
  const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'x-api-key': config.internalApiKey } });
  return { status: res.status, body: await res.json() };
};

const leadIds = [];
let failed = false;
console.log(`PageSpeed: ${services.pageSpeed.isConfigured() ? 'enabled' : 'skipped (no PAGESPEED_API_KEY)'}\n`);
try {
  for (const url of targets) {
    const name = `[smoke-test] ${normalizeDomain(url)}`;
    const created = await repositories.leads.createWithSource(
      {
        business_name: name,
        normalized_name: normalizeBusinessName(`${name} ${Date.now()}`),
        country_code: 'ID',
        website_url: url,
        website_domain: null,
        status: 'new',
      },
      { source_type: 'manual', source_url: url, external_id: `smoke:${normalizeUrl(url)}:${Date.now()}`, raw_data: { smoke_test: true } },
    );
    const leadId = created.lead.id;
    leadIds.push(leadId);

    const started = await call('POST', `/leads/${leadId}/analyze`);
    if (started.status !== 202) throw new Error(`analyze returned ${started.status}: ${JSON.stringify(started.body)}`);
    let run;
    const deadline = Date.now() + 180_000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      run = (await call('GET', `/agents/runs/${started.body.data.id}`)).body.data;
    } while (run.status === 'running' && Date.now() < deadline);

    const detail = (await call('GET', `/leads/${leadId}`)).body.data;
    const audit = detail.latest_website_audit;
    console.log(`=== ${url} -> run ${run.status} (${run.duration_ms} ms)`);
    if (run.status !== 'succeeded' || !audit) {
      failed = true;
      console.log('   ', JSON.stringify(run.error ?? run.output));
      continue;
    }
    const signals = audit.raw_result.signals;
    console.log(`    reachable: ${audit.is_reachable} | HTTP ${audit.http_status} | https: ${audit.uses_https} | first byte: ${audit.response_time_ms} ms | final: ${audit.final_url}`);
    if (signals) {
      console.log(`    title: ${JSON.stringify(signals.title)} | platform: ${signals.platform ?? '-'} | words: ${signals.wordCount}`);
      console.log(`    contact: forms ${signals.forms}, tel ${signals.links.phone}, mailto ${signals.links.email}, WhatsApp ${signals.links.whatsapp} | copyright: ${signals.copyrightYear ?? '-'}`);
    }
    console.log(`    PageSpeed: perf ${audit.performance_score ?? '-'}, seo ${audit.seo_score ?? '-'}, a11y ${audit.accessibility_score ?? '-'}`);
    for (const f of audit.findings) console.log(`    [${f.severity}] ${f.id}: ${f.evidence}`);
    console.log();
  }
} catch (error) {
  failed = true;
  console.error('Smoke test failed:', error.message);
} finally {
  if (leadIds.length && !keep) {
    const db = services.supabase.getClient();
    const runs = await db.from('agent_runs').delete().in('lead_id', leadIds);
    const leads = await db.from('leads').delete().in('id', leadIds);
    const cleanupError = runs.error ?? leads.error;
    console.log(cleanupError ? `Cleanup failed: ${cleanupError.message}` : `Cleanup: ${leadIds.length} smoke-test lead(s), audits and runs deleted`);
  }
  server.close();
}
process.exit(failed ? 1 : 0);
