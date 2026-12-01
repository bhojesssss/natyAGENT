import 'server-only';
import { cache } from 'react';

// Server-side client for the NATY backend. The API key stays on the server;
// nothing in this module can be bundled for the browser.

export class ApiError extends Error {
  constructor(message, { status = 500, code = 'API_ERROR', details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function settings() {
  const baseUrl = process.env.BACKEND_API_URL?.replace(/\/+$/, '');
  const apiKey = process.env.BACKEND_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new ApiError('BACKEND_API_URL and BACKEND_API_KEY must be set in dashboard/.env.local', {
      status: 500,
      code: 'DASHBOARD_NOT_CONFIGURED',
    });
  }
  return { baseUrl, apiKey };
}

function toQuery(params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

export async function apiFetch(path, { method = 'GET', body, query, timeoutMs = 20_000 } = {}) {
  const { baseUrl, apiKey } = settings();
  let response;
  try {
    response = await fetch(`${baseUrl}/api${path}${toQuery(query)}`, {
      method,
      headers: {
        'x-api-key': apiKey,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ApiError('Backend tidak dapat dihubungi. Pastikan server backend berjalan.', {
      status: 503,
      code: error?.name === 'TimeoutError' ? 'BACKEND_TIMEOUT' : 'BACKEND_UNREACHABLE',
    });
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = payload?.error ?? {};
    throw new ApiError(error.message ?? `Backend returned HTTP ${response.status}`, {
      status: response.status,
      code: error.code ?? 'API_ERROR',
      details: error.details,
    });
  }
  return payload;
}

// For pages: returns { data, error } so a failing section renders an inline
// message instead of breaking the whole page.
export async function load(promise) {
  try {
    return { data: await promise, error: null };
  } catch (error) {
    if (error instanceof ApiError) return { data: null, error };
    throw error;
  }
}

export const api = {
  analytics: () => apiFetch('/analytics').then((r) => r.data),
  leads: (query) => apiFetch('/leads', { query }),
  lead: (id) => apiFetch(`/leads/${encodeURIComponent(id)}`).then((r) => r.data),
  analyzeLead: (id, steps) => apiFetch(`/leads/${encodeURIComponent(id)}/analyze`, { method: 'POST', body: steps ? { steps } : {} }).then((r) => r.data),
  campaigns: (query) => apiFetch('/campaigns', { query }),
  campaign: (id) => apiFetch(`/campaigns/${encodeURIComponent(id)}`).then((r) => r.data),
  industries: () => apiFetch('/campaigns/industries').then((r) => r.data),
  createCampaign: (body) => apiFetch('/campaigns', { method: 'POST', body }).then((r) => r.data),
  updateCampaign: (id, body) => apiFetch(`/campaigns/${encodeURIComponent(id)}`, { method: 'PATCH', body }).then((r) => r.data),
  campaignAction: (id, action) => apiFetch(`/campaigns/${encodeURIComponent(id)}/${action}`, { method: 'POST' }).then((r) => r.data),
  discover: (campaignId, maxQueries) =>
    apiFetch('/agents/discover', { method: 'POST', body: { campaign_id: campaignId, ...(maxQueries ? { max_queries: maxQueries } : {}) } }).then((r) => r.data),
  runs: (query) => apiFetch('/agents/runs', { query }),
  drafts: (query) => apiFetch('/outreach', { query }),
  draft: (id) => apiFetch(`/outreach/${encodeURIComponent(id)}`).then((r) => r.data),
  generateOutreach: (leadId, channel) =>
    apiFetch(`/leads/${encodeURIComponent(leadId)}/generate-outreach`, { method: 'POST', body: channel ? { channel } : {}, timeoutMs: 120_000 }),
  updateDraft: (id, body) => apiFetch(`/outreach/${encodeURIComponent(id)}`, { method: 'PATCH', body }).then((r) => r.data),
  // Sending waits for the SMTP server (connect, login and data timeouts add up to about a minute).
  draftAction: (id, action, body) =>
    apiFetch(`/outreach/${encodeURIComponent(id)}/${action}`, { method: 'POST', body, timeoutMs: action === 'send' ? 90_000 : 20_000 }).then((r) => r.data),
  sendingStatus: () => apiFetch('/outreach/sending').then((r) => r.data),
  recordCommunication: (leadId, body) => apiFetch(`/leads/${encodeURIComponent(leadId)}/communication`, { method: 'POST', body }),
  run: (id) => apiFetch(`/agents/runs/${encodeURIComponent(id)}`).then((r) => r.data),
};

// One analytics request per render, shared by the layout (sidebar counts)
// and the page that needs the same numbers.
export const loadSummary = cache(() => load(api.analytics()));
