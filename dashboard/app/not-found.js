import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="login">
      <section className="login-panel">
        <h1>Tidak ditemukan</h1>
        <p className="muted">Data atau halaman yang Anda cari tidak ada, atau sudah dihapus.</p>
        <Link className="button" href="/">
          Kembali ke Overview
        </Link>
      </section>
    </main>
  );
}
