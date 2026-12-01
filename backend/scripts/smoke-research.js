// Live check of the lead analysis pipeline (website audit + business research).
// Default: full HTTP pipeline against the dev database, then cleanup (--keep to keep).
// --dry: real website fetch, Tavily and Gemini calls, but nothing is written to the
// database (useful before migrations are applied or when tuning prompts).
// Costs per lead: 1 Tavily credit + 1 Gemini request.
import { createAgents } from '../src/agents/index.js';
import { createApp } from '../src/createApp.js';
import { ConfigError, loadConfig, loadEnvFile } from '../src/config/env.js';
import { createRepositories } from '../src/repositories/index.js';
import { createServices } from '../src/services/index.js';
import { createLogger } from '../src/utils/logger.js';
import { normalizeBusinessName, normalizeUrl } from '../src/utils/normalize.js';
import { createAgentRunner } from '../src/workflows/agentRunner.js';

const dry = process.argv.includes('--dry');
const keep = process.argv.includes('--keep');
let failures = 0;

const SAMPLE_LEADS = [
  {
    business_name: 'Ocean Dental',
    industry: 'Klinik gigi',
    city: 'Jakarta',
    country_code: 'ID',
    website_url: 'https://oceandental.co.id',
    source: { url: 'https://oceandental.co.id', title: 'Ocean Dental - Senyum Sehat Bersama Kami | Klinik Gigi Profesional', snippet: 'Klinik gigi profesional di Jakarta.' },
  },
  {
    business_name: 'Jakarta Dental Care',
    industry: 'Klinik gigi',
    city: 'Jakarta',
    country_code: 'ID',
    website_url: null,
    source: { url: 'https://www.instagram.com/jakartadentalcare', title: 'Jakarta Dental Care (@jakartadentalcare) • Instagram photos and videos', snippet: 'Jakarta Dental Care, dental clinic.' },
  },
];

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
if (config.isProduction) {
  console.error('Refusing to run against production.');
  process.exit(1);
}

const logger = createLogger({ level: 'error' });
const services = createServices(config, logger);

function printAnalysis(label, analysis, audit) {
  console.log(`\n=== ${label}`);
  if (audit) {
    console.log(`Website audit: HTTP ${audit.http_status ?? '-'} | https ${audit.uses_https} | findings: ${audit.findings.map((f) => `${f.severity}:${f.id}`).join(', ') || '-'}`);
  } else {
    console.log('Website audit: none (no website)');
  }
  if (!analysis) return;
  console.log(`Type: ${analysis.business_type} | confidence: ${analysis.confidence} | model: ${analysis.model}`);
  console.log(`Summary: ${analysis.summary}`);
  console.log(`Website status: ${analysis.digital_presence.website_status} - ${analysis.digital_presence.website_notes}`);
  console.log('Verified facts:');
  for (const f of analysis.verified_facts) console.log(`  - [${f.source_ref}] ${f.fact}  <${f.source_url}>`);
  console.log('Assumptions:');
  for (const a of analysis.assumptions) console.log(`  - (${a.confidence}) ${a.assumption} | basis: ${a.basis}`);
  console.log('Opportunities:');
  for (const o of analysis.opportunities) console.log(`  - [${o.priority}] ${o.title} -> ${o.naty_service} (evidence ${o.evidence_refs.join(', ')})`);
  console.log(`Recommended services: ${analysis.recommended_services.join(', ') || '(none)'}`);
  console.log(`Data gaps: ${analysis.data_gaps.join(' | ') || '-'}`);
  console.log(`Social/listings kept: ${[...analysis.digital_presence.social_profiles, ...analysis.digital_presence.other_listings].map((l) => l.url).join(', ') || '-'}`);
}

async function runDry() {
  const memory = () => {
    const rows = [];
    return {
      rows,
      async create(row) {
        const created = { id: `dry-${rows.length + 1}`, ...row };
        rows.push(created);
        return created;
      },
      async latestByLead(leadId) {
        return [...rows].reverse().find((row) => row.lead_id === leadId) ?? null;
      },
    };
  };
  const repositories = { websiteAudits: memory(), leadAnalyses: memory(), leads: { findById: async () => null } };
  const agents = createAgents({ config, services, repositories, logger });

  for (const [index, sample] of SAMPLE_LEADS.entries()) {
    const lead = {
      id: `dry-lead-${index + 1}`,
      ...sample,
      sources: [{ source_url: sample.source.url, raw_data: { title: sample.source.title, snippet: sample.source.snippet } }],
    };
    const started = Date.now();
    const website = await agents.websiteAnalyzer.analyze({ lead });
    const research = await agents.businessResearcher.research({ lead });
    console.log(`\n[${sample.business_name}] ${Date.now() - started} ms | web search: ${JSON.stringify(research.output.web_search)} | evidence checks: ${JSON.stringify(research.output.evidence_checks)} | retries: ${research.output.ai_retries}`);
    printAnalysis(sample.business_name, research.analysis, website.audit);
  }
}

async function runFull() {
  if (!config.internalApiKey) throw new Error('INTERNAL_API_KEY must be set');
  const health = await services.supabase.healthCheck();
  if (!health.ok) throw new Error(`Database not ready: ${health.message}. Apply the pending migration or run with --dry.`);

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
  try {
    for (const sample of SAMPLE_LEADS) {
      const stamp = Date.now();
      const { lead } = await repositories.leads.createWithSource(
        {
          business_name: sample.business_name,
          normalized_name: normalizeBusinessName(`smoke ${sample.business_name} ${stamp}`),
          industry: sample.industry,
          city: sample.city,
          country_code: sample.country_code,
          website_url: sample.website_url,
          status: 'new',
        },
        { source_type: 'manual', source_url: sample.source.url, external_id: `smoke:${normalizeUrl(sample.source.url)}:${stamp}`, raw_data: { title: sample.source.title, snippet: sample.source.snippet, smoke_test: true } },
      );
      leadIds.push(lead.id);

      const started = await call('POST', `/leads/${lead.id}/analyze`);
      if (started.status !== 202) throw new Error(`analyze returned ${started.status}: ${JSON.stringify(started.body)}`);
      let run;
      const deadline = Date.now() + 600_000;
      do {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        run = (await call('GET', `/agents/runs/${started.body.data.id}`)).body.data;
      } while (run.status === 'running' && Date.now() < deadline);

      const detail = (await call('GET', `/leads/${lead.id}`)).body.data;
      console.log(`\n[${sample.business_name}] pipeline ${run.status} in ${run.duration_ms} ms | lead status: ${detail.status} | steps: ${run.output?.steps?.map((s) => `${s.agent}:${s.status}`).join(', ')}`);
      if (run.status !== 'succeeded') {
        failures += 1;
        console.log(JSON.stringify(run.error));
      }
      printAnalysis(sample.business_name, detail.latest_analysis, detail.latest_website_audit);
      if (run.output?.website_discovery) console.log(`Website discovery: ${JSON.stringify(run.output.website_discovery)} | lead website_url now: ${detail.website_url}`);
      const score = detail.latest_score;
      if (score) {
        console.log(`SCORE ${score.total_score}/100 (${score.priority}) | qualified: ${score.reasoning.qualified} (min ${score.reasoning.min_score}) | lead: latest_score ${detail.latest_score?.total_score}, priority ${detail.priority}, status ${detail.status}`);
        for (const [key, c] of Object.entries(score.reasoning.criteria)) {
          console.log(`  ${key.padEnd(20)} ${String(c.points).padStart(2)}/${c.max} [${c.basis}] ${c.explanation} {${c.evidence.join(', ')}}`);
        }
        console.log(`  evidence checks: ${JSON.stringify(score.reasoning.evidence_checks)} | notes: ${score.reasoning.notes}`);
      }
    }
  } finally {
    // Never delete rows while a pipeline is still writing to them.
    await agentRunner.whenIdle();
    if (leadIds.length && !keep) {
      const db = services.supabase.getClient();
      const runs = await db.from('agent_runs').delete().in('lead_id', leadIds);
      const leads = await db.from('leads').delete().in('id', leadIds);
      console.log(runs.error ?? leads.error ? '\nCleanup failed' : `\nCleanup: ${leadIds.length} smoke-test lead(s) with audits, analyses and runs deleted`);
    }
    server.close();
  }
}

try {
  console.log(dry ? 'Mode: dry run (no database writes)' : 'Mode: full pipeline through the API');
  await (dry ? runDry() : runFull());
  if (failures) console.log(`\n${failures} pipeline(s) failed`);
  process.exit(failures ? 1 : 0);
} catch (error) {
  console.error(`Smoke test failed: ${error.code ?? ''} ${error.message}`);
  process.exit(1);
}
