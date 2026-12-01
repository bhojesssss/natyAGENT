import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url));

const emptyToUndefined = (value) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());

const intWithDefault = (fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).default(fallback));

const booleanFlag = (fallback) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? emptyToUndefined(value)?.toLowerCase() : value),
    z.enum(['true', 'false']).default(fallback),
  );
const optionalEmail = z.preprocess(emptyToUndefined, z.email().optional());

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'];

// The backend needs a privileged key. Publishable/anon keys pass RLS-filtered
// reads silently (empty results), so they are rejected up front.
function supabaseKeyProblem(key) {
  if (!key) return null;
  if (key.startsWith('sb_publishable_')) {
    return 'This is a publishable (public) key. Use a secret key (sb_secret_...) or the legacy service_role key';
  }
  if (key.startsWith('sb_secret_')) return null;
  const parts = key.split('.');
  if (parts.length === 3 && key.startsWith('eyJ')) {
    try {
      const { role } = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (role !== 'service_role') {
        return `This JWT is for role "${role ?? 'unknown'}". Use the service_role key or a secret key (sb_secret_...)`;
      }
    } catch {
      return 'Unable to decode this key as a Supabase JWT';
    }
  }
  return null;
}

const envSchema = z
  .object({
    NODE_ENV: z.preprocess(
      emptyToUndefined,
      z.enum(['development', 'test', 'production']).default('development'),
    ),
    PORT: intWithDefault(4000, { min: 1, max: 65535 }),
    HOST: z.preprocess(emptyToUndefined, z.string().trim().min(1).default('127.0.0.1')),
    LOG_LEVEL: z.preprocess(
      emptyToUndefined,
      z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    ),
    TRUST_PROXY: z.preprocess(emptyToUndefined, z.string().default('false')),
    CORS_ALLOWED_ORIGINS: z.preprocess(emptyToUndefined, z.string().default('http://localhost:3000')),
    RATE_LIMIT_WINDOW_MS: intWithDefault(60_000, { min: 1000 }),
    RATE_LIMIT_MAX: intWithDefault(120, { min: 1 }),

    INTERNAL_API_KEY: z.preprocess(
      emptyToUndefined,
      z.string().min(32, 'INTERNAL_API_KEY must be at least 32 characters').optional(),
    ),

    SUPABASE_URL: optionalUrl,
    SUPABASE_SERVICE_ROLE_KEY: optionalString,

    GEMINI_API_KEY: optionalString,
    GEMINI_API_BASE_URL: z.preprocess(
      emptyToUndefined,
      z.url().default('https://generativelanguage.googleapis.com'),
    ),
    GEMINI_MODEL: optionalString,
    GEMINI_FALLBACK_MODELS: z.preprocess(emptyToUndefined, z.string().default('')),
    GEMINI_THINKING_LEVEL: z.preprocess(
      (value) => (typeof value === 'string' ? emptyToUndefined(value)?.toLowerCase() : value),
      z.enum(THINKING_LEVELS).optional(),
    ),
    GEMINI_MAX_OUTPUT_TOKENS: intWithDefault(16000, { min: 256, max: 131072 }),
    GEMINI_TIMEOUT_MS: intWithDefault(90_000, { min: 5000 }),
    AI_MODE: z.preprocess(
      (value) => (typeof value === 'string' ? emptyToUndefined(value)?.toLowerCase() : value),
      z.enum(['off', 'assist', 'full']).default('assist'),
    ),
    AI_ASSIST_MIN_SCORE: intWithDefault(50, { min: 0, max: 100 }),

    GOOGLE_PLACES_API_KEY: optionalString,
    GEOAPIFY_API_KEY: optionalString,
    GEOAPIFY_API_BASE_URL: z.preprocess(emptyToUndefined, z.url().default('https://api.geoapify.com')),
    GEOAPIFY_TIMEOUT_MS: intWithDefault(20_000, { min: 1000 }),
    GEOAPIFY_MAX_RETRIES: intWithDefault(2, { min: 0, max: 5 }),
    GEOAPIFY_RESULTS_PER_QUERY: intWithDefault(50, { min: 1, max: 500 }),
    TAVILY_API_KEY: optionalString,
    TAVILY_API_BASE_URL: z.preprocess(emptyToUndefined, z.url().default('https://api.tavily.com')),
    TAVILY_SEARCH_DEPTH: z.preprocess(
      emptyToUndefined,
      z.enum(['basic', 'advanced', 'fast', 'ultra-fast']).default('basic'),
    ),
    TAVILY_TIMEOUT_MS: intWithDefault(30_000, { min: 1000 }),
    TAVILY_MAX_RETRIES: intWithDefault(2, { min: 0, max: 5 }),
    PAGESPEED_API_KEY: optionalString,
    PAGESPEED_API_BASE_URL: z.preprocess(
      emptyToUndefined,
      z.url().default('https://www.googleapis.com/pagespeedonline/v5/runPagespeed'),
    ),
    PAGESPEED_TIMEOUT_MS: intWithDefault(90_000, { min: 5000 }),

    WEB_FETCH_TIMEOUT_MS: intWithDefault(15_000, { min: 1000, max: 60_000 }),
    WEB_FETCH_MAX_BYTES: intWithDefault(2_000_000, { min: 10_000, max: 10_000_000 }),

    RESEARCH_WEB_SEARCH: z.preprocess(
      (value) => (typeof value === 'string' ? emptyToUndefined(value)?.toLowerCase() : value),
      z.enum(['true', 'false']).default('true'),
    ),
    RESEARCH_SEARCH_RESULTS: intWithDefault(8, { min: 1, max: 20 }),

    OUTREACH_SENDER_NAME: z.preprocess(emptyToUndefined, z.string().max(80).default('Tim NATY')),
    OUTREACH_SENDER_TITLE: z.preprocess(emptyToUndefined, z.string().max(80).optional()),
    OUTREACH_COMPANY_ADDRESS: z.preprocess(emptyToUndefined, z.string().max(300).optional()),
    OUTREACH_SENDING_ENABLED: booleanFlag('false'),
    OUTREACH_FROM_EMAIL: optionalEmail,
    OUTREACH_REPLY_TO: optionalEmail,
    OUTREACH_DAILY_SEND_LIMIT: intWithDefault(20, { min: 1, max: 500 }),
    OUTREACH_MIN_DAYS_BETWEEN_MESSAGES: intWithDefault(3, { min: 0, max: 60 }),

    SMTP_HOST: optionalString,
    SMTP_PORT: intWithDefault(587, { min: 1, max: 65535 }),
    SMTP_SECURE: z.preprocess(
      (value) => (typeof value === 'string' ? emptyToUndefined(value)?.toLowerCase() : value),
      z.enum(['true', 'false']).optional(),
    ),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,

    LEAD_FINDER_MAX_QUERIES_PER_RUN: intWithDefault(3, { min: 1, max: 20 }),
    LEAD_FINDER_RESULTS_PER_QUERY: intWithDefault(20, { min: 1, max: 20 }),
  })
  .superRefine((env, ctx) => {
    const supabaseProblem = supabaseKeyProblem(env.SUPABASE_SERVICE_ROLE_KEY);
    if (supabaseProblem) {
      ctx.addIssue({ code: 'custom', path: ['SUPABASE_SERVICE_ROLE_KEY'], message: supabaseProblem });
    }
    for (const key of ['GEMINI_API_KEY', 'GEOAPIFY_API_KEY', 'GOOGLE_PLACES_API_KEY', 'PAGESPEED_API_KEY', 'TAVILY_API_KEY']) {
      if (env[key]?.startsWith('sb_')) {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} looks like a Supabase key, not a key for this provider` });
      }
    }

    if (env.NODE_ENV !== 'production') return;
    const requiredInProduction = [
      'INTERNAL_API_KEY',
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      ...(env.AI_MODE === 'off' ? [] : ['GEMINI_API_KEY', 'GEMINI_MODEL']),
    ];
    for (const key of requiredInProduction) {
      if (!env[key]) {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
      }
    }
  });

function parseTrustProxy(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

function parseList(value) {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export class ConfigError extends Error {
  constructor(issues) {
    super(
      `Invalid environment configuration:\n${issues
        .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('\n')}`,
    );
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export function loadConfig(env = process.env) {
  const result = envSchema.safeParse(env);
  if (!result.success) throw new ConfigError(result.error.issues);
  const e = result.data;

  return Object.freeze({
    env: e.NODE_ENV,
    isProduction: e.NODE_ENV === 'production',
    port: e.PORT,
    host: e.HOST,
    logLevel: e.LOG_LEVEL,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    corsAllowedOrigins: parseList(e.CORS_ALLOWED_ORIGINS),
    rateLimit: { windowMs: e.RATE_LIMIT_WINDOW_MS, max: e.RATE_LIMIT_MAX },
    internalApiKey: e.INTERNAL_API_KEY,
    supabase: {
      url: e.SUPABASE_URL,
      serviceRoleKey: e.SUPABASE_SERVICE_ROLE_KEY,
    },
    ai: { mode: e.AI_MODE, assistMinScore: e.AI_ASSIST_MIN_SCORE },
    gemini: {
      apiKey: e.GEMINI_API_KEY,
      baseUrl: e.GEMINI_API_BASE_URL,
      model: e.GEMINI_MODEL,
      fallbackModels: parseList(e.GEMINI_FALLBACK_MODELS),
      thinkingLevel: e.GEMINI_THINKING_LEVEL,
      maxOutputTokens: e.GEMINI_MAX_OUTPUT_TOKENS,
      timeoutMs: e.GEMINI_TIMEOUT_MS,
    },
    googlePlaces: { apiKey: e.GOOGLE_PLACES_API_KEY },
    geoapify: {
      apiKey: e.GEOAPIFY_API_KEY,
      baseUrl: e.GEOAPIFY_API_BASE_URL.replace(/\/+$/, ''),
      timeoutMs: e.GEOAPIFY_TIMEOUT_MS,
      maxRetries: e.GEOAPIFY_MAX_RETRIES,
      resultsPerQuery: e.GEOAPIFY_RESULTS_PER_QUERY,
    },
    tavily: {
      apiKey: e.TAVILY_API_KEY,
      baseUrl: e.TAVILY_API_BASE_URL.replace(/\/+$/, ''),
      searchDepth: e.TAVILY_SEARCH_DEPTH,
      timeoutMs: e.TAVILY_TIMEOUT_MS,
      maxRetries: e.TAVILY_MAX_RETRIES,
    },
    pageSpeed: { apiKey: e.PAGESPEED_API_KEY, baseUrl: e.PAGESPEED_API_BASE_URL, timeoutMs: e.PAGESPEED_TIMEOUT_MS },
    webFetch: { timeoutMs: e.WEB_FETCH_TIMEOUT_MS, maxBytes: e.WEB_FETCH_MAX_BYTES },
    research: {
      webSearch: { enabled: e.RESEARCH_WEB_SEARCH === 'true', maxResults: e.RESEARCH_SEARCH_RESULTS },
    },
    outreach: {
      sender: { name: e.OUTREACH_SENDER_NAME, title: e.OUTREACH_SENDER_TITLE ?? null, address: e.OUTREACH_COMPANY_ADDRESS ?? null },
      sending: {
        enabled: e.OUTREACH_SENDING_ENABLED === 'true',
        fromEmail: e.OUTREACH_FROM_EMAIL?.toLowerCase() ?? null,
        replyTo: e.OUTREACH_REPLY_TO?.toLowerCase() ?? null,
        dailyLimit: e.OUTREACH_DAILY_SEND_LIMIT,
        minDaysBetweenMessages: e.OUTREACH_MIN_DAYS_BETWEEN_MESSAGES,
      },
    },
    smtp: {
      host: e.SMTP_HOST ?? null,
      port: e.SMTP_PORT,
      // Port 465 uses TLS from the first byte; other ports upgrade with STARTTLS.
      secure: e.SMTP_SECURE ? e.SMTP_SECURE === 'true' : e.SMTP_PORT === 465,
      user: e.SMTP_USER ?? null,
      password: e.SMTP_PASSWORD ?? null,
    },
    leadFinder: {
      maxQueriesPerRun: e.LEAD_FINDER_MAX_QUERIES_PER_RUN,
      resultsPerQuery: e.LEAD_FINDER_RESULTS_PER_QUERY,
    },
  });
}

export function loadEnvFile() {
  dotenv.config({ path: ENV_FILE, quiet: true });
}
