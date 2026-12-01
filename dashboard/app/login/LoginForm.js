'use client';

import { useActionState } from 'react';
import { SubmitButton } from '@/components/client';
import { login } from '@/lib/actions';

export function LoginForm({ next }) {
  const [state, action] = useActionState(login, null);
  return (
    <form action={action} className="form">
      <input type="hidden" name="next" value={next} />
      <div className="field">
        <label htmlFor="name">Nama</label>
        <input id="name" name="name" className="input" autoComplete="name" required maxLength={60} defaultValue={state?.name ?? ''} />
      </div>
      <div className="field">
        <label htmlFor="password">Password tim</label>
        <input id="password" name="password" type="password" className="input" autoComplete="current-password" required />
      </div>
      {state?.error ? (
        <div className="notice error" role="alert">
          {state.error}
        </div>
      ) : null}
      <SubmitButton pendingText="Memeriksa…">Masuk</SubmitButton>
    </form>
  );
}
