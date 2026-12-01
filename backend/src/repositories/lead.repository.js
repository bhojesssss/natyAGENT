import { mapDbError } from '../services/supabase.js';

const OFFSET_OUT_OF_RANGE = 'PGRST103';
const SORT_COLUMNS = {
  discovered_at: { column: 'discovered_at' },
  score: { column: 'latest_score', nullsFirst: false },
  name: { column: 'business_name' },
};

const escapeLike = (value) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

export function createLeadRepository(supabase) {
  const db = () => supabase.getClient();

  function applyFilters(query, filters) {
    let q = query;
    if (filters.campaignId) q = q.eq('campaign_id', filters.campaignId);
    if (filters.countryCode) q = q.eq('country_code', filters.countryCode);
    if (filters.status) q = q.eq('status', filters.status);
    if (filters.priority) q = q.eq('priority', filters.priority);
    if (filters.industry) q = q.ilike('industry', escapeLike(filters.industry));
    if (filters.city) q = q.ilike('city', escapeLike(filters.city));
    if (filters.minScore !== undefined) q = q.gte('latest_score', filters.minScore);
    if (filters.hasWebsite === true) q = q.not('website_url', 'is', null);
    if (filters.hasWebsite === false) q = q.is('website_url', null);
    if (filters.search) q = q.ilike('business_name', `%${escapeLike(filters.search)}%`);
    return q;
  }

  async function count(filters) {
    const { count: total, error } = await applyFilters(
      db().from('leads').select('id', { count: 'exact', head: true }),
      filters,
    );
    if (error) throw mapDbError(error, 'count leads');
    return total ?? 0;
  }

  async function list({ limit, offset, sort = 'discovered_at', order = 'desc', ...filters }) {
    const { column, nullsFirst } = SORT_COLUMNS[sort];
    const { data, error, count: total } = await applyFilters(
      db().from('leads').select('*', { count: 'exact' }),
      filters,
    )
      .order(column, { ascending: order === 'asc', ...(nullsFirst === undefined ? {} : { nullsFirst }) })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);

    if (error?.code === OFFSET_OUT_OF_RANGE) return { rows: [], total: await count(filters) };
    if (error) throw mapDbError(error, 'list leads');
    return { rows: data, total: total ?? data.length };
  }

  async function findById(id) {
    const { data, error } = await db()
      .from('leads')
      .select('*, lead_sources(id, source_type, source_url, external_id, raw_data, retrieved_at, expires_at)')
      .eq('id', id)
      .maybeSingle();
    if (error) throw mapDbError(error, 'get lead');
    if (!data) return null;
    const { lead_sources: sources = [], ...lead } = data;
    return { ...lead, sources };
  }

  async function countByCampaign(campaignId) {
    return count({ campaignId });
  }

  // Returns existing rows that could be the same business, so the caller can
  // apply its matching rules without one round trip per candidate.
  async function findPotentialDuplicates({ domains = [], sourceIds = [], normalizedNames = [], countryCode }) {
    const [byDomain, byName, bySource] = await Promise.all([
      domains.length
        ? db().from('leads').select('id, website_domain').in('website_domain', domains)
        : { data: [] },
      normalizedNames.length
        ? db()
            .from('leads')
            .select('id, normalized_name, country_code, city')
            .in('normalized_name', normalizedNames)
            .eq('country_code', countryCode)
        : { data: [] },
      sourceIds.length
        ? db().from('lead_sources').select('lead_id, source_type, external_id').in('external_id', sourceIds)
        : { data: [] },
    ]);
    for (const result of [byDomain, byName, bySource]) {
      if (result.error) throw mapDbError(result.error, 'find duplicate leads');
    }
    return { byDomain: byDomain.data, byName: byName.data, bySource: bySource.data };
  }

  // Inserts a lead and its source. If the source cannot be stored, the lead is
  // removed again so no lead exists without source attribution.
  async function createWithSource(lead, source) {
    const { data: created, error } = await db().from('leads').insert(lead).select().single();
    if (error) {
      if (error.code === '23505') return { duplicate: true };
      throw mapDbError(error, 'create lead');
    }

    const { error: sourceError } = await db().from('lead_sources').insert({ ...source, lead_id: created.id });
    if (sourceError) {
      await db().from('leads').delete().eq('id', created.id);
      if (sourceError.code === '23505') return { duplicate: true };
      throw mapDbError(sourceError, 'create lead source');
    }
    return { lead: created };
  }

  // Conditional so automated steps never overwrite a status a person set.
  async function updateStatus(id, status, { from } = {}) {
    let query = db().from('leads').update({ status }).eq('id', id);
    if (from?.length) query = query.in('status', from);
    const { data, error } = await query.select().maybeSingle();
    if (error) throw mapDbError(error, 'update lead status');
    return data;
  }

  async function updateScore(id, { latest_score, priority }) {
    const { data, error } = await db().from('leads').update({ latest_score, priority }).eq('id', id).select().maybeSingle();
    if (error) throw mapDbError(error, 'update lead score');
    return data;
  }

  // Only fills a missing website; never overwrites one already on the lead.
  async function setWebsiteIfMissing(id, { website_url, website_domain }) {
    const { data, error } = await db()
      .from('leads')
      .update({ website_url, website_domain })
      .eq('id', id)
      .is('website_url', null)
      .select()
      .maybeSingle();
    if (error) throw mapDbError(error, 'set lead website');
    return data;
  }

  async function findByWebsiteDomain(domain) {
    const { data, error } = await db().from('leads').select('id, business_name').eq('website_domain', domain);
    if (error) throw mapDbError(error, 'find leads by website domain');
    return data;
  }

  return {
    list,
    findById,
    countByCampaign,
    findPotentialDuplicates,
    createWithSource,
    updateStatus,
    updateScore,
    setWebsiteIfMissing,
    findByWebsiteDomain,
  };
}
