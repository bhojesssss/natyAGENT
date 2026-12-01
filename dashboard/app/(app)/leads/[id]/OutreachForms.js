'use client';

import { useActionState } from 'react';
import { SubmitButton } from '@/components/client';
import { generateOutreachAction, recordCommunicationAction } from '@/lib/actions';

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

export function GenerateOutreachForm({ leadId, defaultChannel, disabled, disabledReason, primary = true, idSuffix = '' }) {
  const [state, action] = useActionState(generateOutreachAction.bind(null, leadId), null);
  const selectId = `channel${idSuffix}`;
  return (
    <form action={action} className="stack">
      <div className="row">
        <label htmlFor={selectId} className="small muted">
          Kirim lewat
        </label>
        <select id={selectId} name="channel" className="select" defaultValue={defaultChannel} disabled={disabled} style={{ width: 'auto' }}>
          <option value="email">Email</option>
          <option value="whatsapp">WhatsApp</option>
        </select>
      </div>
      <div>
        <SubmitButton pendingText="Menulis draft… (±30 detik)" disabled={disabled} className={`button ${primary ? 'primary' : ''}`}>
          Buat draft pesan
        </SubmitButton>
      </div>
      {disabled && disabledReason ? <p className="small muted">{disabledReason}</p> : <p className="small muted">Draft tidak langsung terkirim. Kamu akan membaca dan menyetujuinya dulu.</p>}
      <Notice state={state} />
    </form>
  );
}

const EVENTS = [
  ['replied', 'Lead membalas'],
  ['meeting_booked', 'Meeting dijadwalkan'],
  ['opt_out', 'Minta tidak dihubungi (opt-out)'],
  ['bounced', 'Email tidak terkirim (bounce)'],
  ['note', 'Catatan lain'],
];

export function CommunicationForm({ leadId }) {
  const [state, action] = useActionState(recordCommunicationAction.bind(null, leadId), null);
  return (
    <form action={action} className="form">
      <div className="form-grid">
        <div className="field">
          <label htmlFor="event_type">Kejadian</label>
          <select id="event_type" name="event_type" className="select" defaultValue="replied">
            {EVENTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="comm-channel">Lewat</label>
          <select id="comm-channel" name="channel" className="select" defaultValue="email">
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="linkedin">LinkedIn</option>
            <option value="other">Lainnya</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="notes">Catatan (opsional)</label>
        <textarea id="notes" name="notes" className="textarea" maxLength={1000} placeholder="mis. minta jadwal hari Jumat, minta penawaran" />
        <span className="hint">Opt-out memasukkan lead ke daftar jangan-dihubungi dan membatalkan draft yang masih terbuka.</span>
      </div>
      <Notice state={state} />
      <div>
        <SubmitButton pendingText="Mencatat…" className="button">
          Catat
        </SubmitButton>
      </div>
    </form>
  );
}
