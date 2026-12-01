'use client';

import { useActionState } from 'react';
import { SubmitButton } from '@/components/client';
import { campaignTransitionAction, discoverLeadsAction } from '@/lib/actions';
import { CAMPAIGN_ACTIONS } from '@/lib/format';

const ACTION_HINT = {
  activate: 'Mulai mencari lead dengan target ini.',
  pause: 'Hentikan sementara. Lead yang sudah ada tetap tersimpan.',
  resume: 'Lanjutkan pencarian lead.',
  complete: 'Target tercapai. Campaign tidak dipakai mencari lagi.',
  archive: 'Sembunyikan dari daftar. Tidak bisa diubah lagi.',
};

export function StatusActions({ campaignId, status }) {
  const [state, action] = useActionState(campaignTransitionAction.bind(null, campaignId), null);
  const available = Object.entries(CAMPAIGN_ACTIONS).filter(([, rule]) => rule.from.includes(status));
  if (!available.length) return <p className="small muted">Campaign yang diarsipkan tidak bisa diubah.</p>;
  return (
    <form action={action} className="stack">
      <ul className="list">
        {available.map(([key, rule]) => (
          <li key={key} className="row" style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'nowrap' }}>
            <span className="small muted">{ACTION_HINT[key]}</span>
            <SubmitButton name="action" value={key} className={key === 'activate' || key === 'resume' ? 'button primary' : key === 'archive' ? 'button danger' : 'button'} pendingText="…">
              {rule.label}
            </SubmitButton>
          </li>
        ))}
      </ul>
      {state?.error ? (
        <div className="notice error" role="alert">
          {state.error}
        </div>
      ) : null}
    </form>
  );
}

export function DiscoverForm({ campaignId, disabled }) {
  const [state, action] = useActionState(discoverLeadsAction.bind(null, campaignId), null);
  return (
    <form action={action} className="stack">
      <div className="row" style={{ alignItems: 'end' }}>
        <div className="field" style={{ width: 'auto' }}>
          <label htmlFor="max_queries">Jumlah pencarian sekaligus</label>
          <select id="max_queries" name="max_queries" className="select" defaultValue="3" style={{ width: 'auto' }} disabled={disabled}>
            {[1, 2, 3, 5, 10].map((n) => (
              <option key={n} value={n}>
                {n} pencarian
              </option>
            ))}
          </select>
        </div>
        <SubmitButton pendingText="Memulai…" disabled={disabled}>
          Cari lead
        </SubmitButton>
      </div>
      <p className="small muted">
        Satu pencarian = satu kombinasi industri dan kota. Pencarian peta (Geoapify) tidak memakai kuota AI; pencarian web memakai 1 kredit Tavily dan 1 permintaan Gemini. Kombinasi yang
        sudah dipakai tidak diulang.
      </p>
      {state?.error ? (
        <div className="notice error" role="alert">
          {state.error}
        </div>
      ) : null}
      {state?.ok ? (
        <div className="notice success" role="status">
          {state.message}
        </div>
      ) : null}
    </form>
  );
}
