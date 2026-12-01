import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { ApiError } from '@google/genai';
import { createBusinessResearcher } from '../src/agents/business-researcher/index.js';
import { createLeadFinder } from '../src/agents/lead-finder/index.js';
import { loadConfig } from '../src/config/env.js';
import { createGeminiService, quotaInfo } from '../src/services/gemini.js';
import { assertAiAvailable } from '../src/utils/aiRetry.js';
import { AppError } from '../src/utils/AppError.js';

// Shape of a real Gemini free-tier daily quota response (2026-11-21).
const dailyQuotaError = (model, retryDelay = '60661s') =>
  new ApiError({
    status: 429,
    message: JSON.stringify({
      error: {
        code: 429,
        message: `Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, model: ${model}`,
        status: 'RESOURCE_EXHAUSTED',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }],
          },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
        ],
      },
    }),
  });

const perMinuteError = () =>
  new ApiError({
    status: 429,
    message: JSON.stringify({
      error: {
        code: 429,
        details: [
          { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', quotaValue: '10' }] },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '23s' },
        ],
      },
    }),
  });

const ok = (text = 'ok') => ({ text, candidates: [{ finishReason: 'STOP' }], usageMetadata: {} });

function client(outcomes) {
  const calls = [];
  return {
    calls,
    models: {
      async generateContent({ model }) {
        calls.push(model);
        const outcome = typeof outcomes[model] === 'function' ? outcomes[model]() : outcomes[model];
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
      async get({ model }) {
        return { name: `models/${model}`, supportedActions: ['generateContent'] };
      },
    },
  };
}

const config = loadConfig({ GEMINI_MODEL: 'gemini-3.8-flash', GEMINI_FALLBACK_MODELS: 'gemini-3.5-flash-lite' });

describe('Gemini daily quota handling', () => {
  it('parses quota details from a 429 body', () => {
    assert.deepEqual(quotaInfo(dailyQuotaError('gemini-3.8-flash')), {
      retryAfterSeconds: 60661,
      quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
      limit: 20,
    });
    assert.deepEqual(quotaInfo(new Error('plain')), {});
  });

  it('distinguishes per-minute limits from an exhausted daily quota', async () => {
    const solo = loadConfig({ GEMINI_MODEL: 'gemini-3.8-flash' });
    await assert.rejects(createGeminiService(solo, { client: client({ 'gemini-3.8-flash': perMinuteError() }) }).generateText({ prompt: 'x' }), (error) => {
      assert.equal(error.code, 'GEMINI_RATE_LIMITED');
      assert.equal(error.details.retryAfterSeconds, 23);
      return true;
    });
    await assert.rejects(createGeminiService(solo, { client: client({ 'gemini-3.8-flash': dailyQuotaError('gemini-3.8-flash') }) }).generateText({ prompt: 'x' }), {
      code: 'GEMINI_QUOTA_EXHAUSTED',
    });
  });

  it('skips a model with no daily quota left until its reset time', async () => {
    let clock = 1_000_000;
    const fake = client({ 'gemini-3.8-flash': dailyQuotaError('gemini-3.8-flash', '3600s'), 'gemini-3.5-flash-lite': ok('lite') });
    const service = createGeminiService(config, { client: fake, now: () => clock });

    const first = await service.generateText({ prompt: 'x' });
    assert.equal(first.model, 'gemini-3.5-flash-lite');
    assert.equal(first.fallbackUsed, true);
    await service.generateText({ prompt: 'x' });
    assert.deepEqual(fake.calls, ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'], 'exhausted model is not called again');

    const health = await service.healthCheck();
    assert.equal(health.ok, true);
    assert.equal(health.quota.exhausted[0].model, 'gemini-3.8-flash');
    assert.match(health.warnings.join(' '), /Daily quota for "gemini-3.8-flash"/);

    clock += 3600 * 1000 + 1;
    await service.generateText({ prompt: 'x' }).catch(() => {});
    assert.equal(fake.calls.at(-2), 'gemini-3.8-flash', 'retried after the reset time');
  });

  it('fails fast without network calls once every model is exhausted', async () => {
    const fake = client({ 'gemini-3.8-flash': dailyQuotaError('gemini-3.8-flash'), 'gemini-3.5-flash-lite': dailyQuotaError('gemini-3.5-flash-lite', '50000s') });
    const service = createGeminiService(config, { client: fake });

    await assert.rejects(service.generateText({ prompt: 'x' }), (error) => {
      assert.equal(error.code, 'GEMINI_QUOTA_EXHAUSTED');
      assert.equal(error.details.exhausted.length, 2);
      assert.ok(error.details.availableAt);
      return true;
    });
    const callsBefore = fake.calls.length;
    await assert.rejects(service.generateText({ prompt: 'x' }), { code: 'GEMINI_QUOTA_EXHAUSTED' });
    assert.equal(fake.calls.length, callsBefore);
    assert.equal(service.availability().available, false);
    assert.equal((await service.healthCheck()).ok, false);
    assert.throws(() => assertAiAvailable(service), { code: 'GEMINI_QUOTA_EXHAUSTED' });
  });
});

describe('agents stop when the AI quota is gone', () => {
  const exhaustedAi = (afterCalls = 0) => {
    let calls = 0;
    return {
      calls: () => calls,
      isConfigured: () => true,
      availability: () => ({ available: calls < afterCalls || afterCalls === Infinity, exhausted: [], nextAvailableAt: '2026-11-22T08:00:00.000Z' }),
      async generateStructured() {
        calls += 1;
        throw new AppError('quota', { code: 'GEMINI_QUOTA_EXHAUSTED', status: 503 });
      },
    };
  };

  it('Lead Finder stops searching instead of spending more credits', async () => {
    const searches = [];
    const tavily = {
      async search({ query }) {
        searches.push(query);
        return { credits: 1, results: [{ title: 'Alpha Dental', url: 'https://alpha.co.id', domain: 'alpha.co.id', snippet: '', score: 1 }] };
      },
    };
    const leads = { countByCampaign: async () => 0 };
    const finder = createLeadFinder({ tavily, ai: exhaustedAi(Infinity), leads, aiRetryDelaysMs: [], sleep: async () => {} });
    await assert.rejects(
      finder.run({
        campaign: { id: randomUUID(), lead_limit: 10, target_country_code: 'ID', target_cities: [], target_industries: ['x'] },
        queries: ['q1', 'q2', 'q3'].map((text) => ({ text, industry: 'x', city: null })),
      }),
      (error) => {
        assert.equal(error.code, 'DISCOVERY_FAILED');
        assert.equal(error.partialOutput.stopped_reason, 'ai_quota_exhausted');
        return true;
      },
    );
    assert.deepEqual(searches, ['q1'], 'only one search credit spent');
  });

  it('Business Researcher refuses before spending a search credit', async () => {
    let searched = false;
    const researcher = createBusinessResearcher({
      ai: exhaustedAi(0),
      tavily: { isConfigured: () => true, search: async () => { searched = true; } },
      leads: { findById: async () => ({ id: 'x', sources: [] }) },
      audits: { latestByLead: async () => null },
      analyses: { create: async () => ({}) },
    });
    await assert.rejects(researcher.research({ lead: { id: 'x', sources: [] } }), { code: 'GEMINI_QUOTA_EXHAUSTED' });
    assert.equal(searched, false);
  });
});
