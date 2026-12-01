import { mapDbError } from '../services/supabase.js';

const OFFSET_OUT_OF_RANGE = 'PGRST103';
const ACTIVE_STATUSES = ['queued', 'running'];

export function createAgentRunRepository(supabase) {
  const db = () => supabase.getClient();

  async function create(run) {
    const { data, error } = await db().from('agent_runs').insert(run).select().single();
    if (error) throw mapDbError(error, 'create agent run');
    return data;
  }

  async function update(id, patch) {
    const { data, error } = await db().from('agent_runs').update(patch).eq('id', id).select().maybeSingle();
    if (error) throw mapDbError(error, 'update agent run');
    return data;
  }

  async function findById(id) {
    const { data, error } = await db().from('agent_runs').select('*').eq('id', id).maybeSingle();
    if (error) throw mapDbError(error, 'get agent run');
    return data;
  }

  async function list({ campaignId, leadId, agentName, status, limit, offset }) {
    let query = db().from('agent_runs').select('*', { count: 'exact' });
    if (campaignId) query = query.eq('campaign_id', campaignId);
    if (leadId) query = query.eq('lead_id', leadId);
    if (agentName) query = query.eq('agent_name', agentName);
    if (status) query = query.eq('status', status);
    const { data, error, count } = await query
      .order('started_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    if (error?.code === OFFSET_OUT_OF_RANGE) return { rows: [], total: null };
    if (error) throw mapDbError(error, 'list agent runs');
    return { rows: data, total: count ?? data.length };
  }

  async function findActive({ agentName, campaignId }) {
    const { data, error } = await db()
      .from('agent_runs')
      .select('*')
      .eq('agent_name', agentName)
      .eq('campaign_id', campaignId)
      .in('status', ACTIVE_STATUSES)
      .limit(1)
      .maybeSingle();
    if (error) throw mapDbError(error, 'find active agent run');
    return data;
  }

  async function executedQueries({ agentName, campaignId }) {
    const { data, error } = await db()
      .from('agent_runs')
      .select('output')
      .eq('agent_name', agentName)
      .eq('campaign_id', campaignId)
      .eq('status', 'succeeded');
    if (error) throw mapDbError(error, 'read executed queries');
    // Exhausted queries were never sent (an earlier page came back short) but
    // must not be planned again either.
    const list = (value) => (Array.isArray(value) ? value : []);
    return data.flatMap((row) => [...list(row.output?.queries_executed), ...list(row.output?.queries_exhausted)]);
  }

  // Runs execute in this process; anything still active at startup was cut
  // off by a restart and will never finish.
  // `startedBefore` limits this to runs no live instance can still be working
  // on; on Vercel other instances may be mid-run when a new one starts.
  async function failInterrupted({ startedBefore } = {}) {
    let query = db()
      .from('agent_runs')
      .update({
        status: 'failed',
        finished_at: new Date().toISOString(),
        error: { code: 'INTERRUPTED', message: 'The server stopped before this run finished' },
      })
      .in('status', ACTIVE_STATUSES);
    if (startedBefore) query = query.lt('started_at', startedBefore);
    const { data, error } = await query.select('id');
    if (error) throw mapDbError(error, 'fail interrupted agent runs');
    return data.length;
  }

  return { create, update, findById, list, findActive, executedQueries, failInterrupted };
}
