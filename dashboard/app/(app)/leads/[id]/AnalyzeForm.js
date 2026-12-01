'use client';

import { useActionState } from 'react';
import { SubmitButton } from '@/components/client';
import { analyzeLeadAction } from '@/lib/actions';

const STEPS = [
  ['website_analysis', 'Audit website'],
  ['business_research', 'Riset bisnis'],
  ['lead_scoring', 'Skor'],
];

export function AnalyzeForm({ leadId, running, label = 'Jalankan analisis', showSteps = false, primary = true }) {
  const [state, action] = useActionState(analyzeLeadAction.bind(null, leadId), null);
  return (
    <form action={action} className="stack">
      {showSteps ? (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 'var(--space-2)' }}>
          <legend className="small muted" style={{ marginBottom: 'var(--space-2)' }}>
            Langkah yang dijalankan ulang:
          </legend>
          <div className="checkbox-row">
            {STEPS.map(([value, stepLabel]) => (
              <label key={value}>
                <input type="checkbox" name="steps" value={value} defaultChecked />
                {stepLabel}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        STEPS.map(([value]) => <input key={value} type="hidden" name="steps" value={value} />)
      )}
      <div>
        <SubmitButton pendingText="Memulai…" disabled={running} className={`button ${primary ? 'primary' : ''}`}>
          {running ? 'Analisis sedang berjalan' : label}
        </SubmitButton>
      </div>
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
