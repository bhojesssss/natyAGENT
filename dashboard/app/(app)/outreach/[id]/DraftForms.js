'use client';

import { useActionState } from 'react';
import { SubmitButton } from '@/components/client';
import { draftDecisionAction, updateDraftAction } from '@/lib/actions';

function Notice({ state }) {
  if (state?.error) {
    return (
      <div className="notice error" role="alert">
        {state.error}
      </div>
    );
  }
  if (state?.ok && state.message) {
    return (
      <div className="notice success" role="status">
        {state.message}
      </div>
    );
  }
  return null;
}

export function DraftEditor({ draft }) {
  const [state, action] = useActionState(updateDraftAction.bind(null, draft.id), null);
  const value = (key, fallback) => state?.values?.[key] ?? fallback ?? '';
  const errors = state?.fieldErrors ?? {};
  const isEmail = draft.channel === 'email';
  return (
    <form action={action} className="form">
      <div className="field">
        <label htmlFor="recipient">{isEmail ? 'Email penerima' : 'Nomor WhatsApp penerima'}</label>
        <input
          id="recipient"
          name="recipient"
          className="input"
          defaultValue={value('recipient', draft.recipient)}
          placeholder={isEmail ? 'nama@bisnis.co.id' : '+62812…'}
          aria-invalid={errors.recipient ? true : undefined}
          aria-describedby={errors.recipient ? 'recipient-error' : 'recipient-hint'}
        />
        {errors.recipient ? (
          <span className="error" id="recipient-error">
            {errors.recipient}
          </span>
        ) : (
          <span className="hint" id="recipient-hint">
            {draft.recipient ? 'Diambil dari data publik bisnis. Periksa kembali sebelum menyetujui.' : 'Belum ada kontak publik yang tercatat. Isi kontak resmi bisnis.'}
          </span>
        )}
      </div>
      {isEmail ? (
        <div className="field">
          <label htmlFor="subject">Subjek</label>
          <input id="subject" name="subject" className="input" maxLength={200} defaultValue={value('subject', draft.subject)} />
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="body">Isi pesan</label>
        <textarea id="body" name="body" className="textarea message-input" maxLength={5000} required defaultValue={value('body', draft.body)} />
        <span className="hint">Kalimat opt-out di akhir pesan wajib dipertahankan.</span>
      </div>
      <Notice state={state} />
      <div>
        <SubmitButton pendingText="Menyimpan…" className="button">
          Simpan perubahan
        </SubmitButton>
      </div>
    </form>
  );
}

export function ApproveForm({ draftId, disabled }) {
  const [state, action] = useActionState(draftDecisionAction.bind(null, draftId), null);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="action" value="approve" />
      <label className="guard">
        <input type="checkbox" required disabled={disabled} />
        <span>Saya sudah membaca pesan ini, isinya benar, dan penerimanya tepat.</span>
      </label>
      <div>
        <SubmitButton pendingText="Menyetujui…" disabled={disabled}>
          Setujui pesan
        </SubmitButton>
      </div>
      <Notice state={state} />
    </form>
  );
}

export function RejectForm({ draftId }) {
  const [state, action] = useActionState(draftDecisionAction.bind(null, draftId), null);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="action" value="reject" />
      <div className="field">
        <label htmlFor="reason">Alasan menolak</label>
        <input id="reason" name="reason" className="input" required minLength={3} maxLength={500} placeholder="mis. terlalu umum, lead kurang cocok" />
      </div>
      <div>
        <SubmitButton pendingText="Menolak…" className="button danger">
          Tolak draft
        </SubmitButton>
      </div>
      <Notice state={state} />
    </form>
  );
}

// Every automatic send is a separate, deliberate click after approval.
export function SendForm({ draftId, recipient, from, disabled, retry = false }) {
  const [state, action] = useActionState(draftDecisionAction.bind(null, draftId), null);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="action" value="send" />
      <label className="guard">
        <input type="checkbox" required disabled={disabled} />
        <span>
          Kirim sekarang ke <strong className="mono">{recipient}</strong> dari <span className="mono">{from}</span>.
        </span>
      </label>
      <div>
        <SubmitButton pendingText="Mengirim… (bisa sampai 1 menit)" disabled={disabled}>
          {retry ? 'Kirim ulang email' : 'Kirim email sekarang'}
        </SubmitButton>
      </div>
      {/* After a failed attempt the page shows it from the history, with the reason. */}
      {state?.code === 'SEND_FAILED' || state?.code === 'SEND_UNCERTAIN' ? null : <Notice state={state} />}
    </form>
  );
}

export function MarkSentForm({ draftId, channelLabel }) {
  const [state, action] = useActionState(draftDecisionAction.bind(null, draftId), null);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="action" value="mark-sent" />
      <div className="field">
        <label htmlFor="note">Catatan (opsional)</label>
        <input id="note" name="note" className="input" maxLength={500} placeholder={`mis. dikirim lewat ${channelLabel} pribadi`} />
      </div>
      <div>
        <SubmitButton pendingText="Mencatat…">Tandai sudah dikirim</SubmitButton>
      </div>
      <Notice state={state} />
    </form>
  );
}
