import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '@google/genai';
import { z } from 'zod';
import { loadConfig } from '../src/config/env.js';
import { createGeminiService } from '../src/services/gemini.js';

const baseConfig = loadConfig({ GEMINI_MODEL: 'gemini-3.8-flash' });

function fakeClient({ response, error, model } = {}) {
  const calls = [];
  return {
    calls,
    models: {
      async generateContent(request) {
        calls.push(request);
        if (error) throw error;
        return response;
      },
      async get({ model: id }) {
        if (error) throw error;
        return model ?? {
          name: `models/${id}`,
          displayName: 'Gemini Test',
          inputTokenLimit: 1048576,
          outputTokenLimit: 65536,
          supportedActions: ['generateContent', 'countTokens'],
          thinking: true,
        };
      },
    },
  };
}

const textResponse = (text, { finishReason = 'STOP', ...overrides } = {}) => ({
  text,
  modelVersion: 'gemini-3.8-flash',
  candidates: [{ finishReason, content: { role: 'model', parts: [{ text }] } }],
  usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, thoughtsTokenCount: 30 },
  ...overrides,
});

describe('createGeminiService', () => {
  it('reports missing configuration without throwing at construction', async () => {
    const service = createGeminiService(loadConfig({}));
    assert.equal(service.isConfigured(), false);
    const health = await service.healthCheck();
    assert.equal(health.configured, false);
    assert.equal(health.provider, 'gemini');
    assert.match(health.message, /GEMINI_API_KEY/);
    assert.match(health.message, /GEMINI_MODEL/);
    await assert.rejects(service.generateText({ prompt: 'hi' }), { code: 'SERVICE_NOT_CONFIGURED' });
  });

  it('constructs a real SDK client from config without network calls', () => {
    const config = loadConfig({ GEMINI_API_KEY: 'dummy-key-for-construction', GEMINI_MODEL: 'gemini-3.8-flash' });
    const service = createGeminiService(config);
    assert.equal(service.isConfigured(), true);
  });

  it('sends model, system instruction, token limit and thinking level', async () => {
    const config = loadConfig({ GEMINI_MODEL: 'gemini-3.8-flash', GEMINI_THINKING_LEVEL: 'medium' });
    const client = fakeClient({ response: textResponse('halo') });
    const result = await createGeminiService(config, { client }).generateText({ system: 'sys', prompt: 'hi' });

    assert.equal(result.text, 'halo');
    assert.equal(result.provider, 'gemini');
    assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 6, thinkingTokens: 30, cachedTokens: 0 });
    const request = client.calls[0];
    assert.equal(request.model, 'gemini-3.8-flash');
    assert.equal(request.contents, 'hi');
    assert.equal(request.config.systemInstruction, 'sys');
    assert.equal(request.config.maxOutputTokens, 16000);
    assert.deepEqual(request.config.thinkingConfig, { thinkingLevel: 'MEDIUM' });
    assert.equal('temperature' in request.config, false);
  });

  it('omits thinking config when no level is set', async () => {
    const client = fakeClient({ response: textResponse('ok') });
    await createGeminiService(baseConfig, { client }).generateText({ prompt: 'hi' });
    assert.equal('thinkingConfig' in client.calls[0].config, false);
  });

  it('returns validated structured output and sends a JSON schema', async () => {
    const schema = z.object({ status: z.literal('ok'), score: z.number().int().min(0).max(100) });
    const client = fakeClient({ response: textResponse('{"status":"ok","score":72}') });
    const result = await createGeminiService(baseConfig, { client }).generateStructured({ prompt: 'score', schema });

    assert.deepEqual(result.data, { status: 'ok', score: 72 });
    const { config } = client.calls[0];
    assert.equal(config.responseMimeType, 'application/json');
    assert.equal(config.responseJsonSchema.type, 'object');
    assert.deepEqual(config.responseJsonSchema.required, ['status', 'score']);
    assert.equal('$schema' in config.responseJsonSchema, false);
  });

  it('rejects structured output that fails schema validation', async () => {
    const schema = z.object({ score: z.number().int().max(100) });
    const client = fakeClient({ response: textResponse('{"score":250}') });
    await assert.rejects(
      createGeminiService(baseConfig, { client }).generateStructured({ prompt: 'x', schema }),
      { code: 'AI_INVALID_OUTPUT' },
    );
  });

  it('rejects non-JSON structured output', async () => {
    const client = fakeClient({ response: textResponse('not json') });
    await assert.rejects(
      createGeminiService(baseConfig, { client }).generateStructured({ prompt: 'x', schema: z.object({ a: z.string() }) }),
      { code: 'AI_INVALID_OUTPUT' },
    );
  });

  it('surfaces truncation, blocks and empty responses as explicit errors', async () => {
    const cases = [
      [textResponse('{"a":', { finishReason: 'MAX_TOKENS' }), 'GEMINI_OUTPUT_TRUNCATED'],
      [textResponse('', { finishReason: 'SAFETY' }), 'GEMINI_BLOCKED'],
      [{ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, candidates: [] }, 'GEMINI_BLOCKED'],
      [{ candidates: [] }, 'GEMINI_EMPTY_RESPONSE'],
      [textResponse('   '), 'GEMINI_EMPTY_RESPONSE'],
    ];
    for (const [response, code] of cases) {
      const service = createGeminiService(baseConfig, { client: fakeClient({ response }) });
      await assert.rejects(service.generateText({ prompt: 'x' }), { code });
    }
  });

  it('maps SDK and network errors to application errors', async () => {
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    const cases = [
      [new ApiError({ status: 400, message: 'API key not valid. Please pass a valid API key.' }), 'GEMINI_AUTH_FAILED'],
      [new ApiError({ status: 403, message: 'forbidden' }), 'GEMINI_PERMISSION_DENIED'],
      [new ApiError({ status: 404, message: 'models/x is not found' }), 'GEMINI_MODEL_NOT_FOUND'],
      [new ApiError({ status: 429, message: 'RESOURCE_EXHAUSTED' }), 'GEMINI_RATE_LIMITED'],
      [new ApiError({ status: 400, message: 'schema too complex' }), 'GEMINI_BAD_REQUEST'],
      [new ApiError({ status: 503, message: 'overloaded' }), 'GEMINI_OVERLOADED'],
      [new ApiError({ status: 500, message: 'internal' }), 'GEMINI_API_ERROR'],
      [abort, 'GEMINI_TIMEOUT'],
      [new TypeError('fetch failed'), 'GEMINI_UNREACHABLE'],
    ];
    for (const [error, code] of cases) {
      const service = createGeminiService(baseConfig, { client: fakeClient({ error }) });
      await assert.rejects(service.generateText({ prompt: 'x' }), { code });
      const health = await service.healthCheck();
      assert.equal(health.ok, false);
      assert.equal(health.code, code);
    }
  });

  it('verifies the model and warns when the output limit is too low', async () => {
    const config = loadConfig({ GEMINI_MODEL: 'gemini-3.5-flash-lite', GEMINI_MAX_OUTPUT_TOKENS: '64000' });
    const client = fakeClient({
      model: { name: 'models/gemini-3.5-flash-lite', outputTokenLimit: 32768, supportedActions: ['generateContent'] },
    });
    const health = await createGeminiService(config, { client }).healthCheck();
    assert.equal(health.ok, true);
    assert.equal(health.model.id, 'gemini-3.5-flash-lite');
    assert.equal(health.warnings.length, 1);
  });
});

describe('fallback models', () => {
  const config = loadConfig({ GEMINI_MODEL: 'gemini-3.8-flash', GEMINI_FALLBACK_MODELS: 'gemini-3.5-flash-lite, gemini-3.6-flash' });

  function sequenceClient(outcomes) {
    const calls = [];
    return {
      calls,
      models: {
        async generateContent(request) {
          calls.push(request.model);
          const outcome = outcomes[request.model];
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
        async get({ model }) {
          if (outcomes[`get:${model}`] instanceof Error) throw outcomes[`get:${model}`];
          return { name: `models/${model}`, outputTokenLimit: 65536, supportedActions: ['generateContent'] };
        },
      },
    };
  }

  it('parses the fallback list', () => {
    assert.deepEqual(config.gemini.fallbackModels, ['gemini-3.5-flash-lite', 'gemini-3.6-flash']);
    assert.deepEqual(loadConfig({}).gemini.fallbackModels, []);
  });

  it('falls back when the primary model is overloaded or rate limited', async () => {
    const client = sequenceClient({
      'gemini-3.8-flash': new ApiError({ status: 503, message: 'high demand' }),
      'gemini-3.5-flash-lite': new ApiError({ status: 429, message: 'quota' }),
      'gemini-3.6-flash': textResponse('ok'),
    });
    const result = await createGeminiService(config, { client }).generateText({ prompt: 'x' });
    assert.equal(result.text, 'ok');
    assert.equal(result.model, 'gemini-3.6-flash');
    assert.equal(result.fallbackUsed, true);
    assert.deepEqual(client.calls, ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash']);
  });

  it('falls back when the primary model times out or returns a server error', async () => {
    const timeout = new Error('This operation was aborted');
    timeout.name = 'AbortError';
    const client = sequenceClient({
      'gemini-3.8-flash': timeout,
      'gemini-3.5-flash-lite': new ApiError({ status: 500, message: 'internal' }),
      'gemini-3.6-flash': textResponse('ok'),
    });
    const result = await createGeminiService(config, { client }).generateText({ prompt: 'x' });
    assert.equal(result.model, 'gemini-3.6-flash');
    assert.deepEqual(client.calls, ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash']);
  });

  it('does not fall back on errors a different model would not fix', async () => {
    const client = sequenceClient({
      'gemini-3.8-flash': new ApiError({ status: 400, message: 'bad schema' }),
      'gemini-3.5-flash-lite': textResponse('ok'),
    });
    await assert.rejects(createGeminiService(config, { client }).generateText({ prompt: 'x' }), { code: 'GEMINI_BAD_REQUEST' });
    assert.deepEqual(client.calls, ['gemini-3.8-flash']);
  });

  it('throws the last error when every model is unavailable', async () => {
    const overloaded = () => new ApiError({ status: 503, message: '{"error":{"code":503,"message":"This model is currently experiencing high demand."}}' });
    const client = sequenceClient({
      'gemini-3.8-flash': overloaded(),
      'gemini-3.5-flash-lite': overloaded(),
      'gemini-3.6-flash': overloaded(),
    });
    await assert.rejects(createGeminiService(config, { client }).generateText({ prompt: 'x' }), (error) => {
      assert.equal(error.code, 'GEMINI_OVERLOADED');
      assert.match(error.message, /gemini-3\.6-flash/);
      assert.equal(error.details.reason, 'This model is currently experiencing high demand.');
      return true;
    });
  });

  it('reports a primary-only result without marking fallback', async () => {
    const client = sequenceClient({ 'gemini-3.8-flash': textResponse('ok') });
    const result = await createGeminiService(config, { client }).generateText({ prompt: 'x' });
    assert.equal(result.fallbackUsed, false);
    assert.equal(result.model, 'gemini-3.8-flash');
  });

  it('verifies fallback models in the health check', async () => {
    const client = sequenceClient({ 'get:gemini-3.6-flash': new ApiError({ status: 404, message: 'not found' }) });
    const health = await createGeminiService(config, { client }).healthCheck();
    assert.equal(health.ok, true);
    assert.deepEqual(health.fallbackModels, [
      { id: 'gemini-3.5-flash-lite', ok: true },
      { id: 'gemini-3.6-flash', ok: false, code: 'GEMINI_MODEL_NOT_FOUND' },
    ]);
    assert.equal(health.warnings.length, 1);
  });
});

describe('createGeminiService with the real SDK (fake fetch)', () => {
  const config = loadConfig({ GEMINI_API_KEY: 'dummy-key-123', GEMINI_MODEL: 'gemini-3.8-flash', GEMINI_MAX_RETRIES: '0' });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('sends the key in a header and a Gemini-compatible JSON schema', async () => {
    const captured = [];
    const fetch = async (url, init) => {
      captured.push({ url: String(url), headers: new Headers(init.headers), body: init.body ? JSON.parse(init.body) : null });
      return json(200, {
        candidates: [{ content: { role: 'model', parts: [{ text: '{"status":"ok","tier":"high"}' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8 },
      });
    };
    const schema = z.object({ status: z.literal('ok'), tier: z.enum(['high', 'low']) });
    const result = await createGeminiService(config, { fetch }).generateStructured({ system: 'sys', prompt: 'hi', schema });

    assert.deepEqual(result.data, { status: 'ok', tier: 'high' });
    const [request] = captured;
    assert.match(request.url, /^https:\/\/generativelanguage\.googleapis\.com\/.+\/models\/gemini-3\.8-flash:generateContent$/);
    assert.equal(request.url.includes('dummy-key-123'), false);
    assert.equal(request.headers.get('x-goog-api-key'), 'dummy-key-123');
    assert.deepEqual(request.body.systemInstruction.parts, [{ text: 'sys' }]);
    const sent = request.body.generationConfig.responseJsonSchema;
    assert.deepEqual(sent.properties.status, { type: 'string', enum: ['ok'] });
    assert.equal(JSON.stringify(sent).includes('"const"'), false);
  });

  it('maps HTTP errors returned by the API', async () => {
    const cases = [
      [400, 'API key not valid. Please pass a valid API key.', 'GEMINI_AUTH_FAILED'],
      [404, 'models/gemini-x is not found', 'GEMINI_MODEL_NOT_FOUND'],
      [429, 'Resource has been exhausted', 'GEMINI_RATE_LIMITED'],
    ];
    for (const [status, message, code] of cases) {
      const fetch = async () => json(status, { error: { code: status, message } });
      await assert.rejects(createGeminiService(config, { fetch }).generateText({ prompt: 'x' }), { code });
    }
  });

  it('times out hung requests', async () => {
    const fast = { ...config, gemini: { ...config.gemini, timeoutMs: 100 } };
    const fetch = (_url, init) =>
      new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    const keepAlive = setInterval(() => {}, 1000);
    try {
      await assert.rejects(createGeminiService(fast, { fetch }).generateText({ prompt: 'x' }), { code: 'GEMINI_TIMEOUT' });
    } finally {
      clearInterval(keepAlive);
    }
  });

  it('switches to the fallback model on 503 without retrying the overloaded model', async () => {
    const withFallback = loadConfig({
      GEMINI_API_KEY: 'dummy-key-123',
      GEMINI_MODEL: 'gemini-3.8-flash',
      GEMINI_FALLBACK_MODELS: 'gemini-3.5-flash-lite',
      GEMINI_MAX_RETRIES: '2',
    });
    const hits = [];
    const fetch = async (url) => {
      const model = String(url).match(/models\/([^:]+):generateContent/)[1];
      hits.push(model);
      if (model === 'gemini-3.8-flash') {
        return json(503, { error: { code: 503, message: 'This model is currently experiencing high demand.' } });
      }
      return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] });
    };
    const started = Date.now();
    const result = await createGeminiService(withFallback, { fetch }).generateText({ prompt: 'x' });
    assert.equal(result.model, 'gemini-3.5-flash-lite');
    assert.deepEqual(hits, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    assert.ok(Date.now() - started < 1000, 'fallback should not wait for retry backoff');
  });

  it('reports network failures', async () => {
    const fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await assert.rejects(createGeminiService(config, { fetch }).generateText({ prompt: 'x' }), { code: 'GEMINI_UNREACHABLE' });
  });
});
