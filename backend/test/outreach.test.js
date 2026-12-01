import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { checkAiDraft, createOutreachGenerator } from '../src/agents/outreach-generator/index.js';
import { buildTemplateMessage, OPT_OUT, selectAngle, TEMPLATE_MODEL } from '../src/agents/outreach-generator/templates.js';
import nodemailer from 'nodemailer';
import { createApp } from '../src/createApp.js';
import { loadConfig } from '../src/config/env.js';
import { classifySendError, createMailer } from '../src/services/mailer.js';
import { AppError } from '../src/utils/AppError.js';
import { silentLogger } from '../src/utils/logger.js';

const sender = { name: 'Rina', title: 'Business Development', address: null };

const cafeLead = {
  id: randomUUID(),
  campaign_id: randomUUID(),
  business_name: 'Tedja Coffee Saparua',
  city: 'Bandung',
  country_code: 'ID',
  website_url: null,
  public_email: 'Halo@TedjaCoffee.ID',
  public_phone: '0812-3456-7890',
  status: 'qualified',
};
const cafeAnalysis = {
  id: randomUUID(),
  verified_facts: [{ fact: 'Listed on GoFood.', source_ref: 'S5' }],
  digital_presence: {
    website_status: 'none',
    social_profiles: [{ network: 'Instagram', url: 'https://www.instagram.com/tedjacoffee' }],
    other_listings: [{ platform: 'GoFood', url: 'https://gofood.co.id/x' }, { platform: 'GrabFood', url: 'https://dineout.grab.com/x' }],
  },
  opportunities: [
    { title: 'Direct online ordering', naty_service: 'ecommerce_website', evidence_refs: ['S5', 'S6'], priority: 'medium' },
    { title: 'Own website', naty_service: 'business_website', evidence_refs: ['S1'], priority: 'high' },
  ],
};
const dentalLead = { ...cafeLead, id: randomUUID(), business_name: 'Ocean Dental', city: 'Jakarta', website_url: 'https://oceandental.co.id', public_email: null };
const dentalAudit = {
  findings: [
    { id: 'no_https', severity: 'high', title: 'No HTTPS', evidence: 'http://' },
    { id: 'missing_viewport', severity: 'high', title: 'No viewport', evidence: 'none' },
    { id: 'outdated_copyright', severity: 'medium', title: 'Old year', evidence: 'Latest year shown: 2017.' },
  ],
};
const dentalAnalysis = {
  id: randomUUID(),
  verified_facts: [],
  digital_presence: { website_status: 'basic', social_profiles: [], other_listings: [] },
  opportunities: [{ title: 'Modernise the website', naty_service: 'business_website', evidence_refs: ['F1', 'F2', 'F3'], priority: 'high' }],
};

describe('outreach templates', () => {
  it('writes an Indonesian e-mail about a missing website from the evidence only', () => {
    const angle = selectAngle({ lead: cafeLead, analysis: cafeAnalysis, audit: null });
    assert.equal(angle.kind, 'no_website');
    assert.equal(angle.service, 'business_website', 'the high-priority opportunity comes first');
    const message = buildTemplateMessage({ lead: cafeLead, angle, language: 'id', channel: 'email', sender });
    assert.equal(message.subject, 'Website untuk Tedja Coffee Saparua');
    assert.match(message.body, /^Halo tim Tedja Coffee Saparua,/);
    assert.match(message.body, /Saya Rina dari NATY/);
    assert.match(message.body, /kami menemukan profil Instagram, listing GoFood dan listing GrabFood, tetapi belum menemukan website resmi/);
    assert.match(message.body, /Mohon maaf jika ternyata sudah ada/);
    assert.match(message.body, /Rina, Business Development\nNATY — Turning ideas into software that works\.\nhttps:\/\/natynext\.com/);
    assert.ok(message.body.endsWith(OPT_OUT.id));
    assert.doesNotMatch(message.body, /gratis|diskon|harga|Rp/i);
  });

  it('cites audit findings for an outdated website, in English or as a WhatsApp message', () => {
    const angle = selectAngle({ lead: dentalLead, analysis: dentalAnalysis, audit: dentalAudit });
    assert.equal(angle.kind, 'website_issues');
    const email = buildTemplateMessage({ lead: dentalLead, angle, language: 'en', channel: 'email', sender });
    assert.equal(email.subject, 'A few notes on oceandental.co.id');
    assert.match(email.body, /noticed a few things that could be improved: the site is not served over HTTPS, so browsers may flag it as "not secure" and the layout does not adapt to mobile screens\./);

    const whatsapp = buildTemplateMessage({ lead: dentalLead, angle, language: 'id', channel: 'whatsapp', sender });
    assert.equal(whatsapp.subject, null);
    assert.ok(whatsapp.body.length < 900);
    assert.ok(whatsapp.body.endsWith(OPT_OUT.id));
  });

  it('returns no angle without an evidence-backed opportunity', () => {
    assert.equal(selectAngle({ lead: cafeLead, analysis: { ...cafeAnalysis, opportunities: [] }, audit: null }), null);
  });
});

describe('AI draft checks', () => {
  const context = { allowedText: 'Tedja Coffee Saparua 15 GoFood', allowedHosts: new Set(['natynext.com']), channel: 'email', language: 'id' };
  const body = 'Halo tim Tedja Coffee Saparua, kami melihat Anda sudah ada di GoFood. Apakah Anda terbuka untuk ngobrol 15 menit? Salam, Rina dari NATY https://natynext.com';

  it('accepts text grounded in the evidence and appends the opt-out line', () => {
    const result = checkAiDraft({ subject: 'Website untuk Tedja Coffee Saparua', body }, context);
    assert.equal(result.ok, true);
    assert.ok(result.body.endsWith(OPT_OUT.id));
  });

  it('rejects invented numbers and foreign links', () => {
    const result = checkAiDraft({ subject: 'Halo', body: `${body} Dengan 30 cabang, lihat https://competitor.com` }, context);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((p) => p.includes('"30"')));
    assert.ok(result.problems.some((p) => p.includes('competitor.com')));
  });
});

function memoryOutreach() {
  const drafts = new Map();
  const logs = [];
  const suppression = [];
  const leadsById = new Map();
  const withLead = (draft) => (draft ? { ...draft, lead: leadsById.get(draft.lead_id) ?? null } : null);
  return {
    drafts,
    logs,
    suppression,
    leadsById,
    normalizeEmail: (v) => (v ? String(v).trim().toLowerCase() : null),
    normalizePhone: (v) => (v ? String(v).replace(/[^\d+]/g, '') : null),
    async createDraft(draft) {
      const now = new Date().toISOString();
      const row = { id: randomUUID(), created_at: now, updated_at: now, reviewed_by: null, reviewed_at: null, rejection_reason: null, sent_at: null, ...draft };
      drafts.set(row.id, row);
      return withLead(row);
    },
    async findDraft(id) {
      return withLead(drafts.get(id) ?? null);
    },
    async listDrafts({ status, leadId }) {
      const rows = [...drafts.values()].filter((d) => (!status || d.status === status) && (!leadId || d.lead_id === leadId));
      return { rows: rows.map(withLead), total: rows.length };
    },
    async findOpenDraft(leadId, channel) {
      return [...drafts.values()].find((d) => d.lead_id === leadId && d.channel === channel && ['pending_approval', 'approved', 'failed'].includes(d.status)) ?? null;
    },
    async updateDraft(id, patch, { from } = {}) {
      const row = drafts.get(id);
      if (!row || (from && !from.includes(row.status))) return null;
      Object.assign(row, patch, { updated_at: new Date().toISOString() });
      return withLead(row);
    },
    async cancelOpenDrafts(leadId, patch) {
      const ids = [];
      for (const d of drafts.values()) {
        if (d.lead_id === leadId && ['pending_approval', 'approved', 'failed'].includes(d.status)) {
          Object.assign(d, patch);
          ids.push(d.id);
        }
      }
      return ids;
    },
    async createLog(log) {
      if (log.event_type === 'sent' && !['approved', 'sending', 'failed'].includes(drafts.get(log.draft_id)?.status)) {
        throw new AppError('not approved', { status: 400, code: 'DB_CHECK_VIOLATION' });
      }
      const row = { id: randomUUID(), occurred_at: new Date().toISOString(), ...log };
      logs.push(row);
      return row;
    },
    async listLogs({ leadId, draftId }) {
      return logs.filter((l) => (!leadId || l.lead_id === leadId) && (!draftId || l.draft_id === draftId));
    },
    async countSentSince(since, { provider } = {}) {
      return logs.filter((l) => l.event_type === 'sent' && l.occurred_at >= since && (!provider || l.provider === provider)).length;
    },
    async lastSentTo({ leadId, recipient }) {
      const sent = logs.filter((l) => l.event_type === 'sent' && (l.lead_id === leadId || (recipient && l.recipient === recipient)));
      return sent.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0] ?? null;
    },
    async findSuppression({ leadId, email, phone }) {
      const address = email?.toLowerCase();
      return suppression.find((s) => (leadId && s.lead_id === leadId) || (address && s.email === address) || (phone && s.phone === phone)) ?? null;
    },
    async addSuppression(row) {
      suppression.push({ ...row, lead_id: row.leadId, email: row.email?.toLowerCase() ?? null, created_at: new Date().toISOString() });
      return suppression.at(-1);
    },
  };
}

function generatorWith({ lead = cafeLead, analysis = cafeAnalysis, audit = null, ai = null, aiMode = 'off', outreach = memoryOutreach() } = {}) {
  outreach.leadsById.set(lead.id, lead);
  return {
    outreach,
    generator: createOutreachGenerator({
      ai,
      leads: { findById: async (id) => (id === lead.id ? lead : null) },
      analyses: { latestByLead: async () => analysis },
      audits: { latestByLead: async () => audit },
      campaigns: { findById: async () => ({ preferred_language: 'id' }) },
      outreach,
      aiMode,
      sender,
    }),
  };
}

const readyAi = (handler) => ({ isConfigured: () => true, availability: () => ({ available: true }), generateStructured: handler });

describe('outreach generator', () => {
  it('creates a pending draft from the template when AI is off', async () => {
    const { generator, outreach } = generatorWith();
    const { draft, output, model } = await generator.generate({ leadId: cafeLead.id });
    assert.equal(model, TEMPLATE_MODEL);
    assert.equal(draft.status, 'pending_approval');
    assert.equal(draft.channel, 'email');
    assert.equal(draft.recipient, 'halo@tedjacoffee.id');
    assert.equal(draft.language, 'id');
    assert.equal(draft.original_body, draft.body);
    assert.equal(draft.generated_by_model, TEMPLATE_MODEL);
    assert.deepEqual(output.ai, { used: false, reason: 'ai_mode_off' });
    assert.equal(outreach.drafts.size, 1);

    await assert.rejects(generator.generate({ leadId: cafeLead.id }), { code: 'DRAFT_EXISTS' });
    const whatsapp = await generator.generate({ leadId: cafeLead.id, channel: 'whatsapp' });
    assert.equal(whatsapp.draft.recipient, '081234567890');
    assert.equal(whatsapp.draft.subject, null);
  });

  it('refuses without analysis, opportunity, or for suppressed leads', async () => {
    await assert.rejects(generatorWith({ analysis: null }).generator.generate({ leadId: cafeLead.id }), { code: 'ANALYSIS_REQUIRED' });
    await assert.rejects(generatorWith({ analysis: { ...cafeAnalysis, opportunities: [] } }).generator.generate({ leadId: cafeLead.id }), { code: 'NO_OPPORTUNITY' });
    const outreach = memoryOutreach();
    outreach.suppression.push({ lead_id: cafeLead.id, reason: 'opt_out' });
    await assert.rejects(generatorWith({ outreach }).generator.generate({ leadId: cafeLead.id }), { code: 'LEAD_SUPPRESSED' });
  });

  it('uses the AI text when it passes the checks, otherwise the template', async () => {
    const good = readyAi(async () => ({
      data: {
        subject: 'Website untuk Tedja Coffee Saparua',
        body: 'Halo tim Tedja Coffee Saparua, saya Rina dari NATY. Kami menemukan profil Instagram dan listing GoFood Anda, tetapi belum menemukan website resmi. Apakah Anda terbuka untuk ngobrol 15 menit minggu ini?\n\nRina\nNATY',
      },
      model: 'gemini-test',
      usage: { inputTokens: 10, outputTokens: 5 },
    }));
    const usedAi = await generatorWith({ ai: good, aiMode: 'assist' }).generator.generate({ leadId: cafeLead.id });
    assert.equal(usedAi.model, 'gemini-test');
    assert.deepEqual(usedAi.output.ai, { used: true });
    assert.ok(usedAi.draft.body.endsWith(OPT_OUT.id), 'the opt-out line is always present');

    const invented = readyAi(async () => ({ data: { subject: 'Halo', body: 'Halo tim Tedja Coffee Saparua, dengan 30 cabang Anda pasti butuh aplikasi. Mau ngobrol 15 menit dengan NATY minggu ini?' }, model: 'gemini-test' }));
    const fallback = await generatorWith({ ai: invented, aiMode: 'assist' }).generator.generate({ leadId: cafeLead.id });
    assert.equal(fallback.model, TEMPLATE_MODEL);
    assert.equal(fallback.output.ai.reason, 'failed_checks');

    const down = readyAi(async () => {
      throw new AppError('busy', { code: 'GEMINI_OVERLOADED', status: 503 });
    });
    const offline = await generatorWith({ ai: down, aiMode: 'full' }).generator.generate({ leadId: cafeLead.id });
    assert.equal(offline.model, TEMPLATE_MODEL);
    assert.deepEqual(offline.output.ai, { used: false, reason: 'ai_error', code: 'GEMINI_OVERLOADED' });
  });
});

describe('Outreach approval API', () => {
  const API_KEY = 'test-internal-api-key-0123456789abcdef';
  let server;
  let baseUrl;
  let outreach;
  let statusLog;
  const lead = { ...cafeLead, id: randomUUID(), public_email: null };

  before(async () => {
    outreach = memoryOutreach();
    const leadsRepo = {
      findById: async (id) => (id === lead.id ? lead : null),
      updateStatus: async (id, status, { from }) => {
        statusLog.push({ status, from });
        return { id, status };
      },
    };
    const runs = [];
    const repositories = {
      outreach,
      leads: leadsRepo,
      agentRuns: {
        create: async (run) => {
          const row = { id: randomUUID(), ...run };
          runs.push(row);
          return row;
        },
        update: async (id, patch) => Object.assign(runs.find((r) => r.id === id), patch),
      },
    };
    const { generator } = generatorWith({ lead, outreach });
    const config = loadConfig({ NODE_ENV: 'test', INTERNAL_API_KEY: API_KEY, RATE_LIMIT_MAX: '1000' });
    server = createApp({ config, services: {}, repositories, agents: { outreachGenerator: generator }, logger: silentLogger }).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  });
  beforeEach(() => {
    statusLog = [];
  });
  after(() => server.close());

  const call = async (method, path, body) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  it('takes a draft from generation through approval to a recorded manual send', async () => {
    const created = await call('POST', `/leads/${lead.id}/generate-outreach`, { channel: 'email' });
    assert.equal(created.status, 201);
    const id = created.body.data.id;
    assert.equal(created.body.data.recipient, null);
    assert.equal(created.body.meta.angle, 'no_website');

    const noRecipient = await call('POST', `/outreach/${id}/approve`, { reviewer: 'Rina' });
    assert.equal(noRecipient.status, 422);
    assert.equal(noRecipient.body.error.code, 'RECIPIENT_REQUIRED');

    assert.equal((await call('PATCH', `/outreach/${id}`, { recipient: 'not-an-email' })).status, 400);
    const edited = await call('PATCH', `/outreach/${id}`, { recipient: 'Owner@Tedja.ID', body: 'Halo tim Tedja, pesan sudah diedit.' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.recipient, 'owner@tedja.id');
    assert.notEqual(edited.body.data.original_body, edited.body.data.body, 'the generated text is kept for comparison');

    assert.equal((await call('POST', `/outreach/${id}/mark-sent`, { reviewer: 'Rina' })).status, 409, 'cannot send before approval');
    assert.equal((await call('POST', `/outreach/${id}/approve`, {})).status, 400, 'a reviewer name is required');
    const approved = await call('POST', `/outreach/${id}/approve`, { reviewer: 'Rina' });
    assert.equal(approved.body.data.status, 'approved');
    assert.equal(approved.body.data.reviewed_by, 'Rina');
    assert.ok(approved.body.data.reviewed_at);

    assert.equal((await call('PATCH', `/outreach/${id}`, { body: 'changed after approval' })).status, 409);
    const auto = await call('POST', `/outreach/${id}/send`, { reviewer: 'Rina' });
    assert.equal(auto.status, 409);
    assert.equal(auto.body.error.code, 'SENDING_DISABLED', 'automatic sending is off unless turned on');

    const sent = await call('POST', `/outreach/${id}/mark-sent`, { reviewer: 'Rina', note: 'Sent from Gmail' });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.data.status, 'sent');
    assert.equal(sent.body.data.log.provider, 'manual');
    assert.equal(sent.body.data.log.details.recorded_by, 'Rina');
    assert.deepEqual(statusLog.map((s) => s.status), ['contacted']);

    const detail = await call('GET', `/outreach/${id}`);
    assert.equal(detail.body.data.logs.length, 1);
    const list = await call('GET', '/outreach?status=sent');
    assert.equal(list.body.pagination.total, 1);
  });

  it('picks WhatsApp when only a phone number is known', async () => {
    const fresh = { ...lead, id: randomUUID() };
    outreach.leadsById.set(fresh.id, fresh);
    const { generator } = generatorWith({ lead: fresh, outreach });
    const { draft } = await generator.generate({ leadId: fresh.id });
    assert.equal(draft.channel, 'whatsapp');
    assert.equal(draft.recipient, '081234567890');
  });

  it('records replies and opt-outs, suppressing the lead', async () => {
    const replied = await call('POST', `/leads/${lead.id}/communication`, { event_type: 'replied', recorded_by: 'Rina', notes: 'Asked for a call on Friday' });
    assert.equal(replied.status, 201);
    assert.equal(replied.body.data.direction, 'inbound');
    assert.equal(replied.body.effects.lead_status, 'replied');

    const draft = await call('POST', `/leads/${lead.id}/generate-outreach`, { channel: 'whatsapp' });
    assert.equal(draft.status, 201);
    const optOut = await call('POST', `/leads/${lead.id}/communication`, { event_type: 'opt_out', channel: 'whatsapp', recorded_by: 'Rina' });
    assert.equal(optOut.body.effects.suppressed, 'added');
    assert.deepEqual(optOut.body.effects.cancelled_drafts, [draft.body.data.id]);
    assert.equal(optOut.body.effects.lead_status, 'lost');

    const again = await call('POST', `/leads/${lead.id}/generate-outreach`, {});
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'LEAD_SUPPRESSED');
  });

  it('requires a reason to reject and validates input', async () => {
    const other = { ...lead };
    const created = await call('POST', `/leads/${randomUUID()}/generate-outreach`, {});
    assert.equal(created.status, 404);
    assert.equal((await call('POST', `/outreach/${randomUUID()}/approve`, { reviewer: 'Rina' })).status, 404);
    assert.equal((await call('POST', `/leads/${other.id}/communication`, { event_type: 'magic', recorded_by: 'Rina' })).status, 400);

    const row = await outreach.createDraft({ lead_id: lead.id, channel: 'email', language: 'id', recipient: 'a@b.id', subject: 'S', body: 'Body text', status: 'pending_approval' });
    assert.equal((await call('POST', `/outreach/${row.id}/reject`, { reviewer: 'Rina' })).status, 400);
    const rejected = await call('POST', `/outreach/${row.id}/reject`, { reviewer: 'Rina', reason: 'Too generic' });
    assert.equal(rejected.body.data.status, 'rejected');
    assert.equal(rejected.body.data.rejection_reason, 'Too generic');
  });
});

const SENDING_ENV = {
  NODE_ENV: 'test',
  INTERNAL_API_KEY: 'test-internal-api-key-0123456789abcdef',
  RATE_LIMIT_MAX: '1000',
  OUTREACH_SENDING_ENABLED: 'true',
  OUTREACH_FROM_EMAIL: 'Rina@NATYnext.com',
  OUTREACH_SENDER_NAME: 'Rina',
  OUTREACH_DAILY_SEND_LIMIT: '3',
  OUTREACH_MIN_DAYS_BETWEEN_MESSAGES: '3',
  SMTP_HOST: 'smtp.example.test',
};

describe('mailer', () => {
  it('builds a plain-text message with an opt-out header and the configured sender', async () => {
    const config = loadConfig({ ...SENDING_ENV, OUTREACH_REPLY_TO: 'hello@natynext.com' });
    const mailer = createMailer(config, { transport: { sendMail: async () => ({}) } });
    const raw = await nodemailer
      .createTransport({ streamTransport: true, buffer: true })
      .sendMail(mailer.buildMessage({ to: 'owner@cafe.id', subject: 'Website untuk Tedja', text: 'Halo tim Tedja,\n\nBalas STOP untuk berhenti.' }));
    const message = raw.message.toString();
    assert.match(message, /^From: Rina <rina@natynext\.com>/m);
    assert.match(message, /^Reply-To: hello@natynext\.com/m);
    assert.match(message, /^To: owner@cafe\.id/m);
    assert.match(message, /^List-Unsubscribe: <mailto:hello@natynext\.com\?subject=STOP>/m);
    assert.match(message, /^Content-Type: text\/plain/m);
    assert.doesNotMatch(message, /text\/html/);
  });

  it('reports what is missing without exposing the SMTP login', () => {
    const status = createMailer(loadConfig({ ...SENDING_ENV, SMTP_USER: 'rina', SMTP_PASSWORD: 'super-secret-password' })).status();
    assert.equal(status.configured, true);
    assert.equal(status.from, 'rina@natynext.com');
    assert.deepEqual(status.warnings, ['company_address_missing']);
    assert.doesNotMatch(JSON.stringify(status), /super-secret-password|"rina"/);
    assert.equal(createMailer(loadConfig({ NODE_ENV: 'test', SMTP_HOST: 'smtp.example.test' })).isConfigured(), false, 'a From address is required');
  });

  it('tells a refused message apart from one whose fate is unknown', () => {
    assert.equal(classifySendError({ code: 'EAUTH', responseCode: 535, message: 'Invalid login' }).delivered, 'no');
    assert.equal(classifySendError({ code: 'EENVELOPE', responseCode: 550, permanent: true }).permanent, true);
    assert.equal(classifySendError({ code: 'ECONNECTION', originalCode: 'ECONNREFUSED' }).delivered, 'no');
    assert.equal(classifySendError({ code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT' }).delivered, 'no');
    assert.equal(classifySendError({ code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT' }).delivered, 'unknown');
    assert.equal(classifySendError({ code: 'ECONNECTION', command: 'CONN' }).delivered, 'unknown');
    assert.equal(classifySendError(new Error('boom')).code, 'SMTP_ERROR');
  });
});

describe('Automatic e-mail sending API', () => {
  const API_KEY = SENDING_ENV.INTERNAL_API_KEY;
  let server;
  let baseUrl;
  let outreach;
  let statusLog;
  let sentMessages;
  let nextError;
  const leadA = { ...cafeLead, id: randomUUID(), business_name: 'Kopi A' };
  const leadB = { ...cafeLead, id: randomUUID(), business_name: 'Kopi B' };
  const leadC = { ...cafeLead, id: randomUUID(), business_name: 'Kopi C' };
  const leadD = { ...cafeLead, id: randomUUID(), business_name: 'Kopi D' };

  const transport = {
    async sendMail(message) {
      if (nextError) {
        const error = nextError;
        nextError = null;
        throw error;
      }
      sentMessages.push(message);
      return { messageId: `<${randomUUID()}@natynext.com>`, accepted: [message.to], rejected: [], response: '250 2.0.0 OK queued' };
    },
    async verify() {
      return true;
    },
  };

  const startApp = async (env, services) => {
    const config = loadConfig(env);
    const leads = {
      findById: async (id) => outreach.leadsById.get(id) ?? null,
      updateStatus: async (id, status, { from }) => {
        statusLog.push({ id, status, from });
        return { id, status };
      },
    };
    const app = createApp({
      config,
      services: services(config),
      repositories: { outreach, leads, agentRuns: { create: async (r) => r, update: async () => null } },
      agents: {},
      logger: silentLogger,
    }).listen(0);
    await new Promise((resolve) => app.once('listening', resolve));
    return { app, url: `http://127.0.0.1:${app.address().port}/api` };
  };

  before(async () => {
    outreach = memoryOutreach();
    for (const lead of [leadA, leadB, leadC, leadD]) outreach.leadsById.set(lead.id, lead);
    const started = await startApp(SENDING_ENV, (config) => ({ mailer: createMailer(config, { transport }) }));
    server = started.app;
    baseUrl = started.url;
  });
  beforeEach(() => {
    outreach.drafts.clear();
    outreach.logs.length = 0;
    outreach.suppression.length = 0;
    statusLog = [];
    sentMessages = [];
    nextError = null;
  });
  after(() => server.close());

  const call = async (method, path, body, url = baseUrl) => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const send = (id, url) => call('POST', `/outreach/${id}/send`, { reviewer: 'Rina' }, url);
  const approvedDraft = (lead, overrides = {}) =>
    outreach.createDraft({
      lead_id: lead.id,
      channel: 'email',
      language: 'id',
      recipient: `owner@${lead.business_name.toLowerCase().replace(/\s+/g, '')}.id`,
      subject: `Website untuk ${lead.business_name}`,
      body: 'Halo tim, ini pesannya.\n\nBalas "STOP" kalau tidak ingin dihubungi lagi.',
      status: 'approved',
      reviewed_by: 'Rina',
      reviewed_at: new Date().toISOString(),
      ...overrides,
    });

  it('reports whether sending is available and how much of the daily limit is left', async () => {
    const res = await call('GET', '/outreach/sending');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.available, true);
    assert.equal(res.body.data.from, 'rina@natynext.com');
    assert.equal(res.body.data.daily_limit, 3);
    assert.equal(res.body.data.remaining, 3);
  });

  it('sends an approved e-mail once, records it and marks the lead contacted', async () => {
    const draft = await approvedDraft(leadA);
    assert.equal((await call('POST', `/outreach/${draft.id}/send`, {})).status, 400, 'the person sending must be named');

    const res = await send(draft.id);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'sent');
    assert.ok(res.body.data.sent_at);
    assert.match(res.body.data.provider_message_id, /@natynext\.com>$/);
    assert.equal(res.body.data.log.provider, 'smtp');
    assert.equal(res.body.data.log.details.sent_by, 'Rina');

    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].to, 'owner@kopia.id');
    assert.equal(sentMessages[0].subject, 'Website untuk Kopi A');
    assert.equal(sentMessages[0].text, draft.body, 'the approved text is sent unchanged');
    assert.deepEqual(statusLog.map((entry) => entry.status), ['contacted']);

    const again = await send(draft.id);
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'INVALID_DRAFT_STATUS');
    assert.equal(sentMessages.length, 1, 'a second click sends nothing');
  });

  it('refuses drafts that are not approved, not e-mail, suppressed or too soon after the last message', async () => {
    const pending = await approvedDraft(leadA, { status: 'pending_approval', reviewed_by: null, reviewed_at: null });
    assert.equal((await send(pending.id)).body.error.code, 'INVALID_DRAFT_STATUS');

    const whatsapp = await approvedDraft(leadB, { channel: 'whatsapp', recipient: '081234567890', subject: null });
    assert.equal((await send(whatsapp.id)).body.error.code, 'CHANNEL_NOT_SUPPORTED');

    const suppressed = await approvedDraft(leadC);
    outreach.suppression.push({ lead_id: null, email: suppressed.recipient, reason: 'opt_out' });
    const blocked = await send(suppressed.id);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'LEAD_SUPPRESSED');

    const first = await approvedDraft(leadD);
    assert.equal((await send(first.id)).status, 200);
    const followUp = await approvedDraft(leadD, { subject: 'Lanjutan' });
    const tooSoon = await send(followUp.id);
    assert.equal(tooSoon.status, 409);
    assert.equal(tooSoon.body.error.code, 'RECENTLY_CONTACTED');
    assert.equal(tooSoon.body.error.details.min_days, 3);
    assert.equal(outreach.drafts.get(followUp.id).status, 'approved', 'a refused draft keeps its approval');
    assert.equal(sentMessages.length, 1);
  });

  it('stops at the daily limit', async () => {
    for (const lead of [leadA, leadB, leadC]) assert.equal((await send((await approvedDraft(lead)).id)).status, 200);
    const fourth = await send((await approvedDraft(leadD)).id);
    assert.equal(fourth.status, 429);
    assert.equal(fourth.body.error.code, 'DAILY_LIMIT_REACHED');
    assert.equal((await call('GET', '/outreach/sending')).body.data.remaining, 0);
  });

  it('returns a refused draft to approved so it can be retried', async () => {
    const draft = await approvedDraft(leadA);
    nextError = Object.assign(new Error('Invalid login: 535 Authentication failed'), { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' });
    const res = await send(draft.id);
    assert.equal(res.status, 502);
    assert.equal(res.body.error.code, 'SEND_FAILED');
    assert.equal(outreach.drafts.get(draft.id).status, 'approved');
    const failure = outreach.logs.find((log) => log.event_type === 'failed');
    assert.equal(failure.details.delivered, 'no');
    assert.equal(failure.details.smtp_code, 535);
    assert.deepEqual(statusLog, []);

    assert.equal((await send(draft.id)).status, 200, 'the retry goes through');
  });

  it('marks a dropped connection as failed so a person checks before sending again', async () => {
    const draft = await approvedDraft(leadB);
    nextError = Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT', command: 'CONN' });
    const res = await send(draft.id);
    assert.equal(res.body.error.code, 'SEND_UNCERTAIN');
    assert.match(res.body.error.message, /Sent folder of rina@natynext\.com/);
    assert.equal(outreach.drafts.get(draft.id).status, 'failed');

    const recorded = await call('POST', `/outreach/${draft.id}/mark-sent`, { reviewer: 'Rina', note: 'Found it in the Sent folder' });
    assert.equal(recorded.status, 200);
    assert.equal(recorded.body.data.status, 'sent');
    assert.equal(sentMessages.length, 0);
  });

  it('turns a draft stuck in sending into failed', async () => {
    const draft = await approvedDraft(leadC, { status: 'sending' });
    outreach.drafts.get(draft.id).updated_at = new Date(Date.now() - 10 * 60_000).toISOString();
    const res = await call('GET', `/outreach/${draft.id}`);
    assert.equal(res.body.data.status, 'failed');
    assert.equal(res.body.data.logs[0].details.code, 'INTERRUPTED');

    const fresh = await approvedDraft(leadD, { status: 'sending' });
    assert.equal((await send(fresh.id)).body.error.code, 'INVALID_DRAFT_STATUS', 'a send in progress is left alone');
  });

  it('explains when sending is on but SMTP is not set up', async () => {
    const { app, url } = await startApp({ ...SENDING_ENV, SMTP_HOST: '' }, (config) => ({ mailer: createMailer(config) }));
    try {
      const draft = await approvedDraft(leadA);
      const res = await send(draft.id, url);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'SENDING_NOT_CONFIGURED');
      assert.equal((await call('GET', '/outreach/sending', undefined, url)).body.data.available, false);
    } finally {
      app.close();
    }
  });
});
