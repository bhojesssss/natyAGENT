import { LoginForm } from './LoginForm';

export const metadata = { title: 'Masuk' };

export default async function LoginPage({ searchParams }) {
  const { next } = await searchParams;
  return (
    <main className="login">
      <section className="login-panel" aria-labelledby="login-title">
        <header>
          <span className="brand" style={{ padding: 0 }}>
            <span className="brand-mark" aria-hidden="true">
              N
            </span>
            <span className="brand-name">
              <strong>NATY</strong>
              <span className="brand-sub">Client Acquisition</span>
            </span>
          </span>
          <h1 id="login-title">Masuk ke dashboard</h1>
          <p>Khusus tim internal NATY. Nama Anda dicatat untuk setiap keputusan yang diambil di dashboard.</p>
        </header>
        <LoginForm next={typeof next === 'string' ? next : ''} />
      </section>
    </main>
  );
}
