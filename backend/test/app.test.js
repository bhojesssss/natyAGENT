import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/createApp.js';
import { loadConfig } from '../src/config/env.js';
import { createSupabaseService } from '../src/services/supabase.js';
import { silentLogger } from '../src/utils/logger.js';

const API_KEY = 'test-internal-api-key-0123456789abcdef';

function stubServices({ supabaseOk = true, aiOk = true } = {}) {
  return {
    supabase: { isConfigured: () => true, healthCheck: async () => ({ configured: true, ok: supabaseOk }) },
    ai: { isConfigured: () => true, healthCheck: async () => ({ configured: true, ok: aiOk }) },
    tavily: { isConfigured: () => false, healthCheck: async () => ({ configured: false, ok: false }) },
  };
}

async function startServer(app) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe('HTTP app', () => {
  let server;
  let baseUrl;

  before(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      INTERNAL_API_KEY: API_KEY,
      CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
      RATE_LIMIT_MAX: '10',
    });
    ({ server, baseUrl } = await startServer(
      createApp({ config, services: stubServices({ aiOk: false }), logger: silentLogger, version: '0.1.0' }),
    ));
  });

  after(() => server.close());

  it('serves public liveness with a request id', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-request-id'));
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.version, '0.1.0');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  it('protects the integrations endpoint', async () => {
    const missing = await fetch(`${baseUrl}/api/health/integrations`);
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).error.code, 'UNAUTHORIZED');

    const wrong = await fetch(`${baseUrl}/api/health/integrations`, { headers: { 'x-api-key': 'nope' } });
    assert.equal(wrong.status, 401);
  });

  it('reports degraded integrations with a valid key', async () => {
    const res = await fetch(`${baseUrl}/api/health/integrations`, { headers: { authorization: `Bearer ${API_KEY}` } });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, 'degraded');
    assert.equal(body.supabase.ok, true);
    assert.equal(body.ai.ok, false);
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.code, 'NOT_FOUND');
  });

  it('rejects disallowed CORS origins', async () => {
    const res = await fetch(`${baseUrl}/api/health`, { headers: { origin: 'https://evil.example' } });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, 'CORS_FORBIDDEN');
  });

  it('rate limits the API', async () => {
    let last;
    for (let i = 0; i < 12; i += 1) last = await fetch(`${baseUrl}/api/health`);
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error.code, 'RATE_LIMITED');
  });
});

describe('auth not configured', () => {
  it('fails closed with 503 when INTERNAL_API_KEY is missing', async () => {
    const config = loadConfig({ NODE_ENV: 'test' });
    const { server, baseUrl } = await startServer(
      createApp({ config, services: stubServices(), logger: silentLogger }),
    );
    try {
      const res = await fetch(`${baseUrl}/api/health/integrations`, { headers: { 'x-api-key': API_KEY } });
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error.code, 'AUTH_NOT_CONFIGURED');
    } finally {
      server.close();
    }
  });
});

describe('createSupabaseService', () => {
  // `select` is awaitable (table checks) and chainable with `limit` (column checks).
  function fakeSupabase(resultFor, columnResultFor = () => ({ error: null })) {
    return {
      from: (table) => ({
        select: () => ({
          limit: async () => columnResultFor(table),
          then: (resolve, reject) => Promise.resolve(resultFor(table)).then(resolve, reject),
        }),
      }),
    };
  }

  it('reports not configured without credentials', async () => {
    const service = createSupabaseService(loadConfig({}));
    assert.equal(service.isConfigured(), false);
    assert.equal((await service.healthCheck()).ok, false);
    assert.throws(() => service.getClient(), { code: 'SERVICE_NOT_CONFIGURED' });
  });

  it('detects missing tables', async () => {
    const service = createSupabaseService(loadConfig({}), {
      client: fakeSupabase((table) =>
        table === 'leads' ? { error: { code: 'PGRST205', message: 'missing' } } : { count: 0, error: null },
      ),
    });
    const health = await service.healthCheck();
    assert.equal(health.ok, false);
    assert.deepEqual(health.missingTables, ['leads']);
  });

  it('passes when every table exists', async () => {
    const service = createSupabaseService(loadConfig({}), {
      client: fakeSupabase(() => ({ count: 3, error: null })),
    });
    const health = await service.healthCheck();
    assert.equal(health.ok, true);
    assert.equal(health.schemaApplied, true);
  });

  it('reports migrations whose columns are missing', async () => {
    const service = createSupabaseService(loadConfig({}), {
      client: fakeSupabase(
        () => ({ count: 0, error: null }),
        (table) => (table === 'lead_analyses' ? { error: { code: '42703', message: 'column lead_analyses.data_gaps does not exist' } } : { error: null }),
      ),
    });
    const health = await service.healthCheck();
    assert.equal(health.ok, false);
    assert.deepEqual(health.pendingMigrations, ['20261121020000_lead_analyses_research_details.sql']);
    assert.match(health.message, /migrations are pending/);
  });

  it('reports query failures without throwing', async () => {
    const service = createSupabaseService(loadConfig({}), {
      client: fakeSupabase(() => ({ error: { code: '', message: 'fetch failed' } })),
    });
    const health = await service.healthCheck();
    assert.equal(health.ok, false);
    assert.match(health.message, /Supabase query failed/);
  });
});
