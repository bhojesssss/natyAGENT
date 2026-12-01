import Link from 'next/link';
import { AutoRefresh, DailyBarChart } from '@/components/client';
import { Icon } from '@/components/icons';
import { Empty, ErrorNotice, ScoreBar, StatusBadge } from '@/components/ui';
import { api, load, loadSummary } from '@/lib/api';
import { AGENT_LABEL, countryLabel, formatNumber, formatRelative, LEAD_STATUS, RUN_STATUS } from '@/lib/format';
import { requireSession } from '@/lib/session';

export const metadata = { title: 'Dashboard' };

const PIPELINE = [
  ['new', 'Baru', ['new']],
  ['analyzed', 'Dianalisis', ['researching', 'analyzed']],
  ['qualified', 'Qualified', ['qualified']],
  ['contacted', 'Dihubungi', ['contacted']],
  ['replied', 'Membalas', ['replied']],
  ['meeting', 'Meeting', ['meeting']],
  ['won', 'Deal', ['won']],
];

const rangeDate = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function greeting(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Jakarta' }).format(now));
  if (hour < 11) return 'Selamat pagi';
  if (hour < 15) return 'Selamat siang';
  if (hour < 18) return 'Selamat sore';
  return 'Selamat malam';
}

function delta(current, previous) {
  if (!previous) return current ? { text: 'baru', tone: 'up', label: 'tidak ada di 30 hari sebelumnya' } : null;
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return { text: '0%', tone: 'flat', label: 'sama dengan 30 hari sebelumnya' };
  return pct > 0
    ? { text: `↑ +${pct}%`, tone: 'up', label: `naik ${pct}% dari 30 hari sebelumnya` }
    : { text: `↓ ${pct}%`, tone: 'down', label: `turun ${Math.abs(pct)}% dari 30 hari sebelumnya` };
}

function Stat({ href, icon, label, value, sub, change }) {
  const body = (
    <>
      <span className="stat-head">
        <span className="stat-icon">
          <Icon name={icon} size={15} />
        </span>
        <span className="label-caps">{label}</span>
        {href ? <Icon name="arrow" size={15} className="go" /> : null}
      </span>
      <span className="stat-value">
        {value}
        {change ? (
          <span className={`delta ${change.tone}`} title={change.label}>
            {change.text}
            <span className="visually-hidden"> ({change.label})</span>
          </span>
        ) : null}
      </span>
      <span className="stat-sub">{sub}</span>
    </>
  );
  return href ? (
    <Link href={href} className="stat">
      {body}
    </Link>
  ) : (
    <div className="stat">{body}</div>
  );
}

function buildTasks(summary) {
  const status = summary.leads.by_status ?? {};
  const drafts = summary.outreach?.drafts_by_status ?? {};
  const campaigns = summary.campaigns;
  const tasks = [];
  if (!campaigns.total) {
    tasks.push({ icon: 'campaign', urgent: true, title: 'Buat campaign pertama', text: 'Tentukan negara, kota, dan industri yang mau dicari.', href: '/campaigns/new', action: 'Buat campaign' });
  } else if (!campaigns.by_status.active) {
    tasks.push({ icon: 'campaign', urgent: true, title: 'Belum ada campaign aktif', text: 'Aktifkan campaign supaya bisa mencari lead.', href: '/campaigns', action: 'Buka campaign' });
  }
  if (drafts.pending_approval) {
    tasks.push({ icon: 'approve', urgent: true, title: `Setujui ${drafts.pending_approval} draft pesan`, text: 'Baca, edit bila perlu, lalu setujui atau tolak.', href: '/outreach', action: 'Periksa' });
  }
  if (drafts.approved) {
    tasks.push({ icon: 'send', urgent: true, title: `Kirim ${drafts.approved} pesan yang sudah disetujui`, text: 'Buka draftnya, lalu kirim lewat email otomatis (kalau aktif) atau kirim manual dan tandai terkirim.', href: '/outreach?status=approved', action: 'Kirim' });
  }
  if (drafts.failed) {
    tasks.push({ icon: 'alert', problem: true, title: `${drafts.failed} email gagal terkirim`, text: 'Cek folder Terkirim di mailbox pengirim, lalu tandai terkirim atau kirim ulang.', href: '/outreach?status=failed', action: 'Cek' });
  }
  if (status.qualified) {
    tasks.push({ icon: 'star', title: `${status.qualified} lead qualified belum dihubungi`, text: 'Buka lead, cek skornya, lalu klik "Buat draft pesan".', href: '/leads?status=qualified&sort=score', action: 'Lihat lead' });
  }
  if (status.new) {
    tasks.push({ icon: 'analyze', title: `${status.new} lead baru belum dianalisis`, text: 'Analisis memeriksa website, meriset bisnis, dan menghitung skor.', href: '/leads?status=new', action: 'Lihat lead' });
  }
  if (status.contacted) {
    tasks.push({ icon: 'reply', title: `${status.contacted} lead menunggu balasan`, text: 'Kalau ada balasan, meeting, atau permintaan berhenti, catat di halaman lead.', href: '/leads?status=contacted', action: 'Lihat lead' });
  }
  const failed = summary.agent_runs_7d.by_status.failed ?? 0;
  if (failed) {
    tasks.push({ icon: 'alert', problem: true, title: `${failed} proses agent gagal (7 hari)`, text: 'Biasanya kuota AI habis atau model sedang sibuk. Cek lognya, lalu ulangi.', href: '/activity?status=failed', action: 'Cek log' });
  }
  return tasks;
}

export default async function OverviewPage() {
  const session = await requireSession();
  const [summary, qualified, runs] = await Promise.all([
    loadSummary(),
    load(api.leads({ status: 'qualified', sort: 'score', order: 'desc', limit: 6 })),
    load(api.runs({ limit: 6 })),
  ]);

  const data = summary.data;
  const leads = data?.leads;
  const byStatus = leads?.by_status ?? {};
  const pipeline = PIPELINE.map(([key, label, statuses]) => [key, label, statuses.reduce((sum, s) => sum + (byStatus[s] ?? 0), 0)]);
  const maxStage = Math.max(1, ...pipeline.map(([, , count]) => count));
  const running = (runs.data?.data ?? []).some((run) => run.status === 'running');
  const period = data?.period;
  const current = period?.totals.current;
  const previous = period?.totals.previous;
  const tasks = data ? buildTasks(data) : [];
  const firstName = session.name.split(/\s+/)[0];

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <span className="label-caps greeting">{greeting()}</span>
          <h1>{firstName}, ini kondisi pipeline NATY</h1>
          <p>Yang perlu dikerjakan hari ini, dan bagaimana 30 hari terakhir berjalan.</p>
        </div>
        <div className="page-actions">
          <AutoRefresh active={running} />
          <Link href="/panduan" className="button">
            Panduan
          </Link>
          <Link href="/campaigns/new" className="button primary">
            <Icon name="plus" size={16} />
            Campaign baru
          </Link>
        </div>
      </header>

      <ErrorNotice error={summary.error} />

      {data ? (
        <>
          <div className="stat-grid">
            <Stat href="/leads" icon="leads" label="Total lead" value={formatNumber(leads.total)} sub={`${formatNumber(byStatus.new ?? 0)} belum dianalisis`} />
            <Stat href="/leads?status=qualified&sort=score" icon="star" label="Qualified" value={formatNumber(byStatus.qualified ?? 0)} sub="Skornya lolos batas campaign" />
            <Stat
              href="/outreach"
              icon="approve"
              label="Perlu disetujui"
              value={formatNumber(data.outreach?.drafts_by_status?.pending_approval ?? 0)}
              sub={`${formatNumber(data.outreach?.drafts_by_status?.approved ?? 0)} disetujui, belum dikirim`}
            />
            <Stat
              href="/campaigns"
              icon="campaign"
              label="Campaign aktif"
              value={formatNumber(data.campaigns.by_status.active ?? 0)}
              sub={`Dari ${formatNumber(data.campaigns.total)} campaign`}
            />
          </div>

          <section className="section" aria-labelledby="todo-title">
            <div className="section-head">
              <h2 id="todo-title">Perlu tindakan</h2>
              <p>Diurutkan dari yang paling dekat ke penjualan.</p>
            </div>
            <div className="panel flush">
              {tasks.length ? (
                <ul className="todo">
                  {tasks.map((task) => (
                    <li key={task.title} className={task.urgent ? 'urgent' : task.problem ? 'problem' : undefined}>
                      <span className="todo-icon">
                        <Icon name={task.icon} size={16} />
                      </span>
                      <span className="todo-text">
                        <strong>{task.title}</strong>
                        <span>{task.text}</span>
                      </span>
                      <Link href={task.href} className={`button ${task.urgent ? 'primary' : ''}`}>
                        {task.action}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="todo-done">
                  <Icon name="check" />
                  Semua beres. Cari lead baru dari campaign aktif untuk mengisi pipeline.
                </p>
              )}
            </div>
          </section>

          {period ? (
            <section className="group-panel" aria-labelledby="period-title">
              <div className="panel-head">
                <h2 id="period-title" className="label-caps">
                  30 hari terakhir
                </h2>
                <span className="small muted">
                  {rangeDate.format(new Date(period.from))} – {rangeDate.format(new Date(period.to))} · dibanding 30 hari sebelumnya
                </span>
              </div>
              <div className="stat-grid">
                <Stat icon="pin" label="Lead ditemukan" value={formatNumber(current.leads)} change={delta(current.leads, previous.leads)} sub="Dari Geoapify dan pencarian web" />
                <Stat icon="sent" label="Pesan terkirim" value={formatNumber(current.sent)} change={delta(current.sent, previous.sent)} sub="Dicatat setelah dikirim manual" />
                <Stat
                  icon="reply"
                  label="Balasan"
                  value={formatNumber(current.replied)}
                  change={delta(current.replied, previous.replied)}
                  sub={current.sent ? `${Math.round((current.replied / current.sent) * 100)}% dari pesan terkirim` : 'Belum ada pesan terkirim'}
                />
                <Stat icon="calendar" label="Meeting" value={formatNumber(current.meetings)} change={delta(current.meetings, previous.meetings)} sub="Dijadwalkan dari balasan" />
              </div>
              <hr className="divider" />
              <div className="panel-head">
                <h3 className="label-caps">Lead ditemukan per hari</h3>
                <span className="small muted mono">{formatNumber(current.leads)} lead dalam periode</span>
              </div>
              <DailyBarChart data={period.daily.map((d) => ({ date: d.date, value: d.leads }))} unit="lead" caption="Jumlah lead yang ditemukan per hari, 30 hari terakhir" />
            </section>
          ) : (
            <div className="notice neutral">
              <Icon name="alert" size={16} />
              <span>Statistik 30 hari belum tersedia. Restart backend supaya versi terbaru dipakai, lalu muat ulang halaman ini.</span>
            </div>
          )}

          <section className="section" aria-labelledby="pipeline-title">
            <div className="section-head">
              <h2 id="pipeline-title">Pipeline lead</h2>
              <p>
                {formatNumber(byStatus.disqualified ?? 0)} tidak cocok · {formatNumber(byStatus.lost ?? 0)} gagal · rata-rata skor{' '}
                <span className="mono">{leads.average_score ?? '—'}</span>
              </p>
            </div>
            <div className="pipeline">
              {pipeline.map(([key, label, count]) => (
                <Link key={key} href={key === 'analyzed' ? '/leads?status=analyzed' : `/leads?status=${key}`}>
                  <span className="value">{formatNumber(count)}</span>
                  <span className="name">{label}</span>
                  <span className="bar" aria-hidden="true">
                    <span style={{ transform: `scaleX(${count / maxStage})` }} />
                  </span>
                </Link>
              ))}
            </div>
          </section>
        </>
      ) : null}

      <div className="cols-2">
        <section className="section" aria-labelledby="qualified-title">
          <div className="section-head">
            <h2 id="qualified-title">Lead qualified teratas</h2>
            <Link href="/leads?status=qualified&sort=score" className="link-more">
              Semua <Icon name="chevron" size={14} />
            </Link>
          </div>
          <ErrorNotice error={qualified.error} />
          <div className="panel flush">
            {qualified.data?.data.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Bisnis</th>
                      <th scope="col">Lokasi</th>
                      <th scope="col">Skor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {qualified.data.data.map((lead) => (
                      <tr key={lead.id}>
                        <td>
                          <div className="cell-title">
                            <Link href={`/leads/${lead.id}`}>{lead.business_name}</Link>
                            <span>{lead.industry ?? '—'}</span>
                          </div>
                        </td>
                        <td>{[lead.city, countryLabel(lead.country_code)].filter(Boolean).join(', ')}</td>
                        <td>
                          <ScoreBar value={lead.latest_score} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="Belum ada lead qualified">Lead masuk ke sini setelah dianalisis dan skornya mencapai batas campaign.</Empty>
            )}
          </div>
        </section>

        <section className="section" aria-labelledby="activity-title">
          <div className="section-head">
            <h2 id="activity-title">Aktivitas agent terbaru</h2>
            <Link href="/activity" className="link-more">
              Log lengkap <Icon name="chevron" size={14} />
            </Link>
          </div>
          <ErrorNotice error={runs.error} />
          <div className="panel flush">
            {runs.data?.data.length ? (
              <ul className="list padded">
                {runs.data.data.map((run) => (
                  <li key={run.id}>
                    <span className="row" style={{ justifyContent: 'space-between' }}>
                      <Link href={`/activity/${run.id}`}>{AGENT_LABEL[run.agent_name] ?? run.agent_name}</Link>
                      <StatusBadge map={RUN_STATUS} value={run.status} />
                    </span>
                    <span className="meta">
                      <span>{formatRelative(run.started_at)}</span>
                      <span>· {run.error?.message ? friendlyError(run.error) : runSummary(run)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="Belum ada aktivitas agent" />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function friendlyError(error) {
  if (/overloaded|unavailable/i.test(error.message ?? '') || error.code === 'GEMINI_OVERLOADED') return 'Model AI sedang sibuk, coba lagi nanti';
  if (/quota|rate/i.test(error.message ?? '') || /QUOTA|RATE/.test(error.code ?? '')) return 'Kuota AI habis untuk sementara';
  return error.message;
}

function runSummary(run) {
  const output = run.output ?? {};
  if (output.totals) return `${output.totals.leads_created ?? 0} lead baru`;
  if (output.total_score !== undefined) return `Skor ${output.total_score}`;
  if (output.draft_id) return 'Draft pesan dibuat';
  if (output.steps) return `${output.steps.length} langkah analisis`;
  if (output.status === 'audited') return `Website diaudit (HTTP ${output.http_status ?? '—'})`;
  if (output.status === 'no_website') return 'Tidak ada website untuk diaudit';
  if (output.analysis_id) return 'Riset selesai';
  return LEAD_STATUS[run.status]?.label ?? 'Selesai';
}
