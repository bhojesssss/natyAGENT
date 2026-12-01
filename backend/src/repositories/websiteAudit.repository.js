import { mapDbError } from '../services/supabase.js';

export function createWebsiteAuditRepository(supabase) {
  const db = () => supabase.getClient();

  async function create(audit) {
    const { data, error } = await db().from('website_audits').insert(audit).select().single();
    if (error) throw mapDbError(error, 'create website audit');
    return data;
  }

  async function latestByLead(leadId) {
    const { data, error } = await db()
      .from('website_audits')
      .select('*')
      .eq('lead_id', leadId)
      .order('audited_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw mapDbError(error, 'get latest website audit');
    return data;
  }

  return { create, latestByLead };
}
