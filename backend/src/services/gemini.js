import { ApiError, GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { AppError } from '../utils/AppError.js';
import { silentLogger } from '../utils/logger.js';

const BLOCKING_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'LANGUAGE',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
]);

// Gemini's responseJsonSchema accepts a subset of JSON Schema: `const` is not
// supported, so it is rewritten as a single-value `enum`. Output is still
// validated against the original Zod schema afterwards.
function adaptSchemaNode(node) {
  if (Array.isArray(node)) return node.map(adaptSchemaNode);
  if (!node || typeof node !== 'object') return node;
  const adapted = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema') continue;
    if (key === 'const') adapted.enum = [value];
    else adapted[key] = adaptSchemaNode(value);
  }
  return adapted;
}

function toJsonSchema(schema) {
  return adaptSchemaNode(z.toJSONSchema(schema, { unrepresentable: 'any' }));
}

// Transient failures move on to the next configured model. Waiting retries
// are left to the caller (see utils/aiRetry.js) so they stay visible.
const FALLBACK_ERROR_CODES = new Set([
  'GEMINI_QUOTA_EXHAUSTED',
  'GEMINI_OVERLOADED',
  'GEMINI_RATE_LIMITED',
  'GEMINI_TIMEOUT',
  'GEMINI_API_ERROR',
  'GEMINI_UNREACHABLE',
]);

function upstreamReason(error) {
  const raw = String(error?.message ?? '');
  const start = raw.indexOf('{');
  if (start !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(start));
      if (parsed?.error?.message) return String(parsed.error.message).slice(0, 300);
    } catch {
      // fall through to the raw message
    }
  }
  return raw.slice(0, 300);
}

// Reads google.rpc RetryInfo / QuotaFailure details from a 429 body.
export function quotaInfo(error) {
  const raw = String(error?.message ?? '');
  const start = raw.indexOf('{');
  if (start === -1) return {};
  try {
    const details = JSON.parse(raw.slice(start))?.error?.details ?? [];
    const retryDelay = details.find((d) => String(d['@type']).endsWith('RetryInfo'))?.retryDelay;
    const violation = details.find((d) => String(d['@type']).endsWith('QuotaFailure'))?.violations?.[0];
    const retryAfterSeconds = retryDelay ? Number.parseFloat(retryDelay) : undefined;
    return {
      retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? Math.ceil(retryAfterSeconds) : undefined,
      quotaId: violation?.quotaId,
      limit: violation?.quotaValue ? Number(violation.quotaValue) : undefined,
    };
  } catch {
    return {};
  }
}

const DAILY_QUOTA_MIN_RETRY_SECONDS = 600;

function summarizeUsage(response) {
  const usage = response.usageMetadata ?? {};
  return {
    inputTokens: usage.promptTokenCount ?? 0,
    outputTokens: usage.candidatesTokenCount ?? 0,
    thinkingTokens: usage.thoughtsTokenCount ?? 0,
    cachedTokens: usage.cachedContentTokenCount ?? 0,
  };
}

export function createGeminiService(config, { client, fetch, logger = silentLogger, now = Date.now } = {}) {
  const settings = config.gemini;
  const allModels = [settings.model, ...settings.fallbackModels.filter((m) => m !== settings.model)].filter(Boolean);
  // Models whose daily quota is used up are skipped until their reset time.
  const exhaustedUntil = new Map();
  const isExhausted = (model) => (exhaustedUntil.get(model) ?? 0) > now();

  const missing = [];
  if (!client && !settings.apiKey) missing.push('GEMINI_API_KEY');
  if (!settings.model) missing.push('GEMINI_MODEL');
  const configured = missing.length === 0;

  const genai =
    client ??
    (settings.apiKey
      ? new GoogleGenAI({
          apiKey: settings.apiKey,
          vertexai: false,
          httpOptions: {
            baseUrl: settings.baseUrl,
            timeout: settings.timeoutMs,
            // The SDK's own retries also repeat timed-out requests (attempts x timeout)
            // without surfacing them, so they are disabled; see FALLBACK_ERROR_CODES.
            retryOptions: { attempts: 1 },
            ...(fetch ? { fetch } : {}),
          },
        })
      : null);

  function requireConfigured() {
    if (!configured) {
      throw new AppError(`Gemini is not configured (missing: ${missing.join(', ')})`, {
        status: 503,
        code: 'SERVICE_NOT_CONFIGURED',
        details: { service: 'Gemini', missing },
      });
    }
  }

  function mapError(error, model = settings.model) {
    if (error instanceof AppError) return error;

    if (error instanceof ApiError) {
      const upstream = { upstreamStatus: error.status };
      const invalidKey = error.status === 400 && /API key not valid/i.test(error.message);
      if (invalidKey || error.status === 401) {
        return new AppError('Gemini API authentication failed - check GEMINI_API_KEY', {
          status: 502, code: 'GEMINI_AUTH_FAILED', details: upstream, cause: error,
        });
      }
      if (error.status === 403) {
        return new AppError('Gemini API key does not have permission for this request', {
          status: 502, code: 'GEMINI_PERMISSION_DENIED', details: upstream, cause: error,
        });
      }
      if (error.status === 404) {
        return new AppError(`Gemini model "${model}" was not found or is not available to this API key`, {
          status: 502, code: 'GEMINI_MODEL_NOT_FOUND', details: upstream, cause: error,
        });
      }
      if (error.status === 429) {
        const quota = quotaInfo(error);
        const quotaDetails = { ...upstream, model, ...quota };
        if (/PerDay/i.test(quota.quotaId ?? '') || (quota.retryAfterSeconds ?? 0) >= DAILY_QUOTA_MIN_RETRY_SECONDS) {
          return new AppError(`Gemini daily quota for "${model}" is used up`, {
            status: 503, code: 'GEMINI_QUOTA_EXHAUSTED', details: quotaDetails, cause: error,
          });
        }
        return new AppError('Gemini rate limit reached - retry later', {
          status: 503, code: 'GEMINI_RATE_LIMITED', details: quotaDetails, cause: error,
        });
      }
      if (error.status === 400) {
        return new AppError('Gemini API rejected the request', {
          status: 502, code: 'GEMINI_BAD_REQUEST', details: { ...upstream, reason: upstreamReason(error) }, cause: error,
        });
      }
      if (error.status === 503) {
        return new AppError(`Gemini model "${model}" is temporarily overloaded - retry later`, {
          status: 503, code: 'GEMINI_OVERLOADED', details: { ...upstream, reason: upstreamReason(error) }, cause: error,
        });
      }
      return new AppError('Gemini API returned an error', {
        status: 502, code: 'GEMINI_API_ERROR', details: { ...upstream, reason: upstreamReason(error) }, cause: error,
      });
    }

    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      return new AppError('Gemini API request timed out', { status: 504, code: 'GEMINI_TIMEOUT', cause: error });
    }
    if (error instanceof TypeError && /fetch failed|network/i.test(error.message)) {
      return new AppError('Unable to reach the Gemini API', { status: 503, code: 'GEMINI_UNREACHABLE', cause: error });
    }
    return new AppError('Unexpected error while calling Gemini', {
      status: 500, code: 'GEMINI_UNKNOWN_ERROR', cause: error,
    });
  }

  async function call(fn, model) {
    try {
      return await fn();
    } catch (error) {
      throw mapError(error, model);
    }
  }

  function buildRequest({ system, prompt, contents, maxOutputTokens, thinkingLevel, jsonSchema }) {
    if (!contents && !prompt) throw AppError.badRequest('Either prompt or contents is required');

    const requestConfig = { maxOutputTokens: maxOutputTokens ?? settings.maxOutputTokens };
    if (system) requestConfig.systemInstruction = system;

    const level = thinkingLevel ?? settings.thinkingLevel;
    if (level) requestConfig.thinkingConfig = { thinkingLevel: level.toUpperCase() };

    if (jsonSchema) {
      requestConfig.responseMimeType = 'application/json';
      requestConfig.responseJsonSchema = jsonSchema;
    }
    return { model: settings.model, contents: contents ?? prompt, config: requestConfig };
  }

  function extractText(response) {
    const blockReason = response.promptFeedback?.blockReason;
    if (blockReason) {
      throw new AppError('Gemini blocked this prompt', {
        status: 422, code: 'GEMINI_BLOCKED', details: { reason: blockReason },
      });
    }
    const candidate = response.candidates?.[0];
    if (!candidate) {
      throw new AppError('Gemini returned no candidates', { status: 502, code: 'GEMINI_EMPTY_RESPONSE' });
    }
    if (candidate.finishReason === 'MAX_TOKENS') {
      throw new AppError('Gemini response was truncated because maxOutputTokens was reached', {
        status: 502, code: 'GEMINI_OUTPUT_TRUNCATED',
      });
    }
    if (BLOCKING_FINISH_REASONS.has(candidate.finishReason)) {
      throw new AppError('Gemini stopped generating for policy reasons', {
        status: 422, code: 'GEMINI_BLOCKED', details: { reason: candidate.finishReason },
      });
    }
    const text = response.text ?? '';
    if (!text.trim()) {
      throw new AppError('Gemini returned an empty response', { status: 502, code: 'GEMINI_EMPTY_RESPONSE' });
    }
    return text;
  }

  function availability() {
    const exhausted = allModels
      .filter(isExhausted)
      .map((model) => ({ model, availableAt: new Date(exhaustedUntil.get(model)).toISOString() }));
    const available = allModels.length > 0 && exhausted.length < allModels.length;
    const nextAvailableAt = available || !exhausted.length ? null : exhausted.map((e) => e.availableAt).sort()[0];
    return { available, exhausted, nextAvailableAt };
  }

  function quotaExhaustedError() {
    const state = availability();
    return new AppError(`Every configured Gemini model has used its daily quota; available again at ${state.nextAvailableAt}`, {
      status: 503,
      code: 'GEMINI_QUOTA_EXHAUSTED',
      details: { exhausted: state.exhausted, availableAt: state.nextAvailableAt },
    });
  }

  // Free-tier capacity is per model, so a failing model falls through to the
  // next configured fallback; models out of daily quota are skipped entirely.
  async function send(request) {
    const started = Date.now();
    const models = allModels.filter((model) => !isExhausted(model));
    if (!models.length) throw quotaExhaustedError();

    for (const [index, model] of models.entries()) {
      try {
        const response = await call(() => genai.models.generateContent({ ...request, model }), model);
        const meta = {
          provider: 'gemini',
          model,
          modelVersion: response.modelVersion ?? null,
          fallbackUsed: model !== settings.model,
          finishReason: response.candidates?.[0]?.finishReason ?? null,
          usage: summarizeUsage(response),
          durationMs: Date.now() - started,
        };
        logger.debug('Gemini request completed', meta);
        return { response, meta };
      } catch (error) {
        if (error.code === 'GEMINI_QUOTA_EXHAUSTED') {
          const seconds = error.details?.retryAfterSeconds ?? 3600;
          exhaustedUntil.set(model, now() + seconds * 1000);
          logger.warn('Gemini model out of daily quota, skipping it until reset', { model, retryAfterSeconds: seconds });
        }
        const next = models[index + 1];
        if (!next || !FALLBACK_ERROR_CODES.has(error.code)) {
          throw error.code === 'GEMINI_QUOTA_EXHAUSTED' && !availability().available ? quotaExhaustedError() : error;
        }
        logger.warn('Gemini model unavailable, trying fallback model', { model, code: error.code, next });
      }
    }
    throw new AppError('No Gemini model configured', { status: 503, code: 'SERVICE_NOT_CONFIGURED' });
  }

  async function generateText({ system, prompt, contents, maxOutputTokens, thinkingLevel } = {}) {
    requireConfigured();
    const { response, meta } = await send(
      buildRequest({ system, prompt, contents, maxOutputTokens, thinkingLevel }),
    );
    return { text: extractText(response), ...meta };
  }

  async function generateStructured({ system, prompt, contents, schema, maxOutputTokens, thinkingLevel } = {}) {
    requireConfigured();
    if (!schema?.safeParse) throw AppError.badRequest('A Zod schema is required for structured output');

    const { response, meta } = await send(
      buildRequest({ system, prompt, contents, maxOutputTokens, thinkingLevel, jsonSchema: toJsonSchema(schema) }),
    );
    const raw = extractText(response);

    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new AppError('Gemini returned output that is not valid JSON', {
        status: 502, code: 'AI_INVALID_OUTPUT',
      });
    }
    const validated = schema.safeParse(json);
    if (!validated.success) {
      throw new AppError('Gemini output did not match the expected schema', {
        status: 502,
        code: 'AI_INVALID_OUTPUT',
        details: validated.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      });
    }
    return { data: validated.data, ...meta };
  }

  async function verifyModel(modelId = settings.model) {
    requireConfigured();
    const info = await call(() => genai.models.get({ model: modelId }), modelId);
    const model = {
      id: info.name?.replace(/^models\//, '') ?? modelId,
      displayName: info.displayName ?? null,
      version: info.version ?? null,
      inputTokenLimit: info.inputTokenLimit ?? null,
      outputTokenLimit: info.outputTokenLimit ?? null,
      thinking: info.thinking ?? null,
    };
    const warnings = [];
    if (model.outputTokenLimit && settings.maxOutputTokens > model.outputTokenLimit) {
      warnings.push(
        `GEMINI_MAX_OUTPUT_TOKENS (${settings.maxOutputTokens}) exceeds the model output limit (${model.outputTokenLimit})`,
      );
    }
    if (info.supportedActions && !info.supportedActions.includes('generateContent')) {
      warnings.push(`Model "${modelId}" does not list generateContent as a supported action`);
    }
    return { model, warnings };
  }

  async function healthCheck() {
    if (!configured) {
      return { provider: 'gemini', configured: false, ok: false, message: `Missing: ${missing.join(', ')}` };
    }
    const started = Date.now();
    try {
      const { model, warnings } = await verifyModel();
      const fallbackModels = await Promise.all(
        settings.fallbackModels.map(async (id) => {
          try {
            await verifyModel(id);
            return { id, ok: true };
          } catch (error) {
            warnings.push(`Fallback model "${id}" could not be verified`);
            return { id, ok: false, code: mapError(error, id).code };
          }
        }),
      );
      const quota = availability();
      for (const { model: id, availableAt } of quota.exhausted) {
        warnings.push(`Daily quota for "${id}" is used up until ${availableAt}`);
      }
      return {
        provider: 'gemini',
        configured: true,
        ok: quota.available,
        latencyMs: Date.now() - started,
        model,
        fallbackModels,
        quota,
        warnings,
        message: quota.available
          ? 'Model verified against the Gemini Models API'
          : `Every configured model is out of daily quota until ${quota.nextAvailableAt}`,
      };
    } catch (error) {
      const appError = mapError(error);
      return {
        provider: 'gemini',
        configured: true,
        ok: false,
        latencyMs: Date.now() - started,
        code: appError.code,
        message: appError.message,
      };
    }
  }

  return {
    provider: 'gemini',
    model: settings.model,
    isConfigured: () => configured,
    availability,
    generateText,
    generateStructured,
    verifyModel,
    healthCheck,
  };
}
