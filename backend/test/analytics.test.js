import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPeriod, createAnalyticsRepository } from '../src/repositories/analytics.repository.js';

function fakeSupabase(tables, calls = []) {
  return {
    getClient: () => ({
      from: (table) => ({
        select: (columns) => {
          calls.push({ table, columns });
          const result = { data: tables[table], error: null };
          return {
            limit: async (n) => {
              calls.push({ table, limit: n });
              return result;
            },
            gte: async (column, value) => {
              calls.push({ table, gte: [column, value] });
              return result;
            },
            then: (resolve) => resolve(result),
          };
        },
      }),
    }),
  };
}

describe('analytics summary', () => {
  it('aggregates leads, campaigns and recent agent runs', async () => {
    const calls = [];
    const repo = createAnalyticsRepository(
      fakeSupabase(
        {
          leads: [
            { status: 'new', priority: null, latest_score: null, website_url: null },
            { status: 'analyzed', priority: 'low', latest_score: 44, website_url: 'https://a.id' },
            { status: 'qualified', priority: 'medium', latest_score: 70, website_url: 'https://b.id' },
            { status: 'qualified', priority: 'high', latest_score: 85, website_url: null },
          ],
          campaigns: [{ status: 'active' }, { status: 'draft' }, { status: 'active' }],
          agent_runs: [
            { agent_name: 'lead_finder', status: 'succeeded' },
            { agent_name: 'business_researcher', status: 'failed' },
          ],
          outreach_drafts: [{ status: 'pending_approval' }, { status: 'pending_approval' }, { status: 'sent' }],
          outreach_logs: [
            { event_type: 'sent', direction: 'outbound' },
            { event_type: 'replied', direction: 'inbound' },
          ],
        },
        calls,
      ),
    );
    const now = new Date('2026-11-21T12:00:00Z');
    const summary = await repo.summary({ now });

    assert.deepEqual(summary.leads, {
      total: 4,
      truncated: false,
      by_status: { new: 1, analyzed: 1, qualified: 2 },
      by_priority: { low: 1, medium: 1, high: 1 },
      scored: 3,
      without_website: 2,
      average_score: 66,
    });
    assert.deepEqual(summary.campaigns, { total: 3, by_status: { active: 2, draft: 1 } });
    assert.equal(summary.agent_runs_7d.by_status.failed, 1);
    assert.equal(summary.agent_runs_7d.by_agent.lead_finder, 1);
    assert.deepEqual(calls.find((c) => c.gte)?.gte, ['started_at', '2026-11-14T12:00:00.000Z']);
    assert.deepEqual(summary.outreach, { drafts_by_status: { pending_approval: 2, sent: 1 }, events: { sent: 1, replied: 1 } });
  });

  it('counts the last 30 Jakarta days and the 30 days before them', () => {
    const now = new Date('2026-11-24T15:00:00Z'); // 22:00 in Jakarta
    const period = buildPeriod({
      now,
      leads: [
        { discovered_at: '2026-11-24T14:00:00Z' }, // today
        { discovered_at: '2026-11-23T18:30:00Z' }, // 01:30 on the 24th in Jakarta
        { discovered_at: '2026-10-25T17:00:00Z' }, // 00:00 on Oct 26 in Jakarta: first day
        { discovered_at: '2026-10-25T16:59:00Z' }, // previous window
        { discovered_at: '2026-08-01T00:00:00Z' }, // too old
        { discovered_at: null },
      ],
      logs: [
        { event_type: 'sent', occurred_at: '2026-11-20T03:00:00Z' },
        { event_type: 'replied', occurred_at: '2026-11-21T03:00:00Z' },
        { event_type: 'meeting_booked', occurred_at: '2026-11-22T03:00:00Z' },
        { event_type: 'note', occurred_at: '2026-11-22T03:00:00Z' },
        { event_type: 'sent', occurred_at: '2026-10-01T03:00:00Z' },
      ],
    });
    assert.equal(period.daily.length, 30);
    assert.equal(period.from, '2026-10-26');
    assert.equal(period.to, '2026-11-24');
    assert.deepEqual(period.totals.current, { leads: 3, sent: 1, replied: 1, meetings: 1 });
    assert.deepEqual(period.totals.previous, { leads: 1, sent: 1, replied: 0, meetings: 0 });
    assert.equal(period.daily.at(-1).leads, 2);
    assert.equal(period.daily[0].leads, 1);
    assert.equal(period.daily.find((d) => d.date === '2026-11-20').sent, 1);
  });

  it('handles an empty database', async () => {
    const repo = createAnalyticsRepository(fakeSupabase({ leads: [], campaigns: [], agent_runs: [], outreach_drafts: [], outreach_logs: [] }));
    const summary = await repo.summary();
    assert.equal(summary.leads.total, 0);
    assert.equal(summary.leads.average_score, null);
    assert.equal(summary.period.daily.length, 30);
    assert.deepEqual(summary.period.totals.current, { leads: 0, sent: 0, replied: 0, meetings: 0 });
  });
});
