import { z } from 'zod';
import { CHANNELS } from '../agents/outreach-generator/index.js';
import { classifySendError } from '../services/mailer.js';
import { AppError } from '../utils/AppError.js';
import { idParamsSchema, paginationSchema } from '../utils/validation.js';
import { serializeError } from '../workflows/agentRunner.js';

export const DRAFT_STATUSES = ['pending_approval', 'approved', 'sending', 'rejected', 'sent', 'failed', 'cancelled'];
export const SENDING_PROVIDER = 'smtp';
const DAY_MS = 86_400_000;
// A draft left in 'sending' this long was interrupted (the process stopped,
// or the database write after the SMTP call failed).
const STALE_SENDING_MS = 5 * 60_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?\d{8,15}$/;

const reviewer = z.string().trim().min(1, 'reviewer is required').max(60);

export const listDraftsQuerySchema = z.object({
  status: z.enum(DRAFT_STATUSES).optional(),
  lead_id: z.uuid().optional(),
  campaign_id: z.uuid().optional(),
  ...paginationSchema,
});

export const updateDraftSchema = z
  .strictObject({
    subject: z.string().trim().max(200).nullable().optional(),
    body: z.string().trim().min(1).max(5000).optional(),
    recipient: z.string().trim().max(200).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update' });

export const reviewSchema = z.strictObject({ reviewer });
export const rejectSchema = z.strictObject({ reviewer, reason: z.string().trim().min(3).max(500) });
export const markSentSchema = z.strictObject({ reviewer, note: z.string().trim().max(500).optional() });
export const sendSchema = z.strictObject({ reviewer });
export const generateSchema = z.strictObject({ channel: z.enum(CHANNELS).optional() });

export const COMMUNICATION_EVENTS = ['replied', 'meeting_booked', 'opt_out', 'bounced', 'note'];
export const communicationSchema = z.strictObject({
  event_type: z.enum(COMMUNICATION_EVENTS),
  channel: z.enum(['email', 'whatsapp', 'linkedin', 'other']).default('email'),
  recorded_by: reviewer,
  notes: z.string().trim().max(1000).optional(),
  draft_id: z.uuid().optional(),
});

// Lead status after a communication event, and the statuses it may replace.
const LEAD_STATUS_AFTER = {
  sent: { status: 'contacted', from: ['new', 'researching', 'analyzed', 'qualified'] },
  replied: { status: 'replied', from: ['new', 'researching', 'analyzed', 'qualified', 'contacted'] },
  meeting_booked: { status: 'meeting', from: ['new', 'researching', 'analyzed', 'qualified', 'contacted', 'replied'] },
  opt_out: { status: 'lost', from: ['new', 'researching', 'analyzed', 'qualified', 'disqualified', 'contacted', 'replied', 'meeting'] },
};

function normalizeRecipient(channel, value, outreach) {
  if (value === null || value === undefined || value === '') return null;
  if (channel === 'email') {
    const email = outreach.normalizeEmail(value);
    if (!EMAIL.test(email)) throw AppError.badRequest('recipient must be a valid e-mail address', [{ path: 'recipient', message: 'Invalid e-mail address' }]);
    return email;
  }
  if (channel === 'whatsapp') {
    const phone = outreach.normalizePhone(value);
    if (!PHONE.test(phone)) throw AppError.badRequest('recipient must be a phone number', [{ path: 'recipient', message: 'Invalid phone number' }]);
    return phone;
  }
  return String(value).trim();
}

export function createOutreachController({ config, services, repositories, agents }) {
  const { outreach, leads, agentRuns } = repositories;
  const mailer = services?.mailer ?? null;
  const sending = config?.outreach?.sending ?? { enabled: false, fromEmail: null, dailyLimit: 0, minDaysBetweenMessages: 0 };

  async function loadDraft(id) {
    const draft = await outreach.findDraft(id);
    if (!draft) throw AppError.notFound('Outreach draft not found');
    return draft;
  }

  const notInStatus = (draft, action) =>
    AppError.conflict(`This draft cannot be ${action} in status "${draft.status}"`, 'INVALID_DRAFT_STATUS', { status: draft.status });

  async function assertNotSuppressed(leadId, recipient, channel) {
    const match = await outreach.findSuppression({
      leadId,
      email: channel === 'email' ? recipient : null,
      phone: channel === 'whatsapp' ? recipient : null,
    });
    if (match) throw AppError.conflict('This lead or recipient is on the suppression list and must not be contacted', 'LEAD_SUPPRESSED', { reason: match.reason });
  }

  const failureLog = (draft, recipient, details) =>
    outreach
      .createLog({
        draft_id: draft.id,
        lead_id: draft.lead_id,
        channel: draft.channel,
        direction: 'outbound',
        event_type: 'failed',
        recipient,
        provider: SENDING_PROVIDER,
        details,
      })
      .catch(() => null);

  // Nobody can tell whether an interrupted send left the mail server, so the
  // draft becomes 'failed' and a person checks the mailbox before anything else.
  async function recoverInterruptedSend(draft) {
    if (draft.status !== 'sending' || Date.now() - Date.parse(draft.updated_at) < STALE_SENDING_MS) return draft;
    const recovered = await outreach.updateDraft(draft.id, { status: 'failed' }, { from: ['sending'] });
    if (!recovered) return loadDraft(draft.id);
    await failureLog(draft, draft.recipient, { delivered: 'unknown', code: 'INTERRUPTED', message: 'Sending was interrupted before the result was recorded' });
    return recovered;
  }

  async function sendingStatus() {
    const base = mailer?.status() ?? {
      enabled: false,
      configured: false,
      from: null,
      daily_limit: sending.dailyLimit,
      min_days_between_messages: sending.minDaysBetweenMessages,
      warnings: [],
    };
    const sentLast24h = base.enabled ? await outreach.countSentSince(new Date(Date.now() - DAY_MS).toISOString(), { provider: SENDING_PROVIDER }) : 0;
    return {
      ...base,
      available: Boolean(base.enabled && base.configured),
      sent_last_24h: sentLast24h,
      remaining: Math.max(0, base.daily_limit - sentLast24h),
    };
  }

  return {
    async list(req, res) {
      const query = listDraftsQuerySchema.parse(req.query);
      const { rows, total } = await outreach.listDrafts({
        status: query.status,
        leadId: query.lead_id,
        campaignId: query.campaign_id,
        limit: query.limit,
        offset: query.offset,
      });
      res.json({ data: rows, pagination: { limit: query.limit, offset: query.offset, total } });
    },

    async get(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const draft = await recoverInterruptedSend(await loadDraft(id));
      const [logs, suppression] = await Promise.all([
        outreach.listLogs({ draftId: id }),
        outreach.findSuppression({ leadId: draft.lead_id, email: draft.channel === 'email' ? draft.recipient : null, phone: draft.channel === 'whatsapp' ? draft.recipient : null }),
      ]);
      res.json({ data: { ...draft, logs, suppressed: suppression ? { reason: suppression.reason } : null } });
    },

    async update(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const patch = updateDraftSchema.parse(req.body ?? {});
      const draft = await loadDraft(id);
      if (draft.status !== 'pending_approval') throw notInStatus(draft, 'edited');
      const changes = {};
      if (patch.body !== undefined) changes.body = patch.body;
      if (patch.subject !== undefined) changes.subject = draft.channel === 'email' ? patch.subject : null;
      if (patch.recipient !== undefined) changes.recipient = normalizeRecipient(draft.channel, patch.recipient, outreach);
      const updated = await outreach.updateDraft(id, changes, { from: ['pending_approval'] });
      if (!updated) throw notInStatus(await loadDraft(id), 'edited');
      res.json({ data: updated });
    },

    async approve(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const { reviewer: name } = reviewSchema.parse(req.body ?? {});
      const draft = await loadDraft(id);
      if (draft.status !== 'pending_approval') throw notInStatus(draft, 'approved');
      if (!draft.recipient) {
        throw new AppError('Add the recipient before approving', { status: 422, code: 'RECIPIENT_REQUIRED' });
      }
      if (draft.channel === 'email' && !draft.subject?.trim()) {
        throw new AppError('Add a subject before approving', { status: 422, code: 'SUBJECT_REQUIRED' });
      }
      await assertNotSuppressed(draft.lead_id, draft.recipient, draft.channel);
      const updated = await outreach.updateDraft(
        id,
        { status: 'approved', reviewed_by: name, reviewed_at: new Date().toISOString(), rejection_reason: null },
        { from: ['pending_approval'] },
      );
      if (!updated) throw notInStatus(await loadDraft(id), 'approved');
      res.json({ data: updated });
    },

    async reject(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const { reviewer: name, reason } = rejectSchema.parse(req.body ?? {});
      const draft = await loadDraft(id);
      if (!['pending_approval', 'approved', 'failed'].includes(draft.status)) throw notInStatus(draft, 'rejected');
      const updated = await outreach.updateDraft(
        id,
        { status: 'rejected', reviewed_by: name, reviewed_at: new Date().toISOString(), rejection_reason: reason },
        { from: ['pending_approval', 'approved', 'failed'] },
      );
      if (!updated) throw notInStatus(await loadDraft(id), 'rejected');
      res.json({ data: updated });
    },

    async sendingStatus(_req, res) {
      res.json({ data: await sendingStatus() });
    },

    // Sends an approved e-mail draft through SMTP. A person triggers every
    // send; approval alone never sends anything.
    async send(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const { reviewer: name } = sendSchema.parse(req.body ?? {});
      if (!sending.enabled) {
        throw AppError.conflict(
          'Automatic sending is turned off (OUTREACH_SENDING_ENABLED=false). Send the approved message yourself, then record it as sent.',
          'SENDING_DISABLED',
        );
      }
      if (!mailer?.isConfigured()) {
        throw AppError.conflict('Automatic sending is on but SMTP is not configured: set SMTP_HOST and OUTREACH_FROM_EMAIL.', 'SENDING_NOT_CONFIGURED');
      }

      const draft = await recoverInterruptedSend(await loadDraft(id));
      if (!['approved', 'failed'].includes(draft.status)) throw notInStatus(draft, 'sent');
      if (draft.channel !== 'email') {
        throw AppError.conflict('Only e-mail drafts can be sent automatically. Send this message yourself, then record it as sent.', 'CHANNEL_NOT_SUPPORTED', {
          channel: draft.channel,
        });
      }
      const recipient = outreach.normalizeEmail(draft.recipient);
      if (!recipient || !EMAIL.test(recipient)) throw new AppError('This draft has no valid e-mail recipient', { status: 422, code: 'RECIPIENT_REQUIRED' });
      if (!draft.subject?.trim()) throw new AppError('Add a subject before sending', { status: 422, code: 'SUBJECT_REQUIRED' });
      await assertNotSuppressed(draft.lead_id, recipient, 'email');

      const now = Date.now();
      const sentLast24h = await outreach.countSentSince(new Date(now - DAY_MS).toISOString(), { provider: SENDING_PROVIDER });
      if (sentLast24h >= sending.dailyLimit) {
        throw new AppError(`The daily sending limit of ${sending.dailyLimit} e-mails in 24 hours has been reached`, {
          status: 429,
          code: 'DAILY_LIMIT_REACHED',
          details: { limit: sending.dailyLimit, sent_last_24h: sentLast24h },
        });
      }
      if (sending.minDaysBetweenMessages > 0) {
        const last = await outreach.lastSentTo({ leadId: draft.lead_id, recipient });
        const nextAllowed = last ? Date.parse(last.occurred_at) + sending.minDaysBetweenMessages * DAY_MS : 0;
        if (nextAllowed > now) {
          throw AppError.conflict(`This lead was contacted less than ${sending.minDaysBetweenMessages} days ago`, 'RECENTLY_CONTACTED', {
            last_sent_at: last.occurred_at,
            next_allowed_at: new Date(nextAllowed).toISOString(),
            min_days: sending.minDaysBetweenMessages,
          });
        }
      }

      // Claiming the draft first means a second click or a second reviewer
      // finds it in 'sending' and cannot send it again.
      const claimed = await outreach.updateDraft(id, { status: 'sending' }, { from: ['approved', 'failed'] });
      if (!claimed) throw notInStatus(await loadDraft(id), 'sent');

      let result;
      try {
        result = await mailer.send({ to: recipient, subject: draft.subject.trim(), text: draft.body });
      } catch (error) {
        const failure = classifySendError(error);
        const notSent = failure.delivered === 'no';
        await outreach.updateDraft(id, { status: notSent ? 'approved' : 'failed' }, { from: ['sending'] }).catch(() => null);
        await failureLog(draft, recipient, { attempted_by: name, ...failure });
        throw new AppError(
          notSent
            ? `The e-mail was not sent: ${failure.message}`
            : `The connection dropped while sending, so the e-mail may or may not have been delivered. Check the Sent folder of ${sending.fromEmail} before trying again.`,
          { status: 502, code: notSent ? 'SEND_FAILED' : 'SEND_UNCERTAIN', details: failure },
        );
      }

      // The message has left: record it even if one of these writes fails.
      const sentAt = new Date().toISOString();
      const warnings = [];
      let log = null;
      try {
        log = await outreach.createLog({
          draft_id: draft.id,
          lead_id: draft.lead_id,
          channel: 'email',
          direction: 'outbound',
          event_type: 'sent',
          recipient,
          provider: SENDING_PROVIDER,
          provider_message_id: result.messageId,
          details: { sent_by: name, accepted: result.accepted, ...(result.response ? { response: result.response } : {}) },
          occurred_at: sentAt,
        });
      } catch {
        warnings.push('sent_but_not_logged');
      }
      let updated = null;
      try {
        updated = await outreach.updateDraft(id, { status: 'sent', sent_at: sentAt }, { from: ['sending'] });
        const next = LEAD_STATUS_AFTER.sent;
        await leads.updateStatus(draft.lead_id, next.status, { from: next.from });
      } catch {
        warnings.push('sent_but_status_not_updated');
      }
      res.json({
        data: { ...(updated ?? { ...claimed, status: 'sent', sent_at: sentAt }), log, provider_message_id: result.messageId },
        ...(warnings.length ? { warnings } : {}),
      });
    },

    async markSent(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const { reviewer: name, note } = markSentSchema.parse(req.body ?? {});
      const draft = await recoverInterruptedSend(await loadDraft(id));
      if (!['approved', 'failed'].includes(draft.status)) throw notInStatus(draft, 'recorded as sent');
      await assertNotSuppressed(draft.lead_id, draft.recipient, draft.channel);
      const sentAt = new Date().toISOString();
      const log = await outreach.createLog({
        draft_id: draft.id,
        lead_id: draft.lead_id,
        channel: draft.channel,
        direction: 'outbound',
        event_type: 'sent',
        recipient: draft.recipient,
        provider: 'manual',
        details: { recorded_by: name, ...(note ? { note } : {}) },
        occurred_at: sentAt,
      });
      const updated = await outreach.updateDraft(id, { status: 'sent', sent_at: sentAt }, { from: ['approved', 'failed'] });
      const next = LEAD_STATUS_AFTER.sent;
      await leads.updateStatus(draft.lead_id, next.status, { from: next.from });
      res.json({ data: { ...(updated ?? draft), log } });
    },

    async generate(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const { channel } = generateSchema.parse(req.body ?? {});
      const lead = await leads.findById(id);
      if (!lead) throw AppError.notFound('Lead not found');

      const started = Date.now();
      const run = await agentRuns.create({
        agent_name: 'outreach_generator',
        campaign_id: lead.campaign_id ?? null,
        lead_id: id,
        status: 'running',
        input: { lead_id: id, channel: channel ?? null },
      });
      const finish = (patch) => agentRuns.update(run.id, { ...patch, finished_at: new Date().toISOString(), duration_ms: Date.now() - started });
      try {
        const result = await agents.outreachGenerator.generate({ leadId: id, channel, runId: run.id });
        await finish({
          status: 'succeeded',
          output: result.output,
          model: result.model,
          input_tokens: result.usage?.inputTokens ?? null,
          output_tokens: result.usage?.outputTokens ?? null,
        });
        res.status(201).location(`/api/outreach/${result.draft.id}`).json({ data: result.draft, meta: result.output });
      } catch (error) {
        await finish({ status: 'failed', error: serializeError(error) }).catch(() => {});
        throw error;
      }
    },

    async recordCommunication(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const event = communicationSchema.parse(req.body ?? {});
      const lead = await leads.findById(id);
      if (!lead) throw AppError.notFound('Lead not found');

      let draft = null;
      if (event.draft_id) {
        draft = await outreach.findDraft(event.draft_id);
        if (!draft || draft.lead_id !== id) throw AppError.badRequest('draft_id does not belong to this lead');
      }
      const recipient = draft?.recipient ?? (event.channel === 'whatsapp' ? lead.public_phone : lead.public_email) ?? null;
      const log = await outreach.createLog({
        draft_id: draft?.id ?? null,
        lead_id: id,
        channel: event.channel,
        direction: ['replied', 'opt_out', 'meeting_booked'].includes(event.event_type) ? 'inbound' : 'outbound',
        event_type: event.event_type,
        recipient,
        provider: 'manual',
        details: { recorded_by: event.recorded_by, ...(event.notes ? { notes: event.notes } : {}) },
      });

      const effects = {};
      if (event.event_type === 'opt_out' || event.event_type === 'bounced') {
        const email = event.channel === 'email' ? recipient : null;
        const phone = event.channel === 'whatsapp' ? recipient : null;
        const domain = !email && !phone ? lead.website_domain : null;
        if (email || phone || domain) {
          const added = await outreach.addSuppression({
            leadId: id,
            email,
            phone,
            domain,
            reason: event.event_type === 'opt_out' ? 'opt_out' : 'bounce',
            source: 'dashboard',
            notes: event.notes ?? null,
          });
          effects.suppressed = added.duplicate ? 'already_suppressed' : 'added';
        } else {
          effects.suppressed = 'no_contact_to_suppress';
        }
      }
      if (event.event_type === 'opt_out') {
        effects.cancelled_drafts = await outreach.cancelOpenDrafts(id, { status: 'cancelled' });
      }
      const next = LEAD_STATUS_AFTER[event.event_type];
      if (next) effects.lead = await leads.updateStatus(id, next.status, { from: next.from });

      res.status(201).json({ data: log, effects: { ...effects, lead_status: effects.lead?.status ?? lead.status, lead: undefined } });
    },
  };
}
