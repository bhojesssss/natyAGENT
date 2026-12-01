import Link from 'next/link';
import { Empty, ErrorNotice, Pagination, StatusBadge } from '@/components/ui';
import { api, load, loadSummary } from '@/lib/api';
import { CHANNEL_LABEL, DRAFT_STATUS, formatRelative } from '@/lib/format';

export const metadata = { title: 'Outreach' };

const LIMIT = 25;
const TABS = [
  ['pending_approval', 'Menunggu persetujuan'],
  ['approved', 'Disetujui, belum dikirim'],
  ['failed', 'Gagal kirim'],
  ['sent', 'Terkirim'],
  ['rejected', 'Ditolak'],
  ['cancelled', 'Dibatalkan'],
];

const ATTENTION = new Set(['pending_approval', 'approved', 'failed']);

const preview = (text) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 110);

export default async function OutreachPage({ searchParams }) {
  const raw = await searchParams;
  const status = typeof raw.status === 'string' && DRAFT_STATUS[raw.status] ? raw.status : 'pending_approval';
  const offset = Math.max(0, Number(raw.offset) || 0);
  const [result, summary] = await Promise.all([load(api.drafts({ status, limit: LIMIT, offset })), loadSummary()]);
  const counts = summary.data?.outreach?.drafts_by_status ?? {};
  const rows = result.data?.data ?? [];
  const total = result.data?.pagination?.total ?? 0;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Draft pesan</h1>
          <p>Tidak ada pesan yang keluar tanpa persetujuan. Alurnya: periksa dan edit → setujui → kirim (email otomatis dari dashboard, atau manual lalu tandai terkirim).</p>
        </div>
      </header>

      <nav className="tabs" aria-label="Status draft">
        {TABS.map(([value, label]) => (
          <Link key={value} href={`/outreach?status=${value}`} aria-current={value === status ? 'page' : undefined}>
            {label}
            {counts[value] ? <span className={`count ${ATTENTION.has(value) ? 'attention' : ''}`}>{counts[value]}</span> : null}
          </Link>
        ))}
      </nav>

      <ErrorNotice error={result.error} />

      <div className="panel flush">
        {rows.length ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">Draft outreach berstatus {DRAFT_STATUS[status].label}</caption>
                <thead>
                  <tr>
                    <th scope="col">Lead</th>
                    <th scope="col">Pesan</th>
                    <th scope="col">Channel</th>
                    <th scope="col">Status</th>
                    <th scope="col">Dibuat</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((draft) => (
                    <tr key={draft.id}>
                      <td>
                        <div className="cell-title">
                          <Link href={`/outreach/${draft.id}`}>{draft.lead?.business_name ?? 'Lead'}</Link>
                          <span className="muted small">{draft.lead?.city ?? ''}</span>
                        </div>
                      </td>
                      <td className="small message-cell">
                        {draft.subject ? <strong>{draft.subject}</strong> : null}
                        <div className="muted">{preview(draft.body)}…</div>
                      </td>
                      <td className="nowrap">{CHANNEL_LABEL[draft.channel] ?? draft.channel}</td>
                      <td className="nowrap">
                        <StatusBadge map={DRAFT_STATUS} value={draft.status} />
                      </td>
                      <td className="muted small nowrap">
                        {formatRelative(draft.created_at)}
                        <div>{draft.generated_by_model?.startsWith('template') ? 'template' : 'ditulis AI'}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pathname="/outreach" searchParams={{ status }} total={total} limit={LIMIT} offset={offset} />
          </>
        ) : (
          <Empty title={status === 'pending_approval' ? 'Tidak ada draft yang menunggu persetujuan' : 'Belum ada draft di sini'}>
            Draft dibuat dari halaman lead: buka lead qualified, lalu klik “Buat draft pesan”. <Link href="/leads?status=qualified&sort=score">Lihat lead qualified</Link>
          </Empty>
        )}
      </div>
    </div>
  );
}
