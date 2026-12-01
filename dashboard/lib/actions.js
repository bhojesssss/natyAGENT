'use server';

import { createHash, timingSafeEqual } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from './api';
import { formatDateTime, sendFailureHint } from './format';
import { createSession, deleteSession, requireSession } from './session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAMPAIGN_ACTIONS = new Set(['activate', 'pause', 'resume', 'complete', 'archive']);

const digest = (value) => createHash('sha256').update(value, 'utf8').digest();

// Browsers drop tabs and newlines from URLs ("/\t/evil.com" becomes
// "//evil.com"), so the path is resolved and must stay on this origin.
function safeNextPath(value) {
  const path = typeof value === 'string' ? value : '';
  if (!path.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(path)) return '/';
  const base = 'http://dashboard.invalid';
  let url;
  try {
    url = new URL(path, base);
  } catch {
    return '/';
  }
  if (url.origin !== base || url.pathname.startsWith('/login')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

function assertId(id) {
  if (!UUID.test(String(id))) throw new Error('Invalid id');
}

// Backend validation messages come from Zod in English; show them in Indonesian.
function translateValidation(message = '') {
  let match;
  if (/expected string to have >=1 characters/.test(message)) return 'Wajib diisi.';
  if ((match = /expected string to have <=(\d+) characters/.exec(message))) return `Maksimal ${match[1]} karakter.`;
  if ((match = /expected number to be >=(\d+)/.exec(message))) return `Minimal ${match[1]}.`;
  if ((match = /expected number to be <=(\d+)/.exec(message))) return `Maksimal ${match[1]}.`;
  if (/expected int|expected number, received NaN|Invalid input: expected number/.test(message)) return 'Harus berupa angka bulat.';
  if ((match = /expected array to have <=(\d+) items/.exec(message))) return `Maksimal ${match[1]} item.`;
  if (/ISO 3166-1/.test(message)) return 'Pilih negara yang valid.';
  if (/Invalid option/.test(message)) return 'Pilihan tidak valid.';
  return message;
}

function toActionError(error, values) {
  if (!(error instanceof ApiError)) throw error;
  const fieldErrors = {};
  for (const detail of Array.isArray(error.details) ? error.details : []) {
    if (detail?.path) fieldErrors[detail.path] = translateValidation(detail.message);
  }
  const message = error.code === 'VALIDATION_ERROR' ? 'Periksa kembali isian yang ditandai.' : error.message;
  return { ok: false, error: message, code: error.code, fieldErrors, values };
}

const CAMPAIGN_FIELDS = ['name', 'description', 'target_country_code', 'target_cities', 'target_industries', 'lead_limit', 'min_score', 'preferred_language'];

// React resets uncontrolled form fields after an action; echo the submitted
// values back so a failed submission does not wipe what the user typed.
const submittedValues = (formData, keys) => Object.fromEntries(keys.map((key) => [key, String(formData.get(key) ?? '')]));

export async function login(_previous, formData) {
  const name = String(formData.get('name') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const next = safeNextPath(formData.get('next'));
  const expected = process.env.DASHBOARD_PASSWORD;
  const secret = process.env.DASHBOARD_SESSION_SECRET;

  if (!expected || expected.length < 12 || !secret || secret.length < 32) {
    return { error: 'Dashboard belum dikonfigurasi. Isi DASHBOARD_PASSWORD (min. 12 karakter) dan DASHBOARD_SESSION_SECRET (min. 32 karakter) di dashboard/.env.local.', name };
  }
  if (!name || name.length > 60) return { error: 'Isi nama Anda (maksimal 60 karakter).', name };
  if (!timingSafeEqual(digest(password), digest(expected))) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { error: 'Password salah.', name };
  }
  await createSession(name);
  redirect(next);
}

export async function logout() {
  await deleteSession();
  redirect('/login');
}

function campaignPayload(formData) {
  const text = (key) => String(formData.get(key) ?? '').trim();
  const list = (key) =>
    text(key)
      .split(/[,\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
  const number = (key) => (text(key) === '' ? undefined : Number(text(key)));

  const payload = {
    name: text('name'),
    description: text('description') || null,
    target_country_code: text('target_country_code'),
    target_cities: list('target_cities'),
    target_industries: list('target_industries'),
    lead_limit: number('lead_limit'),
    min_score: number('min_score'),
  };
  const language = text('preferred_language');
  if (language === 'id' || language === 'en') payload.preferred_language = language;
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

export async function createCampaignAction(_previous, formData) {
  await requireSession();
  let campaign;
  try {
    campaign = await api.createCampaign(campaignPayload(formData));
  } catch (error) {
    return toActionError(error, submittedValues(formData, CAMPAIGN_FIELDS));
  }
  revalidatePath('/campaigns');
  redirect(`/campaigns/${campaign.id}`);
}

export async function updateCampaignAction(id, _previous, formData) {
  await requireSession();
  assertId(id);
  const values = submittedValues(formData, CAMPAIGN_FIELDS);
  try {
    await api.updateCampaign(id, campaignPayload(formData));
  } catch (error) {
    return toActionError(error, values);
  }
  revalidatePath(`/campaigns/${id}`);
  return { ok: true, message: 'Perubahan disimpan.', values };
}

export async function campaignTransitionAction(id, _previous, formData) {
  await requireSession();
  assertId(id);
  const action = String(formData.get('action') ?? '');
  if (!CAMPAIGN_ACTIONS.has(action)) return { ok: false, error: 'Aksi tidak dikenal.' };
  try {
    await api.campaignAction(id, action);
  } catch (error) {
    return toActionError(error);
  }
  revalidatePath(`/campaigns/${id}`);
  revalidatePath('/campaigns');
  return { ok: true };
}

export async function discoverLeadsAction(campaignId, _previous, formData) {
  await requireSession();
  assertId(campaignId);
  const maxQueries = Number(formData.get('max_queries')) || undefined;
  try {
    const run = await api.discover(campaignId, maxQueries);
    revalidatePath(`/campaigns/${campaignId}`);
    return { ok: true, message: `Pencarian lead berjalan di background (${run.input?.queries?.length ?? 0} query).` };
  } catch (error) {
    return toActionError(error);
  }
}

export async function analyzeLeadAction(leadId, _previous, formData) {
  await requireSession();
  assertId(leadId);
  const steps = formData.getAll('steps').map(String).filter(Boolean);
  try {
    await api.analyzeLead(leadId, steps.length ? steps : undefined);
    revalidatePath(`/leads/${leadId}`);
    return { ok: true, message: 'Analisis berjalan di background. Halaman ini diperbarui otomatis.' };
  } catch (error) {
    return toActionError(error);
  }
}

const DRAFT_ACTIONS = new Set(['approve', 'reject', 'mark-sent', 'send']);
const CHANNELS = new Set(['email', 'whatsapp']);
const COMMUNICATION_EVENTS = new Set(['replied', 'meeting_booked', 'opt_out', 'bounced', 'note']);

const DRAFT_ERRORS = {
  RECIPIENT_REQUIRED: 'Isi penerima (email atau nomor WhatsApp) sebelum menyetujui.',
  SUBJECT_REQUIRED: 'Isi subjek email sebelum menyetujui.',
  LEAD_SUPPRESSED: 'Lead ini ada di daftar jangan-dihubungi (opt-out). Pesan tidak boleh dikirim.',
  INVALID_DRAFT_STATUS: 'Status draft sudah berubah. Muat ulang halaman.',
  DRAFT_EXISTS: 'Sudah ada draft terbuka untuk lead dan channel ini.',
  NO_OPPORTUNITY: 'Analisis lead ini belum punya peluang berbukti, jadi belum ada dasar untuk menulis pesan.',
  ANALYSIS_REQUIRED: 'Jalankan analisis lead terlebih dahulu.',
  SENDING_DISABLED: 'Pengiriman otomatis sedang dimatikan (OUTREACH_SENDING_ENABLED=false). Kirim manual lalu tandai terkirim.',
  SENDING_NOT_CONFIGURED: 'Pengiriman otomatis aktif, tapi SMTP belum diatur. Isi SMTP_HOST dan OUTREACH_FROM_EMAIL di backend/.env.',
  CHANNEL_NOT_SUPPORTED: 'Hanya email yang bisa dikirim otomatis. Pesan WhatsApp dikirim manual.',
  DB_SCHEMA_OUTDATED: 'Database belum dimigrasi untuk pengiriman otomatis. Jalankan database/migrations/20261125000000_outreach_sending.sql di Supabase.',
};

function draftError(error, values) {
  if (!(error instanceof ApiError)) return toActionError(error, values);
  const details = error.details ?? {};
  if (error.code === 'DAILY_LIMIT_REACHED') {
    return { ok: false, error: `Batas harian tercapai: ${details.sent_last_24h} dari ${details.limit} email dalam 24 jam terakhir. Coba lagi nanti atau kirim manual.`, code: error.code };
  }
  if (error.code === 'RECENTLY_CONTACTED') {
    return {
      ok: false,
      error: `Lead ini baru dihubungi ${formatDateTime(details.last_sent_at)}. Jeda minimal ${details.min_days} hari, jadi email berikutnya baru bisa dikirim mulai ${formatDateTime(details.next_allowed_at)}.`,
      code: error.code,
    };
  }
  if (error.code === 'SEND_UNCERTAIN') return { ok: false, error: sendFailureHint({ delivered: 'unknown' }), code: error.code };
  if (error.code === 'SEND_FAILED') {
    return { ok: false, error: `Email tidak terkirim. ${sendFailureHint(details)} Detail: ${details.message ?? '-'}`, code: error.code };
  }
  if (error.code === 'BACKEND_TIMEOUT') {
    return { ok: false, error: 'Server belum menjawab. Muat ulang halaman untuk melihat status pengiriman sebelum mencoba lagi.', code: error.code };
  }
  if (DRAFT_ERRORS[error.code]) return { ok: false, error: DRAFT_ERRORS[error.code], code: error.code, values };
  return toActionError(error, values);
}

export async function generateOutreachAction(leadId, _previous, formData) {
  await requireSession();
  assertId(leadId);
  const channel = String(formData.get('channel') ?? '');
  let result;
  try {
    result = await api.generateOutreach(leadId, CHANNELS.has(channel) ? channel : undefined);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'DRAFT_EXISTS' && error.details?.draft_id) redirect(`/outreach/${error.details.draft_id}`);
    return draftError(error);
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath('/outreach');
  redirect(`/outreach/${result.data.id}`);
}

export async function updateDraftAction(id, _previous, formData) {
  await requireSession();
  assertId(id);
  const values = submittedValues(formData, ['subject', 'body', 'recipient']);
  const body = { body: values.body, recipient: values.recipient.trim() || null };
  if (formData.has('subject')) body.subject = values.subject.trim() || null;
  try {
    await api.updateDraft(id, body);
  } catch (error) {
    return draftError(error, values);
  }
  revalidatePath(`/outreach/${id}`);
  return { ok: true, message: 'Perubahan disimpan.', values };
}

export async function draftDecisionAction(id, _previous, formData) {
  const session = await requireSession();
  assertId(id);
  const action = String(formData.get('action') ?? '');
  if (!DRAFT_ACTIONS.has(action)) return { ok: false, error: 'Aksi tidak dikenal.' };
  const body = { reviewer: session.name };
  if (action === 'reject') body.reason = String(formData.get('reason') ?? '').trim();
  if (action === 'mark-sent') {
    const note = String(formData.get('note') ?? '').trim();
    if (note) body.note = note;
  }
  try {
    await api.draftAction(id, action, body);
  } catch (error) {
    // A failed send still changes the draft (back to approved, or failed).
    if (action === 'send') revalidatePath(`/outreach/${id}`);
    return draftError(error);
  }
  revalidatePath(`/outreach/${id}`);
  revalidatePath('/outreach');
  return { ok: true, message: { approve: 'Draft disetujui.', reject: 'Draft ditolak.', 'mark-sent': 'Tercatat sebagai terkirim.', send: 'Email terkirim.' }[action] };
}

export async function recordCommunicationAction(leadId, _previous, formData) {
  const session = await requireSession();
  assertId(leadId);
  const eventType = String(formData.get('event_type') ?? '');
  if (!COMMUNICATION_EVENTS.has(eventType)) return { ok: false, error: 'Pilih jenis kejadian.' };
  const channel = String(formData.get('channel') ?? 'email');
  const notes = String(formData.get('notes') ?? '').trim();
  try {
    await api.recordCommunication(leadId, {
      event_type: eventType,
      channel: ['email', 'whatsapp', 'linkedin', 'other'].includes(channel) ? channel : 'email',
      recorded_by: session.name,
      ...(notes ? { notes } : {}),
    });
  } catch (error) {
    return draftError(error);
  }
  revalidatePath(`/leads/${leadId}`);
  return { ok: true, message: eventType === 'opt_out' ? 'Opt-out dicatat. Lead tidak akan dihubungi lagi.' : 'Tercatat di riwayat komunikasi.' };
}
