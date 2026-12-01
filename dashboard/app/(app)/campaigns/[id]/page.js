import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/client';
import { Icon } from '@/components/icons';
import { Empty, ErrorNotice, StatusBadge } from '@/components/ui';
import { updateCampaignAction } from '@/lib/actions';
import { api, ApiError, load } from '@/lib/api';
import { CAMPAIGN_STATUS, countryLabel, formatDateTime, formatDuration, formatRelative, RUN_STATUS } from '@/lib/format';
import { CampaignForm } from '../CampaignForm';
import { DiscoverForm, StatusActions } from '../CampaignControls';

export async function generateMetadata({ params }) {
  const { id } = await params;
  try {
    return { title: (await api.campaign(id)).name };
  } catch {
    return { title: 'Campaign' };
  }
}

const STEPS = ['Atur target', 'Aktifkan', 'Cari lead', 'Analisis lead'];

// "places: Cafe @ Bandung #2" is the internal key of a Geoapify page.
function describeQuery(query) {
  const place = /^places: (.+) @ (.+) #(\d+)$/.exec(query);
  if (place) return { source: 'Peta', text: `${place[1]} di ${place[2]}${place[3] !== '1' ? ` (hal. ${place[3]})` : ''}` };
  return { source: 'Web', text: query };
}

export default async function CampaignDetailPage({ params }) {
  const { id } = await params;
  let campaign;
  try {
    campaign = await api.campaign(id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }

  const [leads, fresh, qualified, runs, industries] = await Promise.all([
    load(api.leads({ campaign_id: id, limit: 1 })),
    load(api.leads({ campaign_id: id, status: 'new', limit: 1 })),
    load(api.leads({ campaign_id: id, status: 'qualified', limit: 1 })),
    load(api.runs({ campaign_id: id, agent: 'lead_finder', limit: 10 })),
    campaign.status === 'archived' ? { data: null } : load(api.industries()),
  ]);
  const leadCount = leads.data?.pagination.total ?? 0;
  const newCount = fresh.data?.pagination.total ?? 0;
  const qualifiedCount = qualified.data?.pagination.total ?? 0;
  const running = (runs.data?.data ?? []).some((run) => run.status === 'running');
  const limitReached = leadCount >= campaign.lead_limit;
  const editable = campaign.status !== 'archived';

  let blocked = null;
  if (campaign.status === 'draft') blocked = { text: 'Campaign masih draf. Aktifkan dulu di kotak Status (kanan) supaya bisa mencari lead.' };
  else if (campaign.status === 'paused') blocked = { text: 'Campaign sedang dijeda. Klik "Lanjutkan" di kotak Status untuk mencari lagi.' };
  else if (campaign.status !== 'active') blocked = { text: 'Campaign ini sudah selesai atau diarsipkan, jadi tidak mencari lead lagi.' };
  else if (!campaign.target_industries.length) blocked = { text: 'Tambahkan minimal satu industri di pengaturan target.', fix: '#target' };
  else if (limitReached) blocked = { text: `Batas ${campaign.lead_limit} lead sudah tercapai. Naikkan batasnya di pengaturan target kalau mau mencari lagi.`, fix: '#target' };
  else if (running) blocked = { text: 'Pencarian sedang berjalan. Halaman ini diperbarui otomatis.' };

  const step = campaign.status === 'draft' ? 1 : campaign.status !== 'active' && campaign.status !== 'paused' ? 4 : leadCount === 0 ? 2 : 3;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{campaign.name}</h1>
          <div className="row">
            <StatusBadge map={CAMPAIGN_STATUS} value={campaign.status} />
            <span className="muted small">
              {countryLabel(campaign.target_country_code)} · {campaign.target_cities.join(', ') || 'semua kota'} · {campaign.target_industries.join(', ') || 'belum ada industri'} · bahasa{' '}
              {campaign.preferred_language === 'en' ? 'Inggris' : 'Indonesia'}
            </span>
          </div>
        </div>
        <AutoRefresh active={running} />
      </header>

      <ol className="steps panel" aria-label="Alur campaign" style={{ padding: 'var(--space-3) var(--space-4)' }}>
        {STEPS.map((label, index) => {
          const state = index < step ? 'done' : index === step ? 'current' : undefined;
          return (
            <li key={label} className={state} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="step-mark">{state === 'done' ? '✓' : index + 1}</span>
              {label}
            </li>
          );
        })}
      </ol>

      <div className="split">
        <div className="stack" style={{ gap: 'var(--space-5)' }}>
          <section className="section" aria-labelledby="discover-title">
            <div className="section-head">
              <h2 id="discover-title">Pencarian lead</h2>
              <Link href={`/leads?campaign_id=${campaign.id}`} className="link-more">
                Lihat {leadCount} lead <Icon name="chevron" size={14} />
              </Link>
            </div>
            <div className="panel stack" style={{ gap: 'var(--space-4)' }}>
              <div className="stack" style={{ gap: 'var(--space-2)' }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small">
                    <strong className="mono">{leadCount}</strong> dari <span className="mono">{campaign.lead_limit}</span> lead
                  </span>
                  <span className="small muted">
                    <span className="mono">{qualifiedCount}</span> qualified · skor minimum <span className="mono">{campaign.min_score}</span>
                  </span>
                </div>
                <span className="meter" aria-hidden="true">
                  <span style={{ transform: `scaleX(${Math.min(1, leadCount / campaign.lead_limit)})` }} />
                </span>
              </div>
              {blocked ? (
                <div className="notice neutral">
                  <Icon name="alert" size={16} />
                  <span>
                    {blocked.text}
                    {blocked.fix ? (
                      <>
                        {' '}
                        <a href={blocked.fix}>Buka pengaturan target</a>
                      </>
                    ) : null}
                  </span>
                </div>
              ) : null}
              <DiscoverForm campaignId={campaign.id} disabled={Boolean(blocked)} />
              {newCount ? (
                <div className="notice info">
                  <Icon name="analyze" size={16} />
                  <span>
                    {newCount} lead dari campaign ini belum dianalisis. <Link href={`/leads?campaign_id=${campaign.id}&status=new`}>Buka daftarnya</Link>, lalu analisis satu per satu.
                  </span>
                </div>
              ) : null}
            </div>
          </section>

          <section className="section" aria-labelledby="runs-title">
            <div className="section-head">
              <h2 id="runs-title">Riwayat pencarian</h2>
              <p>Peta = Geoapify / OpenStreetMap · Web = Tavily</p>
            </div>
            <ErrorNotice error={runs.error} />
            <div className="panel flush">
              {runs.data?.data.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">Mulai</th>
                        <th scope="col">Status</th>
                        <th scope="col">Yang dicari</th>
                        <th scope="col" className="num">
                          Lead baru
                        </th>
                        <th scope="col" className="num">
                          Duplikat
                        </th>
                        <th scope="col">Durasi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.data.data.map((run) => (
                        <tr key={run.id}>
                          <td className="nowrap">
                            <Link href={`/activity/${run.id}`}>{formatDateTime(run.started_at)}</Link>
                          </td>
                          <td>
                            <StatusBadge map={RUN_STATUS} value={run.status} />
                          </td>
                          <td className="small">
                            <span className="stack" style={{ gap: 2 }}>
                              {(run.input?.queries ?? []).map((query) => {
                                const q = describeQuery(query);
                                return (
                                  <span key={query}>
                                    <span className="tag">{q.source}</span> {q.text}
                                  </span>
                                );
                              })}
                            </span>
                          </td>
                          <td className="num">{run.output?.totals?.leads_created ?? '—'}</td>
                          <td className="num">{run.output?.totals?.duplicates ?? '—'}</td>
                          <td className="muted nowrap">{formatDuration(run.duration_ms)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="Belum pernah mencari lead">Aktifkan campaign, lalu klik “Cari lead”.</Empty>
              )}
            </div>
          </section>
        </div>

        <aside className="stack" style={{ gap: 'var(--space-5)' }}>
          <section className="panel stack" aria-labelledby="status-title">
            <div className="panel-head">
              <h2 id="status-title">Status</h2>
              <StatusBadge map={CAMPAIGN_STATUS} value={campaign.status} />
            </div>
            <StatusActions campaignId={campaign.id} status={campaign.status} />
          </section>

          <section className="panel stack" id="target" aria-labelledby="target-title">
            <h2 id="target-title">Pengaturan target</h2>
            {editable ? (
              <details className="disclosure" open={campaign.status === 'draft' || !campaign.target_industries.length}>
                <summary>Ubah negara, kota, industri, batas lead</summary>
                <CampaignForm action={updateCampaignAction.bind(null, campaign.id)} campaign={campaign} industryOptions={industries.data} submitLabel="Simpan perubahan" />
              </details>
            ) : (
              <p className="muted small">Campaign yang diarsipkan tidak bisa diubah.</p>
            )}
            <p className="small muted">
              Dibuat {formatRelative(campaign.created_at)} · diperbarui {formatRelative(campaign.updated_at)}
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
