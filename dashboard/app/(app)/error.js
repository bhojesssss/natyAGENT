'use client';

export default function AppError({ error, reset }) {
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Terjadi kesalahan</h1>
          <p>Halaman ini gagal dimuat. Coba lagi; kalau masalah berulang, periksa log server dashboard dan backend.</p>
        </div>
      </div>
      <div className="notice error" role="alert">
        {error?.digest ? <span className="mono">Ref: {error.digest}</span> : 'Kesalahan tidak diketahui.'}
      </div>
      <div>
        <button type="button" className="button" onClick={() => reset()}>
          Coba lagi
        </button>
      </div>
    </div>
  );
}
