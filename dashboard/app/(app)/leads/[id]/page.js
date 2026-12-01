import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/client';
import { Badge, Empty, ErrorNotice, ExternalLink, ScoreBar, StatusBadge } from '@/components/ui';
import { api, ApiError, load } from '@/lib/api';
import {
  AGENT_LABEL,
  BASIS_LABEL,
  countryLabel,
  CRITERIA,
  formatDateTime,
  formatDuration,
  formatRelative,
  hostOf,
  CHANNEL_LABEL,
  COMMUNICATION_EVENT,
  DRAFT_STATUS,
  draftAuthorLabel,
  LEAD_STATUS,
  methodLabel,
  NATY_SERVICE_LABEL,
  OSM_SOURCE_TYPES,
  PRIORITY,
  RUN_STATUS,
  SEVERITY,
  SOURCE_TYPE,
  SUPPRESSION_REASON,
} from '@/lib/format';
import { AnalyzeForm } from './AnalyzeForm';
import { CommunicationForm, GenerateOutreachForm } from './OutreachForms';

export async function generateMetadata({ params }) {
  const { id } = await params;
  try {
    const lead = await api.lead(id);
    return { title: lead.business_name };
  } catch {
    return { title: 'Lead' };
  }
}

const CONFIDENCE = { low: 'rendah', medium: 'sedang', high: 'tinggi' };
const WEBSITE_STATUS = { none: 'Tidak ada', unreachable: 'Tidak dapat diakses', basic: 'Dasar', adequate: 'Memadai', strong: 'Kuat', unknown: 'Tidak diketahui' };

export default async function LeadDetailPage({ params }) {
  const { id } = await params;
  let lead;
  try {
    lead = await api.lead(id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
  const runs = await load(api.runs({ lead_id: id, limit: 8 }));
  const running = (runs.data?.data ?? []).some((run) => run.status === 'running');

  const analysis = lead.latest_analysis;
  const audit = lead.latest_website_audit;
  const score = lead.latest_score;
  const evidenceText = buildEvidenceLookup({ analysis, audit, score });
  const outreach = lead.outreach;
  const drafts = outreach?.drafts ?? [];
  const pendingDraft = drafts.find((draft) => draft.status === 'pending_approval');
  const approvedDraft = drafts.find((draft) => draft.status === 'approved');
  const progress = leadProgress({ lead, analysis, approvedDraft, sent: drafts.some((d) => d.status === 'sent') });
  const defaultChannel = lead.public_email || !lead.public_phone ? 'email' : 'whatsapp';
  const next = nextStep({ lead, analysis, score, running, suppressed: outreach?.suppressed, pendingDraft, approvedDraft });

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{lead.business_name}</h1>
          <div className="row">
            <StatusBadge map={LEAD_STATUS} value={lead.status} />
            {lead.priority ? <Badge tone={PRIORITY[lead.priority]?.tone}>Prioritas {PRIORITY[lead.priority]?.label.toLowerCase()}</Badge> : null}
            <span className="muted small">
              {[lead.industry, lead.city, countryLabel(lead.country_code)].filter(Boolean).join(' · ')}
            </span>
            {lead.website_url ? (
              <ExternalLink href={lead.website_url} className="small" />
            ) : (
              <span className="tag">{analysis?.digital_presence?.website_status === 'none' ? 'Website tidak ditemukan' : 'Website belum tercatat'}</span>
            )}
            {lead.campaign_id ? (
              <Link href={`/campaigns/${lead.campaign_id}`} className="small">
                Lihat campaign
              </Link>
            ) : null}
          </div>
          {lead.address || lead.public_phone || lead.public_email ? (
            <p className="muted small">{[lead.address, lead.public_phone, lead.public_email].filter(Boolean).join(' · ')}</p>
          ) : null}
        </div>
        <AutoRefresh active={running} />
      </header>

      <ol className="steps panel" aria-label="Posisi lead dalam alur" style={{ padding: 'var(--space-3) var(--space-4)' }}>
        {PROGRESS_STEPS.map((label, index) => {
          const state = index < progress ? 'done' : index === progress ? 'current' : undefined;
          return (
            <li key={label} className={state} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="step-mark">{state === 'done' ? '✓' : index + 1}</span>
              {label}
            </li>
          );
        })}
      </ol>

      <nav className="toc" aria-label="Bagian halaman">
        <a href="#ringkasan">Ringkasan</a>
        <a href="#skor">Skor</a>
        <a href="#outreach">Outreach</a>
        <a href="#riset">Riset</a>
        <a href="#website">Website</a>
        <a href="#sumber">Sumber</a>
        <a href="#aktivitas">Aktivitas</a>
      </nav>

      <div className="split">
        <div className="stack" style={{ gap: 'var(--space-6)' }}>
          <section id="ringkasan" className="section" aria-labelledby="summary-title">
            <div className="section-head">
              <h2 id="summary-title">Ringkasan & rekomendasi</h2>
              {analysis ? (
                <p>
                  Riset {formatRelative(analysis.created_at)} · {methodLabel(analysis.model)} · keyakinan {CONFIDENCE[analysis.confidence] ?? '—'}
                </p>
              ) : null}
            </div>
            <div className="panel stack">
              {analysis ? (
                <>
                  <p>{analysis.summary ?? 'Tidak ada ringkasan.'}</p>
                  <dl className="facts-dl">
                    <dt>Jenis bisnis</dt>
                    <dd>{analysis.business_type ?? '—'}</dd>
                    <dt>Website</dt>
                    <dd>
                      {WEBSITE_STATUS[analysis.digital_presence?.website_status] ?? '—'}
                      {analysis.digital_presence?.website_notes ? <span className="muted"> — {analysis.digital_presence.website_notes}</span> : null}
                    </dd>
                    <dt>Layanan NATY</dt>
                    <dd className="row">
                      {analysis.recommended_services?.length
                        ? analysis.recommended_services.map((service) => (
                            <Badge key={service} tone="accent" plain>
                              {NATY_SERVICE_LABEL[service] ?? service}
                            </Badge>
                          ))
                        : 'Belum ada rekomendasi yang didukung bukti'}
                    </dd>
                  </dl>
                  {analysis.opportunities?.length ? (
                    <>
                      <hr className="divider" />
                      <h3>Peluang</h3>
                      <ul className="list">
                        {analysis.opportunities.map((opportunity, index) => (
                          <li key={index}>
                            <span className="row">
                              <strong>{opportunity.title}</strong>
                              <Badge tone={opportunity.priority === 'high' ? 'accent' : opportunity.priority === 'medium' ? 'warning' : 'muted'}>
                                {PRIORITY[opportunity.priority]?.label ?? opportunity.priority}
                              </Badge>
                            </span>
                            <span>{opportunity.description}</span>
                            <span className="meta">
                              {NATY_SERVICE_LABEL[opportunity.naty_service] ?? opportunity.naty_service} · bukti{' '}
                              <EvidenceRefs refs={opportunity.evidence_refs} lookup={evidenceText.research} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </>
              ) : (
                <Empty title="Lead ini belum dianalisis">Jalankan analisis untuk mengaudit website, meriset bisnis, dan menghitung skor.</Empty>
              )}
            </div>
          </section>

          <section id="outreach" className="section" aria-labelledby="outreach-title">
            <div className="section-head">
              <h2 id="outreach-title">Outreach</h2>
              <p>Draft dibuat dari peluang berbukti. Setiap pesan wajib disetujui manusia sebelum dikirim.</p>
            </div>
            <div className="panel stack">
              {outreach?.suppressed ? (
                <div className="notice error" role="alert">
                  <strong>Jangan hubungi lead ini.</strong> Masuk daftar jangan-dihubungi ({SUPPRESSION_REASON[outreach.suppressed.reason] ?? outreach.suppressed.reason}) sejak {formatDateTime(outreach.suppressed.since)}.
                </div>
              ) : null}
              {drafts.length ? (
                <ul className="list">
                  {drafts.map((draft) => (
                    <li key={draft.id}>
                      <span className="row">
                        <Link href={`/outreach/${draft.id}`}>{draft.subject ?? `Pesan ${CHANNEL_LABEL[draft.channel] ?? draft.channel}`}</Link>
                        <StatusBadge map={DRAFT_STATUS} value={draft.status} />
                      </span>
                      <span className="meta">
                        <span>{CHANNEL_LABEL[draft.channel] ?? draft.channel}</span>
                        <span>· {draftAuthorLabel(draft.generated_by_model)}</span>
                        <span>· {formatRelative(draft.created_at)}</span>
                        {draft.reviewed_by ? <span>· direview {draft.reviewed_by}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">Belum ada draft pesan untuk lead ini.</p>
              )}
              {next.kind !== 'generate' && analysis?.opportunities?.length && !outreach?.suppressed ? (
                <details className="disclosure">
                  <summary>Buat draft lain (mis. lewat channel berbeda)</summary>
                  <GenerateOutreachForm leadId={lead.id} defaultChannel={defaultChannel === 'email' ? 'whatsapp' : 'email'} primary={false} idSuffix="-extra" />
                </details>
              ) : null}
              <hr className="divider" />
              <h3>Riwayat komunikasi</h3>
              {outreach?.logs?.length ? (
                <ul className="list">
                  {outreach.logs.map((log) => (
                    <li key={log.id}>
                      <strong>{COMMUNICATION_EVENT[log.event_type] ?? log.event_type}</strong>
                      <span className="meta">
                        <span>{formatDateTime(log.occurred_at)}</span>
                        <span>· {CHANNEL_LABEL[log.channel] ?? log.channel}</span>
                        {log.details?.recorded_by ? <span>· oleh {log.details.recorded_by}</span> : null}
                      </span>
                      {log.details?.notes || log.details?.note ? <span className="small muted">{log.details.notes ?? log.details.note}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">Belum ada komunikasi tercatat.</p>
              )}
              <details className="disclosure" id="catat" open={['contacted', 'replied', 'meeting'].includes(lead.status)}>
                <summary>Catat balasan, meeting, atau opt-out</summary>
                <CommunicationForm leadId={lead.id} />
              </details>
            </div>
          </section>

          <section id="riset" className="section" aria-labelledby="research-title">
            <div className="section-head">
              <h2 id="research-title">Riset bisnis</h2>
              <p>Fakta selalu punya sumber. Asumsi ditandai terpisah dan tidak dihitung sebagai bukti.</p>
            </div>
            {analysis ? (
              <div className="panel stack">
                <p className="legend-line">
                  <span>
                    <b>V</b> fakta terverifikasi
                  </span>
                  <span>
                    <b>A</b> asumsi
                  </span>
                  <span>
                    <b>S</b> sumber (OSM / web)
                  </span>
                  <span>
                    <b>W1</b> teks website
                  </span>
                  <span>
                    <b>F</b> temuan audit
                  </span>
                </p>
                <h3>Fakta terverifikasi</h3>
                {analysis.verified_facts?.length ? (
                  <ul className="list">
                    {analysis.verified_facts.map((fact, index) => (
                      <li key={index}>
                        <span>{fact.fact}</span>
                        <span className="meta">
                          <span className="ref">V{index + 1}</span>
                          <span className="ref">{fact.source_ref}</span>
                          {fact.source_url ? <ExternalLink href={fact.source_url} className="source-link" /> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">Tidak ada fakta yang lolos pemeriksaan sumber.</p>
                )}

                <hr className="divider" />
                <h3>Asumsi</h3>
                {analysis.assumptions?.length ? (
                  <ul className="list">
                    {analysis.assumptions.map((item, index) => (
                      <li key={index}>
                        <span>{item.assumption}</span>
                        <span className="meta">
                          <span className="ref">A{index + 1}</span>
                          keyakinan {CONFIDENCE[item.confidence] ?? item.confidence} · dasar: {item.basis}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted small">Tidak ada asumsi.</p>
                )}

                {analysis.services_offered?.length || analysis.operational_needs?.length ? (
                  <>
                    <hr className="divider" />
                    <dl className="facts-dl">
                      {analysis.services_offered?.length ? (
                        <>
                          <dt>Layanan bisnis</dt>
                          <dd>{analysis.services_offered.map((service) => service.name).join(', ')}</dd>
                        </>
                      ) : null}
                      {analysis.operational_needs?.length ? (
                        <>
                          <dt>Kebutuhan operasional</dt>
                          <dd>
                            {analysis.operational_needs.map((need, index) => (
                              <span key={index} style={{ display: 'block' }}>
                                {need.need} {need.is_assumption ? <span className="muted">(asumsi)</span> : null}
                              </span>
                            ))}
                          </dd>
                        </>
                      ) : null}
                    </dl>
                  </>
                ) : null}

                {analysis.data_gaps?.length ? (
                  <>
                    <hr className="divider" />
                    <h3>Data yang belum diketahui</h3>
                    <ul className="list">
                      {analysis.data_gaps.map((gap, index) => (
                        <li key={index} className="small">
                          {gap}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}

                {analysis.digital_presence?.social_profiles?.length || analysis.digital_presence?.other_listings?.length ? (
                  <>
                    <hr className="divider" />
                    <h3>Kehadiran digital</h3>
                    <div className="row">
                      {[...(analysis.digital_presence.social_profiles ?? []), ...(analysis.digital_presence.other_listings ?? [])].map((link) => (
                        <ExternalLink key={link.url} href={link.url} className="tag">
                          {link.network ?? link.platform} · {hostOf(link.url)}
                        </ExternalLink>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              <div className="panel">
                <Empty title="Belum ada riset" />
              </div>
            )}
          </section>

          <section id="website" className="section" aria-labelledby="website-title">
            <div className="section-head">
              <h2 id="website-title">Audit website</h2>
              {audit ? <p>Diaudit {formatRelative(audit.audited_at)}</p> : null}
            </div>
            <div className="panel stack">
              {audit ? <AuditDetails audit={audit} /> : <Empty title={lead.website_url ? 'Website belum diaudit' : 'Lead ini tidak punya website yang diketahui'} />}
            </div>
          </section>

          <section id="sumber" className="section" aria-labelledby="sources-title">
            <div className="section-head">
              <h2 id="sources-title">Sumber</h2>
              <p>Dari mana lead ini ditemukan.</p>
            </div>
            <div className="panel">
              {lead.sources?.length ? (
                <ul className="list">
                  {lead.sources.map((source) => (
                    <li key={source.id}>
                      <ExternalLink href={source.source_url} className="source-link">
                        {source.raw_data?.title || source.source_url}
                      </ExternalLink>
                      {source.raw_data?.snippet ? <span className="small">{source.raw_data.snippet}</span> : null}
                      <span className="meta">
                        <span className="tag">{SOURCE_TYPE[source.source_type] ?? source.source_type}</span>
                        {source.raw_data?.query ? <span>query “{source.raw_data.query}”</span> : null}
                        {source.raw_data?.classification?.reason ? <span>· {source.raw_data.classification.reason}</span> : null}
                        <span>· {formatDateTime(source.retrieved_at)}</span>
                      </span>
                      {OSM_SOURCE_TYPES.has(source.source_type) ? (
                        <span className="meta">
                          Data © <ExternalLink href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</ExternalLink> (ODbL)
                          {source.source_type === 'geoapify' ? (
                            <>
                              · Powered by <ExternalLink href="https://www.geoapify.com/">Geoapify</ExternalLink>
                            </>
                          ) : null}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="Tidak ada sumber tercatat" />
              )}
            </div>
          </section>
        </div>

        <aside className="stack" style={{ gap: 'var(--space-5)' }}>
          <section className="next-step" aria-labelledby="next-title">
            <header>
              <span className="label-caps">Langkah berikutnya</span>
              <h2 id="next-title">{next.title}</h2>
            </header>
            <p>{next.text}</p>
            {next.kind === 'analyze' ? <AnalyzeForm leadId={lead.id} running={running} /> : null}
            {next.kind === 'generate' ? (
              <GenerateOutreachForm leadId={lead.id} defaultChannel={defaultChannel} primary={next.primary !== false} />
            ) : null}
            {next.href ? (
              <div>
                <Link href={next.href} className="button primary">
                  {next.action}
                </Link>
              </div>
            ) : null}
            {analysis && !running ? (
              <details className="disclosure">
                <summary>Analisis ulang</summary>
                <AnalyzeForm leadId={lead.id} running={running} label="Analisis ulang" showSteps primary={false} />
              </details>
            ) : null}
          </section>

          <section id="skor" className="panel stack" aria-labelledby="score-title">
            <h2 id="score-title">Skor lead</h2>
            {score ? (
              <>
                <div className="total">
                  <span className="total-value">{score.total_score}</span>
                  <span className="muted">/ 100</span>
                  <Badge tone={PRIORITY[score.priority]?.tone}>{PRIORITY[score.priority]?.label}</Badge>
                </div>
                <p className="small muted">
                  {score.reasoning?.qualified ? 'Memenuhi' : 'Di bawah'} skor minimum campaign ({score.reasoning?.min_score}). Dinilai {formatRelative(score.created_at)} · {methodLabel(score.model)}.
                </p>
                <ol className="criteria">
                  {Object.keys(CRITERIA)
                    .filter((key) => score.reasoning?.criteria?.[key])
                    .map((key) => [key, score.reasoning.criteria[key]])
                    .map(([key, item]) => (
                    <li key={key}>
                      <span className="criteria-head">
                        <span>{CRITERIA[key] ?? key}</span>
                        <span className="mono">
                          {item.points}/{item.max}
                        </span>
                      </span>
                      <ScoreBar value={item.points} max={item.max} label={`${CRITERIA[key]}: ${item.points} dari ${item.max}`} />
                      <p>{item.explanation}</p>
                      <span className="meta row small">
                        <span className="tag">{BASIS_LABEL[item.basis] ?? item.basis}</span>
                        <EvidenceRefs refs={item.evidence} lookup={evidenceText.score} />
                      </span>
                    </li>
                  ))}
                </ol>
                <p className="legend-line">
                  <span>Kode bukti:</span>
                  <span>
                    <b>V</b> fakta
                  </span>
                  <span>
                    <b>O</b> peluang
                  </span>
                  <span>
                    <b>F</b> temuan audit
                  </span>
                  <span>Arahkan kursor ke kode untuk melihat isinya.</span>
                </p>
                {score.reasoning?.notes ? <p className="small muted">Catatan: {score.reasoning.notes}</p> : null}
                <p className="small muted">{score.reasoning?.disclaimer ? 'Skor adalah estimasi peluang penjualan, bukan jaminan minat membeli.' : null}</p>
              </>
            ) : (
              <Empty title="Belum ada skor" />
            )}
          </section>

          <section id="aktivitas" className="panel stack" aria-labelledby="runs-title">
            <h2 id="runs-title">Aktivitas</h2>
            <ErrorNotice error={runs.error} />
            {runs.data?.data.length ? (
              <ul className="list">
                {runs.data.data.map((run) => (
                  <li key={run.id}>
                    <span className="row">
                      <Link href={`/activity/${run.id}`}>{AGENT_LABEL[run.agent_name] ?? run.agent_name}</Link>
                      <StatusBadge map={RUN_STATUS} value={run.status} />
                    </span>
                    <span className="meta">
                      {formatRelative(run.started_at)} · {formatDuration(run.duration_ms)}
                      {run.error?.message ? ` · ${run.error.message}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">Belum ada aktivitas.</p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

const PROGRESS_STEPS = ['Ditemukan', 'Dianalisis', 'Qualified', 'Draft disetujui', 'Dihubungi', 'Membalas', 'Meeting'];

// Index of the first step not yet reached (all steps before it are done).
function leadProgress({ lead, analysis, approvedDraft, sent }) {
  if (lead.status === 'meeting' || lead.status === 'won') return PROGRESS_STEPS.length;
  if (lead.status === 'replied') return 6;
  if (lead.status === 'contacted') return 5;
  if (approvedDraft || sent) return 4;
  if (lead.status === 'qualified') return 3;
  if (analysis) return 2;
  return 1;
}

function nextStep({ lead, analysis, score, running, suppressed, pendingDraft, approvedDraft }) {
  if (suppressed) {
    return {
      kind: 'stop',
      title: 'Jangan hubungi lead ini',
      text: `Lead ini ada di daftar jangan-dihubungi (${SUPPRESSION_REASON[suppressed.reason] ?? suppressed.reason}). Tidak ada pesan yang bisa disetujui atau dikirim.`,
    };
  }
  if (running) return { kind: 'wait', title: 'Analisis sedang berjalan', text: 'Biasanya selesai dalam 10–60 detik. Halaman ini diperbarui otomatis.' };
  if (lead.status === 'won') return { kind: 'done', title: 'Deal tercapai', text: 'Lead ini sudah jadi klien. Riwayat komunikasinya tetap tersimpan di bawah.' };
  if (lead.status === 'lost' || lead.status === 'archived') return { kind: 'done', title: 'Lead tidak dilanjutkan', text: 'Lead ini ditandai gagal atau diarsipkan.' };
  if (lead.status === 'meeting') {
    return { kind: 'log', title: 'Lanjutkan setelah meeting', text: 'Catat hasil meeting di riwayat komunikasi supaya tim tahu kelanjutannya.', href: '#catat', action: 'Catat komunikasi' };
  }
  if (lead.status === 'replied') return { kind: 'log', title: 'Jadwalkan meeting', text: 'Lead sudah membalas. Setelah meeting dijadwalkan, catat di sini.', href: '#catat', action: 'Catat meeting' };
  if (lead.status === 'contacted') {
    return {
      kind: 'log',
      title: 'Tunggu balasan',
      text: 'Pesan sudah terkirim. Kalau lead membalas, minta meeting, atau minta berhenti dihubungi, catat di sini.',
      href: '#catat',
      action: 'Catat balasan',
    };
  }
  if (approvedDraft) {
    return {
      kind: 'open',
      title: 'Kirim pesan yang sudah disetujui',
      text: 'Salin teksnya, kirim dari email atau WhatsApp Anda, lalu klik "Tandai sudah dikirim".',
      href: `/outreach/${approvedDraft.id}`,
      action: 'Buka draft',
    };
  }
  if (pendingDraft) {
    return {
      kind: 'open',
      title: 'Periksa draft pesan',
      text: 'Draft sudah dibuat dan menunggu persetujuanmu. Baca, edit bila perlu, lalu setujui atau tolak.',
      href: `/outreach/${pendingDraft.id}`,
      action: 'Buka draft',
    };
  }
  if (!analysis) {
    return { kind: 'analyze', title: 'Analisis lead ini', text: 'Agent mengecek website, meriset bisnis dari sumber publik, lalu memberi skor 0–100. Hasilnya muncul di halaman ini.' };
  }
  if (!analysis.opportunities?.length) {
    return { kind: 'none', title: 'Belum ada peluang berbukti', text: 'Pesan hanya boleh ditulis dari peluang yang ada buktinya. Coba analisis ulang nanti, atau lewati lead ini.' };
  }
  if (lead.status === 'qualified') {
    return { kind: 'generate', title: 'Buat draft pesan', text: 'Skor lead ini lolos batas campaign. Draft ditulis dari peluang yang ditemukan, lalu kamu periksa sebelum dikirim.' };
  }
  const min = score?.reasoning?.min_score;
  return {
    kind: 'generate',
    primary: false,
    title: 'Skor di bawah batas campaign',
    text: `Skor ${score?.total_score ?? '—'}${min !== undefined ? ` belum mencapai ${min}` : ''}. Biasanya lead ini dilewati, tapi kamu tetap bisa membuat draft kalau yakin.`,
  };
}

// Rule-based scores cite what they found by name instead of a V#/F# id.
const EVIDENCE_LABEL = {
  'analysis.digital_presence': 'riset kehadiran digital',
  website: 'website',
  'social profiles or listings': 'profil sosial / listing',
  location: 'lokasi',
  'contact channel': 'kontak',
  'services described': 'daftar layanan',
  'three or more sources': '3+ sumber',
};

function EvidenceRefs({ refs, lookup }) {
  if (!refs?.length) return <span className="muted">tanpa bukti</span>;
  return (
    <span className="row" style={{ gap: '4px' }}>
      {refs.map((ref) =>
        /^[A-Z]\d+$/.test(ref) ? (
          <abbr key={ref} className="ref" title={lookup[ref] ?? ref}>
            {ref}
          </abbr>
        ) : (
          <span key={ref} className="tag">
            {EVIDENCE_LABEL[ref] ?? ref}
          </span>
        ),
      )}
    </span>
  );
}

// Evidence ids are positional: V#/A#/O# index the analysis, F# the audit
// findings. Research refs (S#, W1) point at sources and are shown as-is.
function buildEvidenceLookup({ analysis, audit, score }) {
  const fromList = (prefix, items, text) => Object.fromEntries((items ?? []).map((item, i) => [`${prefix}${i + 1}`, text(item)]));
  const findings = fromList('F', audit?.findings, (f) => `${f.title} — ${f.evidence}`);
  const scoredOnSameAnalysis = score && analysis && score.analysis_id === analysis.id;
  return {
    research: { ...findings, W1: 'Teks website bisnis' },
    score: scoredOnSameAnalysis
      ? {
          ...findings,
          ...fromList('V', analysis.verified_facts, (f) => f.fact),
          ...fromList('O', analysis.opportunities, (o) => o.title),
          ...fromList('A', analysis.assumptions, (a) => `Asumsi: ${a.assumption}`),
        }
      : findings,
  };
}

function AuditDetails({ audit }) {
  const signals = audit.raw_result?.signals;
  const pagespeed = audit.performance_score !== null && audit.performance_score !== undefined;
  return (
    <>
      <dl className="facts-dl">
        <dt>URL</dt>
        <dd>
          <ExternalLink href={audit.final_url ?? audit.url} className="mono small">
            {audit.final_url ?? audit.url}
          </ExternalLink>
        </dd>
        <dt>Dapat diakses</dt>
        <dd>{audit.is_reachable === null ? 'Tidak diperiksa (robots.txt)' : audit.is_reachable ? `Ya · HTTP ${audit.http_status}` : `Tidak (${audit.error ?? 'gagal'})`}</dd>
        <dt>HTTPS</dt>
        <dd>{audit.uses_https === null ? '—' : audit.uses_https ? 'Ya' : 'Tidak'}</dd>
        <dt>Respons pertama</dt>
        <dd className="mono">{audit.response_time_ms !== null ? `${audit.response_time_ms} ms` : '—'}</dd>
        {signals ? (
          <>
            <dt>Judul halaman</dt>
            <dd>{signals.title ?? '—'}</dd>
            <dt>Platform</dt>
            <dd>{signals.platform ?? 'Tidak terdeteksi'}</dd>
            <dt>Kontak</dt>
            <dd>
              Form {signals.forms} · telepon {signals.links?.phone} · email {signals.links?.email} · WhatsApp {signals.links?.whatsapp}
            </dd>
          </>
        ) : null}
        <dt>PageSpeed (mobile)</dt>
        <dd>
          {pagespeed
            ? `Performa ${audit.performance_score} · SEO ${audit.seo_score ?? '—'} · Aksesibilitas ${audit.accessibility_score ?? '—'}`
            : 'Tidak tersedia'}
        </dd>
      </dl>
      <hr className="divider" />
      <h3>Temuan</h3>
      {audit.findings?.length ? (
        <ul className="list">
          {audit.findings.map((finding, index) => (
            <li key={`${finding.id}-${index}`}>
              <span className="row">
                <Badge tone={SEVERITY[finding.severity]?.tone}>{SEVERITY[finding.severity]?.label ?? finding.severity}</Badge>
                <strong>{finding.title}</strong>
              </span>
              <span className="meta">
                <span className="ref">F{index + 1}</span>
                {finding.evidence}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Tidak ada temuan.</p>
      )}
    </>
  );
}
