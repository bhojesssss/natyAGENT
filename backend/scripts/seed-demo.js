// Seeds clearly labelled "[demo]" data for trying the dashboard without
// spending Tavily or Gemini quota. Development database only.
//   node scripts/seed-demo.js          create demo data
//   node scripts/seed-demo.js --clean  delete every "[demo]" campaign and lead
import { ConfigError, loadConfig, loadEnvFile } from '../src/config/env.js';
import { createRepositories } from '../src/repositories/index.js';
import { createServices } from '../src/services/index.js';
import { silentLogger } from '../src/utils/logger.js';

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
  console.error('Refusing to seed demo data in production.');
  process.exit(1);
}

const services = createServices(config, silentLogger);
const repositories = createRepositories(services);
const db = services.supabase.getClient();
const PREFIX = '[demo]';

async function clean() {
  const { data: campaigns } = await db.from('campaigns').select('id').like('name', `${PREFIX}%`);
  const { data: leads } = await db.from('leads').select('id').like('business_name', `${PREFIX}%`);
  const campaignIds = (campaigns ?? []).map((c) => c.id);
  // Leads discovered by agents inside a demo campaign have real names.
  const { data: campaignLeads } = campaignIds.length
    ? await db.from('leads').select('id').in('campaign_id', campaignIds)
    : { data: [] };
  const leadIds = [...new Set([...(leads ?? []), ...(campaignLeads ?? [])].map((l) => l.id))];
  if (leadIds.length) {
    await db.from('agent_runs').delete().in('lead_id', leadIds);
    await db.from('leads').delete().in('id', leadIds);
  }
  if (campaignIds.length) {
    await db.from('agent_runs').delete().in('campaign_id', campaignIds);
    await db.from('campaigns').delete().in('id', campaignIds);
  }
  console.log(`Removed ${campaignIds.length} demo campaign(s) and ${leadIds.length} demo lead(s).`);
}

const finding = (id, category, severity, title, evidence) => ({ id, category, severity, title, evidence });

async function seed() {
  const campaign = await repositories.campaigns.create({
    name: `${PREFIX} Klinik gigi Jakarta`,
    description: 'Demo data for the dashboard. Remove with: node scripts/seed-demo.js --clean',
    target_country_code: 'ID',
    target_cities: ['Jakarta'],
    target_industries: ['Klinik gigi'],
    lead_limit: 50,
    min_score: 60,
    preferred_language: 'id',
  });
  await repositories.campaigns.transition(campaign.id, { from: ['draft'], to: 'active' });

  const makeLead = async (lead, sourceUrl, snippet) =>
    (
      await repositories.leads.createWithSource(
        { campaign_id: campaign.id, country_code: 'ID', city: 'Jakarta', industry: 'Klinik gigi', status: 'new', ...lead },
        {
          source_type: 'manual',
          source_url: sourceUrl,
          external_id: `demo:${sourceUrl}:${Date.now()}:${Math.random()}`,
          raw_data: { title: lead.business_name, snippet, query: 'Klinik gigi Jakarta', classification: { reason: 'Demo record.' } },
        },
      )
    ).lead;

  const weak = await makeLead(
    { business_name: `${PREFIX} Klinik Senyum Lama`, normalized_name: 'demo klinik senyum lama', website_url: 'http://senyumlama.example', website_domain: 'senyumlama.example' },
    'http://senyumlama.example',
    'Klinik gigi keluarga sejak 2009 dengan 3 cabang di Jakarta Timur.',
  );
  const good = await makeLead(
    { business_name: `${PREFIX} Dental Modern`, normalized_name: 'demo dental modern', website_url: 'https://dentalmodern.example', website_domain: 'dentalmodern.example' },
    'https://dentalmodern.example',
    'Klinik gigi estetik dengan booking online.',
  );
  await makeLead(
    { business_name: `${PREFIX} Praktik drg. Instagram`, normalized_name: 'demo praktik drg instagram', website_url: null, website_domain: null },
    'https://instagram.com/demo.praktik',
    'Praktik dokter gigi, reservasi via DM dan WhatsApp.',
  );

  const weakAudit = await repositories.websiteAudits.create({
    lead_id: weak.id,
    url: weak.website_url,
    final_url: 'http://senyumlama.example/',
    strategy: 'mobile',
    is_reachable: true,
    http_status: 200,
    uses_https: false,
    response_time_ms: 2400,
    findings: [
      finding('no_https', 'security', 'high', 'The website is not served over HTTPS', 'Final URL: http://senyumlama.example/'),
      finding('missing_viewport', 'mobile', 'high', 'No mobile viewport is defined', 'No <meta name="viewport"> tag.'),
      finding('no_contact_path', 'conversion', 'high', 'No direct way to contact the business on the homepage', 'No contact form, tel:, mailto: or WhatsApp link found.'),
      finding('slow_server_response', 'performance', 'medium', 'The server responds slowly', 'First byte after 2400 ms (single measurement).'),
      finding('outdated_copyright', 'content', 'medium', 'The footer copyright year is outdated', 'Latest year shown: 2017.'),
    ],
    raw_result: { signals: { title: 'Klinik Senyum Lama', platform: 'wordpress', forms: 0, links: { phone: 0, email: 0, whatsapp: 0 } } },
    error: null,
  });
  const weakAnalysis = await repositories.leadAnalyses.create({
    lead_id: weak.id,
    business_type: 'Dental clinic',
    summary: 'Family dental clinic in East Jakarta operating since 2009 with three branches.',
    verified_facts: [
      { fact: 'Operating since 2009', topic: 'business', source_ref: 'S1', source_url: 'http://senyumlama.example' },
      { fact: 'Has 3 branches in East Jakarta', topic: 'business', source_ref: 'S1', source_url: 'http://senyumlama.example' },
      { fact: 'The website has no HTTPS and no mobile viewport', topic: 'digital_presence', source_ref: 'F1', source_url: 'http://senyumlama.example/', source_kind: 'website_audit' },
    ],
    assumptions: [{ assumption: 'Patients book by phone calls only', basis: 'No contact path on the website', confidence: 'medium' }],
    digital_presence: { website_status: 'basic', website_url: null, website_notes: 'Old WordPress site without HTTPS or mobile layout.', social_profiles: [], other_listings: [], has_online_booking: false, has_online_store: false },
    opportunities: [
      { title: 'Modern mobile-friendly website', description: 'Rebuild the site with HTTPS, mobile layout and clear contact paths.', naty_service: 'business_website', evidence_refs: ['F1', 'F2', 'F3'], priority: 'high' },
      { title: 'Online booking for three branches', description: 'Let patients choose a branch and time online.', naty_service: 'custom_web_application', evidence_refs: ['S1'], priority: 'medium' },
    ],
    recommended_services: ['business_website', 'custom_web_application'],
    source_urls: ['http://senyumlama.example'],
    services_offered: [{ name: 'General dentistry', source_ref: 'S1', source_url: 'http://senyumlama.example' }],
    operational_needs: [{ need: 'Appointment scheduling across branches', basis: 'Three branches', is_assumption: true }],
    data_gaps: ['Current booking process', 'Patient volume per branch'],
    confidence: 'medium',
    model: 'demo',
  });
  await repositories.leadScores.create({
    lead_id: weak.id,
    analysis_id: weakAnalysis.id,
    website_opportunity: 24,
    digital_potential: 19,
    service_fit: 17,
    info_availability: 12,
    buying_potential: 10,
    total_score: 82,
    priority: 'high',
    reasoning: {
      criteria: {
        website_opportunity: { points: 24, max: 25, basis: 'audit', explanation: 'Website audit issues: 3 high, 2 medium, 0 low (weights 6/3/1).', evidence: ['F1', 'F2', 'F3', 'F4', 'F5'] },
        digital_potential: { points: 19, max: 25, basis: 'ai', explanation: 'Three branches need coordinated booking (V2, O2).', evidence: ['V2', 'O2'] },
        service_fit: { points: 17, max: 20, basis: 'ai', explanation: 'Website rebuild and booking app match NATY services (O1, O2).', evidence: ['O1', 'O2'] },
        info_availability: { points: 12, max: 15, basis: 'rule', explanation: 'Found: website (+4), location (+2), services described (+2), contact channel (+3), three or more sources (+1).', evidence: ['website', 'location'] },
        buying_potential: { points: 10, max: 15, basis: 'ai', explanation: 'Established since 2009 with three branches (V1, V2).', evidence: ['V1', 'V2'] },
      },
      confidence: 'medium',
      notes: 'Demo record.',
      min_score: 60,
      qualified: true,
      evidence_checks: { unsupported_points_removed: 0, points_clamped: 0 },
      disclaimer: 'Estimated sales opportunity, not a guarantee of purchasing intent.',
    },
    model: 'demo',
  });
  await repositories.leads.updateScore(weak.id, { latest_score: 82, priority: 'high' });
  await repositories.leads.updateStatus(weak.id, 'qualified');

  await repositories.websiteAudits.create({
    lead_id: good.id,
    url: good.website_url,
    final_url: 'https://dentalmodern.example/',
    strategy: 'mobile',
    is_reachable: true,
    http_status: 200,
    uses_https: true,
    response_time_ms: 180,
    findings: [finding('no_structured_data', 'seo', 'low', 'No structured data for search engines', 'No JSON-LD found.')],
    raw_result: { signals: { title: 'Dental Modern', platform: 'nextjs', forms: 1, links: { phone: 1, email: 1, whatsapp: 2 } } },
    error: null,
  });
  await repositories.leads.updateScore(good.id, { latest_score: 41, priority: 'low' });
  await repositories.leads.updateStatus(good.id, 'analyzed');

  const now = Date.now();
  await repositories.agentRuns.create({
    agent_name: 'lead_finder',
    campaign_id: campaign.id,
    status: 'succeeded',
    input: { queries: ['Klinik gigi Jakarta'] },
    output: { queries_executed: ['Klinik gigi Jakarta'], totals: { leads_created: 3, duplicates: 1, results_seen: 17 } },
    model: 'demo',
    started_at: new Date(now - 3600_000).toISOString(),
    finished_at: new Date(now - 3570_000).toISOString(),
    duration_ms: 30_000,
  });
  await repositories.agentRuns.create({
    agent_name: 'business_researcher',
    campaign_id: campaign.id,
    lead_id: good.id,
    status: 'failed',
    input: { step: 'business_research' },
    error: { code: 'GEMINI_QUOTA_EXHAUSTED', message: 'Demo: Gemini daily quota is used up' },
    started_at: new Date(now - 1800_000).toISOString(),
    finished_at: new Date(now - 1795_000).toISOString(),
    duration_ms: 5000,
  });

  console.log(`Demo data created: campaign ${campaign.id}, leads ${weak.id} (qualified), ${good.id} (analyzed), plus one new lead. Audit ${weakAudit.id}.`);
}

await (process.argv.includes('--clean') ? clean() : seed());
process.exit(0);
