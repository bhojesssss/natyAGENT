'use client';

import { useActionState, useState } from 'react';
import { SubmitButton } from '@/components/client';
import { COUNTRIES } from '@/lib/format';
import { IndustryInput } from './IndustryInput';

function Field({ id, label, hint, error, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? (
        <span className="error" id={`${id}-error`}>
          {error}
        </span>
      ) : hint ? (
        <span className="hint">{hint}</span>
      ) : null}
    </div>
  );
}

// Used for both create and edit; `action` is a server action bound as needed.
export function CampaignForm({ action, campaign, industryOptions, submitLabel = 'Simpan' }) {
  const [state, formAction] = useActionState(action, null);
  const errors = state?.fieldErrors ?? {};
  const invalid = (key) => (errors[key] ? { 'aria-invalid': true, 'aria-describedby': `${key}-error` } : {});
  const value = (key, fallback) => state?.values?.[key] ?? fallback;
  const countryKnown = COUNTRIES.some(([code]) => code === campaign?.target_country_code);
  const [country, setCountry] = useState(() => value('target_country_code', campaign?.target_country_code ?? 'ID'));
  const [language, setLanguage] = useState(() => value('preferred_language', campaign?.preferred_language ?? ''));
  const suggestionLanguage = language || (country === 'ID' ? 'id' : 'en');

  return (
    <form action={formAction} className="form">
      <div className="form-grid">
        <Field id="name" label="Nama campaign" error={errors.name}>
          <input id="name" name="name" className="input" required maxLength={120} defaultValue={value('name', campaign?.name ?? '')} placeholder="mis. Klinik gigi Jakarta" {...invalid('name')} />
        </Field>
        <Field id="target_country_code" label="Negara target" error={errors.target_country_code}>
          <select id="target_country_code" name="target_country_code" className="select" defaultValue={value('target_country_code', campaign?.target_country_code ?? 'ID')} onChange={(event) => setCountry(event.target.value)} {...invalid('target_country_code')}>
            {COUNTRIES.map(([code, name]) => (
              <option key={code} value={code}>
                {name} ({code})
              </option>
            ))}
            {campaign && !countryKnown ? <option value={campaign.target_country_code}>{campaign.target_country_code}</option> : null}
          </select>
        </Field>
        <Field id="preferred_language" label="Bahasa outreach" error={errors.preferred_language}>
          <select id="preferred_language" name="preferred_language" className="select" defaultValue={value('preferred_language', campaign?.preferred_language ?? '')} onChange={(event) => setLanguage(event.target.value)}>
            {campaign ? null : <option value="">Otomatis (ID → Indonesia, lainnya → Inggris)</option>}
            <option value="id">Bahasa Indonesia</option>
            <option value="en">English</option>
          </select>
        </Field>
      </div>
      <div className="form-grid">
        <Field id="target_cities" label="Kota" hint="Pisahkan dengan koma. Kosongkan untuk seluruh negara." error={errors.target_cities}>
          <textarea id="target_cities" name="target_cities" className="textarea" defaultValue={value('target_cities', campaign?.target_cities?.join(', ') ?? '')} placeholder="Jakarta, Bandung, Surabaya" {...invalid('target_cities')} />
        </Field>
        <Field id="target_industries" label="Industri" error={errors.target_industries}>
          <IndustryInput
            id="target_industries"
            name="target_industries"
            defaultValue={value('target_industries', campaign?.target_industries?.join(', ') ?? '')}
            options={industryOptions}
            language={suggestionLanguage}
            invalid={Boolean(errors.target_industries)}
            describedBy={errors.target_industries ? 'target_industries-error' : undefined}
          />
        </Field>
      </div>
      <div className="form-grid">
        <Field id="lead_limit" label="Batas jumlah lead" hint="1–1000" error={errors.lead_limit}>
          <input id="lead_limit" name="lead_limit" type="number" min="1" max="1000" className="input mono" defaultValue={value('lead_limit', campaign?.lead_limit ?? 50)} {...invalid('lead_limit')} />
        </Field>
        <Field id="min_score" label="Skor minimum qualified" hint="0–100. Lead dengan skor ini ke atas jadi qualified." error={errors.min_score}>
          <input id="min_score" name="min_score" type="number" min="0" max="100" className="input mono" defaultValue={value('min_score', campaign?.min_score ?? 60)} {...invalid('min_score')} />
        </Field>
      </div>
      <Field id="description" label="Catatan (opsional)" error={errors.description}>
        <textarea id="description" name="description" className="textarea" maxLength={2000} defaultValue={value('description', campaign?.description ?? '')} />
      </Field>
      {state?.error ? (
        <div className="notice error" role="alert">
          {state.error}
        </div>
      ) : null}
      {state?.ok && state.message ? (
        <div className="notice success" role="status">
          {state.message}
        </div>
      ) : null}
      <div>
        <SubmitButton pendingText="Menyimpan…">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}
