import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../src/config/env.js';

describe('loadConfig', () => {
  it('applies defaults and treats empty strings as unset', () => {
    const config = loadConfig({ NODE_ENV: 'development', GEMINI_API_KEY: '', GEMINI_MODEL: '  ' });
    assert.equal(config.port, 4000);
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.gemini.apiKey, undefined);
    assert.equal(config.gemini.model, undefined);
    assert.equal(config.gemini.thinkingLevel, undefined);
    assert.equal(config.gemini.baseUrl, 'https://generativelanguage.googleapis.com');
    assert.deepEqual(config.corsAllowedOrigins, ['http://localhost:3000']);
  });

  it('ignores SDK base URL variables inherited from the shell', () => {
    const config = loadConfig({ GOOGLE_GEMINI_BASE_URL: 'http://localhost:9999' });
    assert.equal(config.gemini.baseUrl, 'https://generativelanguage.googleapis.com');
  });

  it('parses origins, trust proxy, numeric settings and thinking level', () => {
    const config = loadConfig({
      CORS_ALLOWED_ORIGINS: 'https://a.example, https://b.example',
      TRUST_PROXY: '1',
      PORT: '5000',
      HOST: '0.0.0.0',
      GEMINI_THINKING_LEVEL: 'HIGH',
    });
    assert.equal(config.host, '0.0.0.0');
    assert.deepEqual(config.corsAllowedOrigins, ['https://a.example', 'https://b.example']);
    assert.equal(config.trustProxy, 1);
    assert.equal(config.port, 5000);
    assert.equal(config.gemini.thinkingLevel, 'high');
  });

  it('rejects invalid values', () => {
    assert.throws(() => loadConfig({ GEMINI_THINKING_LEVEL: 'extreme' }), ConfigError);
    assert.throws(() => loadConfig({ INTERNAL_API_KEY: 'too-short' }), ConfigError);
    assert.throws(() => loadConfig({ SUPABASE_URL: 'not a url' }), ConfigError);
  });

  it('accepts only privileged Supabase keys', () => {
    const jwt = (payload) =>
      `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
    const keyIssue = (key) => {
      try {
        loadConfig({ SUPABASE_SERVICE_ROLE_KEY: key });
        return null;
      } catch (error) {
        return error.issues.find((issue) => issue.path[0] === 'SUPABASE_SERVICE_ROLE_KEY')?.message ?? null;
      }
    };
    assert.match(keyIssue('sb_publishable_abc123'), /publishable/);
    assert.match(keyIssue(jwt({ role: 'anon' })), /role "anon"/);
    assert.equal(keyIssue(jwt({ role: 'service_role' })), null);
    assert.equal(keyIssue('sb_secret_abc123'), null);
  });

  it('rejects Supabase keys pasted into other provider slots', () => {
    assert.throws(() => loadConfig({ GOOGLE_PLACES_API_KEY: 'sb_publishable_abc123' }), (error) => {
      assert.ok(error.issues.some((issue) => issue.path[0] === 'GOOGLE_PLACES_API_KEY'));
      return true;
    });
  });

  it('requires credentials in production', () => {
    try {
      loadConfig({ NODE_ENV: 'production' });
      assert.fail('expected ConfigError');
    } catch (error) {
      assert.ok(error instanceof ConfigError);
      const paths = error.issues.map((issue) => issue.path[0]);
      for (const key of ['INTERNAL_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY', 'GEMINI_MODEL']) {
        assert.ok(paths.includes(key), `${key} should be required`);
      }
    }
  });
});
