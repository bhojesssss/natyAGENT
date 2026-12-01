import { mapDbError } from '../services/supabase.js';

export function createLeadAnalysisRepository(supabase) {
  const db = () => supabase.getClient();

  async function create(analysis) {
    const { data, error } = await db().from('lead_analyses').insert(analysis).select().single();
    if (error) throw mapDbError(error, 'create lead analysis');
    return data;
  }

  async function latestByLead(leadId) {
    const { data, error } = await db()
      .from('lead_analyses')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw mapDbError(error, 'get latest lead analysis');
    return data;
  }

  return { create, latestByLead };
}
