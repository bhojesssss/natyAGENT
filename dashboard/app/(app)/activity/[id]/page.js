import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/client';
import { StatusBadge } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { AGENT_LABEL, formatDateTime, formatDuration, formatNumber, RUN_STATUS } from '@/lib/format';

export const metadata = { title: 'Detail aktivitas' };

export default async function RunDetailPage({ params }) {
  const { id } = await params;
  let run;
  try {
    run = await api.run(id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }

  const steps = run.output?.steps ?? [];
  const parentId = run.input?.parent_run_id;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{AGENT_LABEL[run.agent_name] ?? run.agent_name}</h1>
          <div className="row">
            <StatusBadge map={RUN_STATUS} value={run.status} />
            <span className="muted small">
              {formatDateTime(run.started_at)} · {formatDuration(run.duration_ms)}
            </span>
          </div>
        </div>
        <AutoRefresh active={run.status === 'running'} />
      </header>

      <section className="panel stack">
        <dl className="facts-dl">
          <dt>Run ID</dt>
          <dd className="mono small">{run.id}</dd>
          {parentId ? (
            <>
              <dt>Bagian dari</dt>
              <dd>
                <Link href={`/activity/${parentId}`}>Pipeline analisis</Link>
              </dd>
            </>
          ) : null}
          {run.lead_id ? (
            <>
              <dt>Lead</dt>
              <dd>
                <Link href={`/leads/${run.lead_id}`}>Buka lead</Link>
              </dd>
            </>
          ) : null}
          {run.campaign_id ? (
            <>
              <dt>Campaign</dt>
              <dd>
                <Link href={`/campaigns/${run.campaign_id}`}>Buka campaign</Link>
              </dd>
            </>
          ) : null}
          <dt>Model AI</dt>
          <dd className="mono small">{run.model ?? '—'}</dd>
          <dt>Token</dt>
          <dd className="mono small">{run.input_tokens !== null ? `${formatNumber(run.input_tokens)} masuk · ${formatNumber(run.output_tokens)} keluar` : '—'}</dd>
        </dl>
        {run.error ? (
          <div className="notice error" role="alert">
            <div>
              <strong>{run.error.code}</strong> — {run.error.message}
            </div>
          </div>
        ) : null}
      </section>

      {steps.length ? (
        <section className="section" aria-labelledby="steps-title">
          <h2 id="steps-title">Langkah</h2>
          <div className="panel">
            <ol className="list">
              {steps.map((step) => (
                <li key={step.run_id}>
                  <span className="row">
                    <Link href={`/activity/${step.run_id}`}>{AGENT_LABEL[step.agent] ?? step.agent}</Link>
                    <StatusBadge map={RUN_STATUS} value={step.status} />
                  </span>
                  {step.error ? <span className="meta">{step.error.message}</span> : null}
                </li>
              ))}
            </ol>
          </div>
        </section>
      ) : null}

      <section className="section" aria-labelledby="io-title">
        <h2 id="io-title">Data mentah</h2>
        <details className="disclosure panel" open={run.status === 'failed'}>
          <summary>Input</summary>
          <pre className="json">{JSON.stringify(run.input, null, 2)}</pre>
        </details>
        <details className="disclosure panel">
          <summary>Output</summary>
          <pre className="json">{JSON.stringify(run.output, null, 2)}</pre>
        </details>
        {run.error ? (
          <details className="disclosure panel" open>
            <summary>Error</summary>
            <pre className="json">{JSON.stringify(run.error, null, 2)}</pre>
          </details>
        ) : null}
      </section>
    </div>
  );
}
