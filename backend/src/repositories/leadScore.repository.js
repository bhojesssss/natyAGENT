import { mapDbError } from '../services/supabase.js';

export function createLeadScoreRepository(supabase) {
  const db = () => supabase.getClient();

  async function create(score) {
    const { data, error } = await db().from('lead_scores').insert(score).select().single();
    if (error) throw mapDbError(error, 'create lead score');
    return data;
  }

  async function latestByLead(leadId) {
    const { data, error } = await db()
      .from('lead_scores')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw mapDbError(error, 'get latest lead score');
    return data;
  }

  return { create, latestByLead };
}
