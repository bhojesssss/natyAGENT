import { mapDbError } from '../services/supabase.js';

// MVP aggregation in application code; replace with a SQL view or RPC once
// the lead table grows beyond the row cap below.
const LEAD_ROW_CAP = 10_000;

const countBy = (rows, key) =>
  rows.reduce((counts, row) => {
    const value = row[key] ?? 'none';
    counts[value] = (counts[value] ?? 0) + 1;
    return counts;
  }, {});

const DAY_MS = 86_400_000;
const PERIOD_DAYS = 30;
// The team works in Indonesia, so days are bucketed on Jakarta time (UTC+7).
const JAKARTA_OFFSET_MS = 7 * 3600 * 1000;
const dayKey = (time) => new Date(time + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
const PERIOD_EVENTS = { sent: 'sent', replied: 'replied', meeting_booked: 'meetings' };

// Daily counts for the last PERIOD_DAYS Jakarta calendar days (today
// included) plus totals for the same-length window before it.
export function buildPeriod({ leads = [], logs = [], now = new Date(), days = PERIOD_DAYS }) {
  const end = now.getTime();
  const keys = Array.from({ length: days }, (_, i) => dayKey(end - (days - 1 - i) * DAY_MS));
  const start = Date.parse(`${keys[0]}T00:00:00+07:00`);
  const previousStart = start - days * DAY_MS;
  const zero = () => ({ leads: 0, sent: 0, replied: 0, meetings: 0 });
  const daily = new Map(keys.map((date) => [date, { date, ...zero() }]));
  const totals = { current: zero(), previous: zero() };

  const add = (value, field) => {
    const time = Date.parse(value ?? '');
    if (!Number.isFinite(time) || time < previousStart || time > end) return;
    if (time < start) {
      totals.previous[field] += 1;
      return;
    }
    totals.current[field] += 1;
    daily.get(dayKey(time))[field] += 1;
  };
  for (const lead of leads) add(lead.discovered_at, 'leads');
  for (const log of logs) if (PERIOD_EVENTS[log.event_type]) add(log.occurred_at, PERIOD_EVENTS[log.event_type]);

  return { days, from: keys[0], to: keys[keys.length - 1], totals, daily: [...daily.values()] };
}

export function createAnalyticsRepository(supabase) {
  const db = () => supabase.getClient();

  async function summary({ now = new Date() } = {}) {
    const since = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
    const [leads, campaigns, runs, drafts, logs] = await Promise.all([
      db().from('leads').select('status, priority, latest_score, website_url, discovered_at').limit(LEAD_ROW_CAP),
      db().from('campaigns').select('status'),
      db().from('agent_runs').select('agent_name, status').gte('started_at', since),
      db().from('outreach_drafts').select('status').limit(LEAD_ROW_CAP),
      db().from('outreach_logs').select('event_type, direction, occurred_at').limit(LEAD_ROW_CAP),
    ]);
    for (const result of [leads, campaigns, runs, drafts, logs]) {
      if (result.error) throw mapDbError(result.error, 'build analytics summary');
    }

    const scored = leads.data.filter((row) => row.latest_score !== null);
    return {
      leads: {
        total: leads.data.length,
        truncated: leads.data.length >= LEAD_ROW_CAP,
        by_status: countBy(leads.data, 'status'),
        by_priority: countBy(scored, 'priority'),
        scored: scored.length,
        without_website: leads.data.filter((row) => !row.website_url).length,
        average_score: scored.length ? Math.round(scored.reduce((sum, row) => sum + row.latest_score, 0) / scored.length) : null,
      },
      campaigns: { total: campaigns.data.length, by_status: countBy(campaigns.data, 'status') },
      outreach: {
        drafts_by_status: countBy(drafts.data, 'status'),
        events: countBy(logs.data, 'event_type'),
      },
      agent_runs_7d: {
        total: runs.data.length,
        by_status: countBy(runs.data, 'status'),
        by_agent: countBy(runs.data, 'agent_name'),
      },
      period: buildPeriod({ leads: leads.data, logs: logs.data, now }),
      generated_at: now.toISOString(),
    };
  }

  return { summary };
}
