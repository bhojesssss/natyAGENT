import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh, CopyButton } from '@/components/client';
import { Badge, StatusBadge } from '@/components/ui';
import { api, ApiError, load } from '@/lib/api';
import { CHANNEL_LABEL, COMMUNICATION_EVENT, DRAFT_STATUS, draftAuthorLabel, formatDateTime, formatRelative, LOG_PROVIDER, sendFailureHint, SUPPRESSION_REASON } from '@/lib/format';
import { ApproveForm, DraftEditor, MarkSentForm, RejectForm, SendForm } from './DraftForms';

const DRAFT_STEPS = ['Periksa & edit', 'Setujui', 'Kirim', 'Tercatat terkirim'];
const STEP_INDEX = { pending_approval: 0, approved: 2, sending: 2, failed: 2, sent: DRAFT_STEPS.length };

const SENDING_WARNINGS = {
  company_address_missing: 'Alamat perusahaan (OUTREACH_COMPANY_ADDRESS) belum diisi. Beberapa negara mewajibkan alamat fisik di email promosi.',
  generic_sender_name: 'Nama pengirim masih "Tim NATY". Email dari nama orang biasanya lebih dipercaya, isi OUTREACH_SENDER_NAME.',
};

export async function generateMetadata({ params }) {
  const { id } = await params;
  try {
    const draft = await api.draft(id);
    return { title: `Draft · ${draft.lead?.business_name ?? 'Outreach'}` };
  } catch {
    return { title: 'Draft outreach' };
  }
}

function ManualSend({ draft, channel, copyText }) {
  return (
    <div className="stack">
      <ol className="small muted" style={{ margin: 0, paddingLeft: '1.1rem', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <li>Salin teksnya dengan tombol di bawah.</li>
        <li>
          Kirim dari {channel} Anda ke <span className="mono">{draft.recipient}</span>.
        </li>
        <li>Kembali ke sini dan klik “Tandai sudah dikirim”.</li>
      </ol>
      <div>
        <CopyButton text={copyText} label={draft.subject ? 'Salin subjek + isi' : 'Salin teks'} />
      </div>
      {draft.suppressed ? null : <MarkSentForm draftId={draft.id} channelLabel={channel} />}
    </div>
  );
}

function LastFailure({ log }) {
  const uncertain = log.details?.delivered === 'unknown';
  return (
    <div className="notice error" role="status">
      <div>
        <strong>{uncertain ? 'Belum pasti terkirim.' : 'Percobaan kirim terakhir gagal.'}</strong> {formatDateTime(log.occurred_at)}
        {uncertain ? null : <div>{sendFailureHint(log.details)}</div>}
        {log.details?.message ? <div className="failure-detail mono">{log.details.message}</div> : null}
      </div>
    </div>
  );
}

export default async function DraftPage({ params }) {
  const { id } = await params;
  let draft;
  try {
    draft = await api.draft(id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
  const sending = (await load(api.sendingStatus())).data;

  const channel = CHANNEL_LABEL[draft.channel] ?? draft.channel;
  const { status } = draft;
  const pending = status === 'pending_approval';
  const approved = status === 'approved';
  const decided = ['sent', 'rejected', 'cancelled'].includes(status);
  const edited = draft.original_body && draft.original_body !== draft.body;
  const copyText = draft.subject ? `${draft.subject}\n\n${draft.body}` : draft.body;
  const stepIndex = STEP_INDEX[status] ?? -1;
  const lastLog = draft.logs?.[0];
  const lastFailure = lastLog?.event_type === 'failed' ? lastLog : null;
  const sentLog = draft.logs?.find((log) => log.event_type === 'sent');
  const canAutoSend = draft.channel === 'email' && Boolean(sending?.available) && !draft.suppressed;
  const quotaLeft = sending?.remaining ?? 0;

  let autoSendNote = null;
  if (draft.channel !== 'email') autoSendNote = `Pesan ${channel} selalu dikirim manual.`;
  else if (sending && !sending.enabled) autoSendNote = 'Pengiriman email otomatis belum aktif, jadi kirim manual dulu.';
  else if (sending && !sending.configured) autoSendNote = 'Pengiriman otomatis sudah dinyalakan tapi SMTP belum diatur, jadi kirim manual dulu.';

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{draft.subject ?? `Pesan ${channel} untuk ${draft.lead?.business_name ?? 'lead'}`}</h1>
          <div className="row">
            <StatusBadge map={DRAFT_STATUS} value={status} />
            <Badge tone="muted" plain>
              {channel} · {draft.language === 'id' ? 'Bahasa Indonesia' : 'English'}
            </Badge>
            <span className="muted small">
              {draftAuthorLabel(draft.generated_by_model)} · dibuat {formatRelative(draft.created_at)}
            </span>
            {draft.lead ? (
              <Link href={`/leads/${draft.lead_id}`} className="small">
                Lead: {draft.lead.business_name}
              </Link>
            ) : null}
          </div>
        </div>
      </header>

      {stepIndex >= 0 ? (
        <ol className="steps panel" aria-label="Alur persetujuan pesan" style={{ padding: 'var(--space-3) var(--space-4)' }}>
          {DRAFT_STEPS.map((label, index) => {
            const state = index < stepIndex ? 'done' : index === stepIndex ? 'current' : undefined;
            return (
              <li key={label} className={state} aria-current={state === 'current' ? 'step' : undefined}>
                <span className="step-mark">{state === 'done' ? '✓' : index + 1}</span>
                {label}
              </li>
            );
          })}
        </ol>
      ) : null}

      {draft.suppressed ? (
        <div className="notice error" role="alert">
          <strong>Jangan hubungi lead ini.</strong> Lead atau penerimanya ada di daftar jangan-dihubungi ({SUPPRESSION_REASON[draft.suppressed.reason] ?? draft.suppressed.reason}). Pesan tidak bisa disetujui,
          dikirim, atau dicatat terkirim.
        </div>
      ) : null}

      <div className="split reading-first">
        <section className="section" aria-labelledby="message-title">
          <div className="section-head">
            <h2 id="message-title">{pending ? 'Periksa dan edit pesan' : 'Pesan'}</h2>
            {edited ? <p>Sudah diedit dari versi yang dibuat sistem.</p> : null}
          </div>
          <div className="panel stack">
            {pending ? (
              <DraftEditor draft={draft} />
            ) : (
              <>
                <dl className="facts-dl">
                  <dt>Penerima</dt>
                  <dd className="mono">{draft.recipient ?? '—'}</dd>
                  {canAutoSend || sentLog?.provider === 'smtp' ? (
                    <>
                      <dt>Pengirim</dt>
                      <dd className="mono">{sending?.from ?? '—'}</dd>
                    </>
                  ) : null}
                </dl>
                {draft.subject ? <div className="message-subject">{draft.subject}</div> : null}
                <div className="message">{draft.body}</div>
              </>
            )}
          </div>
        </section>

        <aside className="stack" style={{ gap: 'var(--space-6)' }}>
          {pending ? (
            <>
              <section className="panel stack" aria-labelledby="approve-title">
                <h2 id="approve-title">Persetujuan</h2>
                <p className="small muted">Simpan perubahan terlebih dahulu. Setelah disetujui, pesan tidak bisa diedit lagi dan belum terkirim sampai Anda mengirimnya.</p>
                <ApproveForm draftId={draft.id} disabled={Boolean(draft.suppressed)} />
              </section>
              <section className="panel stack" aria-labelledby="reject-title">
                <h2 id="reject-title">Tolak</h2>
                <p className="small muted">Kalau pesannya tidak cocok atau lead-nya tidak layak dihubungi. Alasannya dicatat.</p>
                <RejectForm draftId={draft.id} />
              </section>
            </>
          ) : null}

          {approved ? (
            <section className="panel stack" aria-labelledby="send-title">
              <h2 id="send-title">Kirim pesan</h2>
              {lastFailure ? <LastFailure log={lastFailure} /> : null}
              {canAutoSend ? (
                <>
                  <p className="small muted">
                    Email dikirim langsung dari <span className="mono">{sending.from}</span>, tanpa pelacak buka atau klik. Sisa kuota 24 jam: <strong>{quotaLeft}</strong> dari{' '}
                    {sending.daily_limit}.
                  </p>
                  {quotaLeft <= 0 ? (
                    <div className="notice warning" role="status">
                      Batas harian sudah tercapai. Coba lagi nanti, atau kirim manual.
                    </div>
                  ) : null}
                  <SendForm draftId={draft.id} recipient={draft.recipient} from={sending.from} disabled={quotaLeft <= 0} />
                  {(sending.warnings ?? []).map((warning) =>
                    SENDING_WARNINGS[warning] ? (
                      <p key={warning} className="small muted">
                        {SENDING_WARNINGS[warning]}
                      </p>
                    ) : null,
                  )}
                  <details className="disclosure">
                    <summary>Kirim manual saja</summary>
                    <ManualSend draft={draft} channel={channel} copyText={copyText} />
                  </details>
                </>
              ) : (
                <>
                  <ManualSend draft={draft} channel={channel} copyText={copyText} />
                  {autoSendNote ? (
                    <p className="small muted">
                      {autoSendNote} {draft.channel === 'email' ? <Link href="/panduan#kirim-otomatis">Cara mengaktifkan</Link> : null}
                    </p>
                  ) : null}
                </>
              )}
              <p className="small muted">
                Disetujui oleh <strong>{draft.reviewed_by}</strong> {formatRelative(draft.reviewed_at)}.
              </p>
              <details className="disclosure">
                <summary>Batal kirim (tolak draft)</summary>
                <RejectForm draftId={draft.id} />
              </details>
            </section>
          ) : null}

          {status === 'sending' ? (
            <section className="panel stack" aria-labelledby="sending-title">
              <h2 id="sending-title">Sedang dikirim</h2>
              <p className="small muted">Email sedang dikirim ke server. Halaman ini diperbarui otomatis.</p>
              <AutoRefresh active />
            </section>
          ) : null}

          {status === 'failed' ? (
            <section className="panel stack" aria-labelledby="failed-title">
              <h2 id="failed-title">Cek dulu sebelum mengirim lagi</h2>
              {lastFailure ? <LastFailure log={lastFailure} /> : null}
              <p className="small muted">Koneksi ke server email terputus di tengah pengiriman, jadi emailnya mungkin sudah sampai, mungkin juga belum.</p>
              <ol className="small muted" style={{ margin: 0, paddingLeft: '1.1rem', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <li>
                  Buka folder Terkirim di <span className="mono">{sending?.from ?? 'mailbox pengirim'}</span>.
                </li>
                <li>Kalau emailnya ada, klik “Tandai sudah dikirim”.</li>
                <li>Kalau tidak ada, kirim ulang.</li>
              </ol>
              {draft.suppressed ? null : <MarkSentForm draftId={draft.id} channelLabel={channel} />}
              {canAutoSend ? (
                <details className="disclosure">
                  <summary>Tidak ada di folder Terkirim? Kirim ulang</summary>
                  <SendForm draftId={draft.id} recipient={draft.recipient} from={sending.from} disabled={quotaLeft <= 0} retry />
                </details>
              ) : null}
              <details className="disclosure">
                <summary>Batal kirim (tolak draft)</summary>
                <RejectForm draftId={draft.id} />
              </details>
            </section>
          ) : null}

          {decided ? (
            <section className="panel stack" aria-labelledby="review-title">
              <h2 id="review-title">Keputusan</h2>
              <dl className="facts-dl">
                <dt>Status</dt>
                <dd>{DRAFT_STATUS[status]?.label ?? status}</dd>
                <dt>Direview oleh</dt>
                <dd>{draft.reviewed_by ?? '—'}</dd>
                <dt>Waktu</dt>
                <dd>{draft.reviewed_at ? formatDateTime(draft.reviewed_at) : '—'}</dd>
                {draft.rejection_reason ? (
                  <>
                    <dt>Alasan</dt>
                    <dd>{draft.rejection_reason}</dd>
                  </>
                ) : null}
                {draft.sent_at ? (
                  <>
                    <dt>Terkirim</dt>
                    <dd>
                      {formatDateTime(draft.sent_at)}
                      {sentLog ? ` · ${LOG_PROVIDER[sentLog.provider] ?? sentLog.provider}` : ''}
                    </dd>
                  </>
                ) : null}
              </dl>
            </section>
          ) : null}

          <section className="panel stack" aria-labelledby="history-title">
            <h2 id="history-title">Riwayat</h2>
            {draft.logs?.length ? (
              <ul className="list">
                {draft.logs.map((log) => {
                  const actor = log.details?.recorded_by ?? log.details?.sent_by ?? log.details?.attempted_by;
                  return (
                    <li key={log.id}>
                      <strong>{COMMUNICATION_EVENT[log.event_type] ?? log.event_type}</strong>
                      <span className="meta">
                        <span>{formatDateTime(log.occurred_at)}</span>
                        {actor ? <span>· oleh {actor}</span> : null}
                        {log.provider ? (
                          <span className="tag">{log.provider === 'smtp' && log.event_type === 'failed' ? 'percobaan otomatis' : (LOG_PROVIDER[log.provider] ?? log.provider)}</span>
                        ) : null}
                      </span>
                      {log.details?.note || log.details?.notes ? <span className="small muted">{log.details.note ?? log.details.notes}</span> : null}
                      {log.event_type === 'failed' && log.details?.message ? (
                        <span className="small muted">
                          {log.details.delivered === 'unknown' ? 'Status tidak pasti. ' : 'Tidak terkirim. '}
                          {log.details.message}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="small muted">Belum ada kejadian tercatat untuk pesan ini.</p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
