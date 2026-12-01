import { AppError } from './AppError.js';

// Free-tier Gemini capacity comes and goes. Agent work runs in the
// background, so waiting and retrying beats failing the step.
export const RETRYABLE_AI_CODES = new Set([
  'GEMINI_OVERLOADED',
  'GEMINI_RATE_LIMITED',
  'GEMINI_TIMEOUT',
  'GEMINI_API_ERROR',
  'GEMINI_UNREACHABLE',
]);
export const DEFAULT_AI_RETRY_DELAYS_MS = [15_000, 45_000, 120_000];

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fails fast when every configured model is out of daily quota, before any
// paid work (such as a Tavily search) is spent on a step that cannot finish.
export function assertAiAvailable(ai) {
  const state = ai?.availability?.();
  if (state && !state.available) {
    throw new AppError(`Gemini daily quota is used up for every configured model; available again at ${state.nextAvailableAt}`, {
      status: 503,
      code: 'GEMINI_QUOTA_EXHAUSTED',
      details: { availableAt: state.nextAvailableAt, exhausted: state.exhausted },
    });
  }
}

export async function withAiRetry(fn, { delaysMs = DEFAULT_AI_RETRY_DELAYS_MS, sleep = defaultSleep, onRetry } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= delaysMs.length || !RETRYABLE_AI_CODES.has(error.code)) throw error;
      onRetry?.({ attempt, error, delayMs: delaysMs[attempt] });
      await sleep(delaysMs[attempt]);
    }
  }
}
