import { mapDbError } from '../services/supabase.js';

const OPEN_STATUSES = ['pending_approval', 'approved', 'failed'];
const LEAD_SUMMARY = 'leads(id, business_name, city, country_code, website_url, public_email, public_phone, status)';

const normalizeEmail = (value) => (value ? String(value).trim().toLowerCase() : null);
const emailDomain = (email) => (email && email.includes('@') ? email.split('@').pop().toLowerCase() : null);
const normalizePhone = (value) => (value ? String(value).replace(/[^\d+]/g, '') : null);

export function createOutreachRepository(supabase) {
  const db = () => supabase.getClient();

  const flatten = (row) => {
    if (!row) return row;
    const { leads: lead, ...draft } = row;
    return { ...draft, lead: lead ?? null };
  };

  async function createDraft(draft) {
    const { data, error } = await db().from('outreach_drafts').insert(draft).select(`*, ${LEAD_SUMMARY}`).single();
    if (error) throw mapDbError(error, 'create outreach draft');
    return flatten(data);
  }

  async function findDraft(id) {
    const { data, error } = await db().from('outreach_drafts').select(`*, ${LEAD_SUMMARY}`).eq('id', id).maybeSingle();
    if (error) throw mapDbError(error, 'get outreach draft');
    return flatten(data);
  }

  async function listDrafts({ status, leadId, campaignId, limit = 20, offset = 0 }) {
    let query = db().from('outreach_drafts').select(`*, ${LEAD_SUMMARY}`, { count: 'exact' });
    if (status) query = query.eq('status', status);
    if (leadId) query = query.eq('lead_id', leadId);
    if (campaignId) query = query.eq('campaign_id', campaignId);
    const { data, error, count } = await query
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    if (error) throw mapDbError(error, 'list outreach drafts');
    return { rows: data.map(flatten), total: count ?? 0 };
  }

  async function findOpenDraft(leadId, channel) {
    const { data, error } = await db()
      .from('outreach_drafts')
      .select('id, status, channel')
      .eq('lead_id', leadId)
      .eq('channel', channel)
      .in('status', OPEN_STATUSES)
      .limit(1)
      .maybeSingle();
    if (error) throw mapDbError(error, 'find open outreach draft');
    return data;
  }

  // Conditional update: only applies while the draft is in one of `from`, so
  // two reviewers cannot both act on the same draft.
  async function updateDraft(id, patch, { from } = {}) {
    let query = db().from('outreach_drafts').update(patch).eq('id', id);
    if (from?.length) query = query.in('status', from);
    const { data, error } = await query.select(`*, ${LEAD_SUMMARY}`).maybeSingle();
    if (error) throw mapDbError(error, 'update outreach draft');
    return flatten(data);
  }

  async function cancelOpenDrafts(leadId, patch) {
    const { data, error } = await db().from('outreach_drafts').update(patch).eq('lead_id', leadId).in('status', OPEN_STATUSES).select('id');
    if (error) throw mapDbError(error, 'cancel open outreach drafts');
    return data.map((row) => row.id);
  }

  async function createLog(log) {
    const { data, error } = await db().from('outreach_logs').insert(log).select().single();
    if (error) throw mapDbError(error, 'record communication');
    return data;
  }

  async function listLogs({ leadId, draftId, limit = 50 }) {
    let query = db().from('outreach_logs').select('*');
    if (leadId) query = query.eq('lead_id', leadId);
    if (draftId) query = query.eq('draft_id', draftId);
    const { data, error } = await query.order('occurred_at', { ascending: false }).limit(limit);
    if (error) throw mapDbError(error, 'list communication history');
    return data;
  }

  async function countSentSince(sinceIso, { provider } = {}) {
    let query = db()
      .from('outreach_logs')
      .select('id', { count: 'exact', head: true })
      .eq('event_type', 'sent')
      .eq('direction', 'outbound')
      .gte('occurred_at', sinceIso);
    if (provider) query = query.eq('provider', provider);
    const { count, error } = await query;
    if (error) throw mapDbError(error, 'count sent messages');
    return count ?? 0;
  }

  // Most recent message sent to this lead or to this address, by any channel
  // or person, so a new message respects the minimum gap between contacts.
  async function lastSentTo({ leadId, recipient }) {
    const recent = (column, value) =>
      db()
        .from('outreach_logs')
        .select('id, lead_id, recipient, channel, provider, occurred_at')
        .eq('event_type', 'sent')
        .eq('direction', 'outbound')
        .eq(column, value)
        .order('occurred_at', { ascending: false })
        .limit(1);
    const results = await Promise.all([leadId ? recent('lead_id', leadId) : null, recipient ? recent('recipient', recipient) : null].filter(Boolean));
    for (const result of results) {
      if (result.error) throw mapDbError(result.error, 'check recent messages');
    }
    return (
      results
        .flatMap((result) => result.data)
        .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))[0] ?? null
    );
  }

  // Any match blocks contact: the lead itself, the exact address or number,
  // or the e-mail domain.
  async function findSuppression({ leadId, email, phone }) {
    const address = normalizeEmail(email);
    const domain = emailDomain(address);
    const number = normalizePhone(phone);
    const checks = [
      leadId ? db().from('suppression_list').select('*').eq('lead_id', leadId).limit(1) : null,
      address ? db().from('suppression_list').select('*').eq('email', address).limit(1) : null,
      domain ? db().from('suppression_list').select('*').eq('domain', domain).limit(1) : null,
      number ? db().from('suppression_list').select('*').eq('phone', number).limit(1) : null,
    ].filter(Boolean);
    const results = await Promise.all(checks);
    for (const result of results) {
      if (result.error) throw mapDbError(result.error, 'check suppression list');
    }
    return results.flatMap((result) => result.data)[0] ?? null;
  }

  // The table needs an e-mail, phone or domain; the lead id alone is not
  // enough (callers pass the lead's website domain as a last resort).
  async function addSuppression({ leadId, email, phone, domain, reason, source, notes }) {
    const row = {
      lead_id: leadId ?? null,
      email: normalizeEmail(email),
      phone: normalizePhone(phone),
      domain: domain ? String(domain).trim().toLowerCase() : null,
      reason,
      source: source ?? null,
      notes: notes ?? null,
    };
    const { data, error } = await db().from('suppression_list').insert(row).select().single();
    if (error?.code === '23505') return { duplicate: true };
    if (error) throw mapDbError(error, 'add to suppression list');
    return data;
  }

  return {
    createDraft,
    findDraft,
    listDrafts,
    findOpenDraft,
    updateDraft,
    cancelOpenDrafts,
    createLog,
    listLogs,
    countSentSince,
    lastSentTo,
    findSuppression,
    addSuppression,
    normalizeEmail,
    normalizePhone,
  };
}
