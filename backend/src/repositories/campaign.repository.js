import { mapDbError } from '../services/supabase.js';
import { AppError } from '../utils/AppError.js';

const TABLE = 'campaigns';
const OFFSET_OUT_OF_RANGE = 'PGRST103';

export function createCampaignRepository(supabase) {
  const db = () => supabase.getClient();

  function applyFilters(query, { status, countryCode }) {
    let filtered = query;
    if (status) filtered = filtered.eq('status', status);
    if (countryCode) filtered = filtered.eq('target_country_code', countryCode);
    return filtered;
  }

  async function count(filters) {
    const { count: total, error } = await applyFilters(
      db().from(TABLE).select('id', { count: 'exact', head: true }),
      filters,
    );
    if (error) throw mapDbError(error, 'count campaigns');
    return total ?? 0;
  }

  async function create(campaign) {
    const { data, error } = await db().from(TABLE).insert(campaign).select().single();
    if (error) throw mapDbError(error, 'create campaign');
    return data;
  }

  async function list({ status, countryCode, limit, offset }) {
    const { data, error, count: total } = await applyFilters(
      db().from(TABLE).select('*', { count: 'exact' }),
      { status, countryCode },
    )
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);

    if (error?.code === OFFSET_OUT_OF_RANGE) {
      return { rows: [], total: await count({ status, countryCode }) };
    }
    if (error) throw mapDbError(error, 'list campaigns');
    return { rows: data, total: total ?? data.length };
  }

  async function findById(id) {
    const { data, error } = await db().from(TABLE).select('*').eq('id', id).maybeSingle();
    if (error) throw mapDbError(error, 'get campaign');
    return data;
  }

  async function update(id, patch) {
    const { data, error } = await db()
      .from(TABLE)
      .update(patch)
      .eq('id', id)
      .neq('status', 'archived')
      .select()
      .maybeSingle();
    if (error) throw mapDbError(error, 'update campaign');
    if (data) return data;

    if (!(await findById(id))) throw AppError.notFound('Campaign not found');
    throw AppError.conflict('Archived campaigns cannot be edited', 'CAMPAIGN_ARCHIVED');
  }

  // Conditional update so concurrent requests cannot apply an invalid transition.
  async function transition(id, { from, to }) {
    const { data, error } = await db()
      .from(TABLE)
      .update({ status: to })
      .eq('id', id)
      .in('status', from)
      .select()
      .maybeSingle();
    if (error) throw mapDbError(error, 'change campaign status');
    if (data) return data;

    const current = await findById(id);
    if (!current) throw AppError.notFound('Campaign not found');
    throw AppError.conflict(
      `Cannot change campaign status from "${current.status}" to "${to}"`,
      'INVALID_STATUS_TRANSITION',
      { currentStatus: current.status, allowedFrom: from, to },
    );
  }

  return { create, list, findById, update, transition };
}
