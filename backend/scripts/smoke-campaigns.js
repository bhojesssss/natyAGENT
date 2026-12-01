// Live end-to-end check of the Campaign API against the configured Supabase
// database. Creates "[smoke-test]" campaigns and deletes them afterwards.
// Run only against a development database.
import { createApp } from '../src/createApp.js';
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
  console.error('Refusing to run smoke tests with NODE_ENV=production');
  process.exit(1);
}
if (!config.internalApiKey) {
  console.error('INTERNAL_API_KEY must be set');
  process.exit(1);
}

const services = createServices(config, silentLogger);
const repositories = createRepositories(services);
const app = createApp({ config, services, repositories, logger: silentLogger });
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/api/campaigns`;

const createdIds = [];
let failures = 0;

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-api-key': config.internalApiKey },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function check(label, condition, info) {
  if (condition) {
    console.log(`PASS ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL ${label}${info === undefined ? '' : ` -> ${JSON.stringify(info)}`}`);
  }
}

try {
  const created = await call('POST', '/', {
    name: '[smoke-test] Dental clinics Jakarta',
    target_country_code: 'id',
    target_cities: ['Jakarta', 'jakarta', 'Bandung'],
    target_industries: ['Dental clinic'],
  });
  const campaign = created.body?.data;
  if (campaign?.id) createdIds.push(campaign.id);
  check('create returns 201 with DB defaults', created.status === 201 && campaign?.status === 'draft' && campaign?.lead_limit === 50, created);
  check('create normalises country and deduplicates cities', campaign?.target_country_code === 'ID' && campaign?.target_cities?.length === 2, campaign);
  check('create sets Indonesian language for ID', campaign?.preferred_language === 'id', campaign);

  const second = await call('POST', '/', { name: '[smoke-test] Cafes Singapore', target_country_code: 'SG', lead_limit: 10 });
  if (second.body?.data?.id) createdIds.push(second.body.data.id);
  check('second campaign defaults to English', second.status === 201 && second.body.data.preferred_language === 'en', second);

  const fetched = await call('GET', `/${campaign.id}`);
  check('get by id', fetched.status === 200 && fetched.body.data.id === campaign.id, fetched);

  const listed = await call('GET', '/?country=ID&status=draft&limit=100');
  check('list filters by country and status', listed.status === 200 && listed.body.data.some((c) => c.id === campaign.id) && listed.body.data.every((c) => c.target_country_code === 'ID' && c.status === 'draft'), listed.body?.pagination);
  check('list returns a total count', Number.isInteger(listed.body?.pagination?.total), listed.body?.pagination);

  const beyond = await call('GET', '/?offset=100000');
  check('offset beyond the total returns an empty page', beyond.status === 200 && beyond.body.data.length === 0 && Number.isInteger(beyond.body.pagination.total), beyond);

  const updated = await call('PATCH', `/${campaign.id}`, { min_score: 75, description: 'Smoke test' });
  check('patch updates fields and bumps updated_at', updated.status === 200 && updated.body.data.min_score === 75 && updated.body.data.updated_at > campaign.updated_at, updated);

  const lifecycle = [];
  for (const action of ['activate', 'pause', 'resume', 'complete']) {
    const res = await call('POST', `/${campaign.id}/${action}`);
    lifecycle.push(`${action}:${res.status}:${res.body?.data?.status ?? res.body?.error?.code}`);
  }
  check('status lifecycle draft -> active -> paused -> active -> completed', lifecycle.join(',') === 'activate:200:active,pause:200:paused,resume:200:active,complete:200:completed', lifecycle);

  const invalid = await call('POST', `/${campaign.id}/resume`);
  check('invalid transition returns 409 with current status', invalid.status === 409 && invalid.body.error.details.currentStatus === 'completed', invalid);

  const archived = await call('POST', `/${campaign.id}/archive`);
  const editArchived = await call('PATCH', `/${campaign.id}`, { name: 'Should fail' });
  check('archived campaigns cannot be edited', archived.body?.data?.status === 'archived' && editArchived.status === 409, editArchived);

  const missing = await call('GET', '/00000000-0000-4000-8000-000000000000');
  check('unknown campaign returns 404', missing.status === 404, missing);

  try {
    const bypass = await repositories.campaigns.create({ name: '[smoke-test] bypass', target_country_code: 'ID', lead_limit: 5000 });
    if (bypass?.id) createdIds.push(bypass.id);
    check('database rejects lead_limit above 1000 even without API validation', false, bypass);
  } catch (error) {
    check('database rejects lead_limit above 1000 even without API validation', error.code === 'DB_CHECK_VIOLATION' && error.status === 400, { code: error.code });
  }
} finally {
  if (createdIds.length) {
    const { error } = await services.supabase.getClient().from('campaigns').delete().in('id', createdIds);
    const { count } = await services.supabase
      .getClient()
      .from('campaigns')
      .select('id', { count: 'exact', head: true })
      .in('id', createdIds);
    check(`cleanup removed ${createdIds.length} smoke-test campaign(s)`, !error && count === 0, error ?? { remaining: count });
  }
  server.close();
}

console.log(`\n${failures ? `${failures} check(s) failed` : 'All checks passed'}`);
process.exit(failures ? 1 : 0);
