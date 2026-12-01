import Link from 'next/link';
import { AutoRefresh } from '@/components/client';
import { Empty, ErrorNotice, Pagination, StatusBadge } from '@/components/ui';
import { api, load } from '@/lib/api';
import { AGENT_LABEL, formatDateTime, formatDuration, formatNumber, RUN_STATUS } from '@/lib/format';

export const metadata = { title: 'Log agent' };

const LIMIT = 30;

export default async function ActivityPage({ searchParams }) {
  const raw = await searchParams;
  const agent = typeof raw.agent === 'string' && AGENT_LABEL[raw.agent] ? raw.agent : undefined;
  const status = typeof raw.status === 'string' && RUN_STATUS[raw.status] ? raw.status : undefined;
  const offset = Math.max(0, Number(raw.offset) || 0);
  const result = await load(api.runs({ agent, status, limit: LIMIT, offset }));
  const rows = result.data?.data ?? [];
  const running = rows.some((run) => run.status === 'running');
  const current = Object.fromEntries(Object.entries({ agent, status }).filter(([, v]) => v));

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Log agent</h1>
          <p>Catatan teknis setiap kali agent bekerja: input, hasil, error, token AI, dan durasi. Buka baris yang gagal untuk melihat penyebabnya.</p>
        </div>
        <AutoRefresh active={running} />
      </header>

      <form className="panel" method="get">
        <div className="filters" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
          <div className="field">
            <label htmlFor="agent">Agent</label>
            <select id="agent" name="agent" className="select" defaultValue={agent ?? ''}>
              <option value="">Semua</option>
              {Object.entries(AGENT_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="status">Status</label>
            <select id="status" name="status" className="select" defaultValue={status ?? ''}>
              <option value="">Semua</option>
              {Object.entries(RUN_STATUS).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <button type="submit" className="button primary">
              Terapkan
            </button>
            {agent || status ? (
              <Link href="/activity" className="button quiet">
                Reset
              </Link>
            ) : null}
          </div>
        </div>
      </form>

      <ErrorNotice error={result.error} />

      <div className="panel flush">
        {rows.length ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">Riwayat eksekusi agent</caption>
                <thead>
                  <tr>
                    <th scope="col">Mulai</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Status</th>
                    <th scope="col">Terkait</th>
                    <th scope="col">Durasi</th>
                    <th scope="col" className="num">
                      Token AI
                    </th>
                    <th scope="col">Error</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((run) => (
                    <tr key={run.id}>
                      <td>
                        <Link href={`/activity/${run.id}`}>{formatDateTime(run.started_at)}</Link>
                      </td>
                      <td>{AGENT_LABEL[run.agent_name] ?? run.agent_name}</td>
                      <td>
                        <StatusBadge map={RUN_STATUS} value={run.status} />
                      </td>
                      <td className="small">
                        {run.lead_id ? <Link href={`/leads/${run.lead_id}`}>Lead</Link> : null}
                        {run.lead_id && run.campaign_id ? ' · ' : null}
                        {run.campaign_id ? <Link href={`/campaigns/${run.campaign_id}`}>Campaign</Link> : null}
                        {!run.lead_id && !run.campaign_id ? '—' : null}
                      </td>
                      <td className="muted">{formatDuration(run.duration_ms)}</td>
                      <td className="num">{run.input_tokens !== null ? `${formatNumber(run.input_tokens)} / ${formatNumber(run.output_tokens)}` : '—'}</td>
                      <td className="small">{run.error ? <span className="mono">{run.error.code}</span> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pathname="/activity" searchParams={current} limit={LIMIT} offset={offset} total={result.data.pagination.total} />
          </>
        ) : result.error ? null : (
          <Empty title="Belum ada aktivitas" />
        )}
      </div>
    </div>
  );
}
