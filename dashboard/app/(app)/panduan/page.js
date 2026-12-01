import Link from 'next/link';
import { Badge } from '@/components/ui';
import { CRITERIA, LEAD_STATUS } from '@/lib/format';

export const metadata = { title: 'Panduan' };

const SECTIONS = [
  ['alur', 'Alur kerja'],
  ['status', 'Arti status lead'],
  ['skor', 'Cara membaca skor'],
  ['bukti', 'Kode bukti'],
  ['ai', 'Mode AI & kuota'],
  ['kirim-otomatis', 'Kirim email otomatis'],
  ['aturan', 'Aturan wajib'],
  ['faq', 'Pertanyaan umum'],
];

const STATUS_HELP = {
  new: 'Baru ditemukan agent. Belum dianalisis.',
  researching: 'Analisis sedang berjalan (audit website, riset, skor).',
  analyzed: 'Sudah dianalisis, tapi skornya di bawah batas campaign. Biasanya dilewati.',
  qualified: 'Skornya mencapai batas campaign. Siap dibuatkan draft pesan.',
  disqualified: 'Ditandai tidak cocok untuk NATY.',
  contacted: 'Pesan sudah dikirim dan dicatat. Menunggu balasan.',
  replied: 'Lead membalas pesan.',
  meeting: 'Meeting sudah dijadwalkan.',
  won: 'Jadi klien.',
  lost: 'Tidak dilanjutkan, termasuk lead yang minta tidak dihubungi (opt-out).',
  archived: 'Disimpan tapi tidak ditampilkan di alur kerja.',
};

const CRITERIA_HELP = {
  website_opportunity: ['25', 'Seberapa besar peluang perbaikan website: dari audit website, atau tidak ditemukannya website.'],
  digital_potential: ['25', 'Apakah bisnisnya melayani pelanggan langsung, punya peluang digital berbukti, dan sudah aktif online.'],
  service_fit: ['20', 'Seberapa cocok layanan NATY (website, e-commerce, aplikasi) dengan peluang yang ditemukan.'],
  info_availability: ['15', 'Seberapa lengkap info publiknya: website, media sosial, alamat, kontak, daftar layanan.'],
  buying_potential: ['15', 'Tanda bisnis yang berjalan dan mau berinvestasi: lokasi aktif, website, listing berbayar (GoFood, Tokopedia, dll).'],
};

export default function GuidePage() {
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Panduan memakai dashboard</h1>
          <p>
            Dashboard ini membantu tim NATY menemukan bisnis yang butuh website atau software, menilai peluangnya, lalu menghubungi mereka dengan pesan yang
            sudah diperiksa manusia.
          </p>
        </div>
        <Link href="/" className="button">
          Kembali ke dashboard
        </Link>
      </header>

      <div className="guide">
        <nav className="guide-toc" aria-label="Isi panduan">
          {SECTIONS.map(([id, label]) => (
            <a key={id} href={`#${id}`}>
              {label}
            </a>
          ))}
        </nav>

        <div className="guide-body">
          <section id="alur" className="stack" aria-labelledby="alur-title">
            <h2 id="alur-title">Alur kerja</h2>
            <p>Kerjakan dari atas ke bawah. Halaman Dashboard selalu menampilkan langkah yang sedang menunggu di bagian “Perlu tindakan”.</p>
            <ol className="flow">
              <li>
                <h3>Buat campaign</h3>
                <p>
                  Di <Link href="/campaigns/new">Campaign baru</Link>, isi negara, kota, dan industri yang mau dicari (mis. “Klinik gigi” di “Bandung”). Tentukan batas jumlah
                  lead dan skor minimum. Campaign tersimpan sebagai <em>draf</em>.
                </p>
                <p>
                  Di kolom industri, ketik beberapa huruf lalu pilih dari saran. Salah ketik sedikit tetap ketemu, dan di bawahnya muncul saran industri terkait. Industri bertanda{' '}
                  <span className="chip-flag">web</span> tidak punya kategori di peta, jadi hanya dicari lewat pencarian web.
                </p>
              </li>
              <li>
                <h3>Aktifkan, lalu cari lead</h3>
                <p>
                  Di halaman campaign, klik <strong>Aktifkan</strong>, lalu <strong>Cari lead</strong>. Agent mencari bisnis di peta (Geoapify / OpenStreetMap) dan di web. Hasilnya
                  muncul di menu <Link href="/leads">Semua lead</Link> dengan status <em>Baru</em>.
                </p>
              </li>
              <li>
                <h3>Analisis lead</h3>
                <p>
                  Buka lead berstatus <em>Baru</em>, klik <strong>Analisis lead ini</strong>. Agent mengaudit website (kalau ada), meriset bisnis dari sumber publik, lalu memberi skor
                  0–100. Biasanya selesai dalam 10–60 detik dan halaman diperbarui sendiri.
                </p>
              </li>
              <li>
                <h3>Cek skor dan riset</h3>
                <p>
                  Lead yang skornya mencapai batas campaign menjadi <em>Qualified</em>. Baca ringkasan, peluang, dan alasan skornya. Setiap poin punya kode bukti (lihat{' '}
                  <a href="#bukti">Kode bukti</a>), jadi kamu bisa mengecek sumbernya.
                </p>
              </li>
              <li>
                <h3>Buat dan setujui draft pesan</h3>
                <p>
                  Di lead qualified, klik <strong>Buat draft pesan</strong> (email atau WhatsApp). Draft hanya memakai fakta yang ada buktinya. Baca, edit bila perlu, centang “Saya sudah
                  membaca…”, lalu klik <strong>Setujui pesan</strong>. Kalau tidak cocok, klik <strong>Tolak draft</strong> dengan alasan.
                </p>
              </li>
              <li>
                <h3>Kirim pesannya</h3>
                <p>
                  Menyetujui belum mengirim apa pun. Di draft email yang sudah disetujui, kalau <a href="#kirim-otomatis">pengiriman otomatis</a> aktif, centang “Kirim sekarang ke…” lalu
                  klik <strong>Kirim email sekarang</strong>. Kalau belum aktif, atau untuk WhatsApp, klik <strong>Salin</strong>, kirim dari email atau WhatsApp kamu, lalu klik{' '}
                  <strong>Tandai sudah dikirim</strong>. Status lead berubah jadi <em>Dihubungi</em>.
                </p>
              </li>
              <li>
                <h3>Catat balasan, meeting, atau opt-out</h3>
                <p>
                  Saat lead membalas, di halaman lead buka <strong>Catat balasan, meeting, atau opt-out</strong>. Kalau lead minta tidak dihubungi lagi, pilih <em>opt-out</em>: lead
                  masuk daftar jangan-dihubungi dan draft yang masih terbuka dibatalkan.
                </p>
              </li>
            </ol>
          </section>

          <section id="status" className="stack" aria-labelledby="status-title">
            <h2 id="status-title">Arti status lead</h2>
            <div className="panel flush">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Status</th>
                      <th scope="col">Artinya</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(LEAD_STATUS).map(([key, status]) => (
                      <tr key={key}>
                        <td className="nowrap">
                          <Badge tone={status.tone}>{status.label}</Badge>
                        </td>
                        <td>{STATUS_HELP[key]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section id="skor" className="stack" aria-labelledby="skor-title">
            <h2 id="skor-title">Cara membaca skor</h2>
            <p>
              Skor 0–100 adalah <strong>perkiraan peluang penjualan</strong>, bukan jaminan lead mau membeli. Poin hanya diberikan kalau ada buktinya. Prioritas: 80–100 tinggi, 60–79
              sedang, di bawah 60 rendah. Lead jadi <em>Qualified</em> kalau skornya sama dengan atau di atas skor minimum campaign (default 60).
            </p>
            <div className="panel flush">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Kriteria</th>
                      <th scope="col" className="num">
                        Maks
                      </th>
                      <th scope="col">Yang dinilai</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(CRITERIA).map(([key, label]) => (
                      <tr key={key}>
                        <td className="nowrap">{label}</td>
                        <td className="num">{CRITERIA_HELP[key][0]}</td>
                        <td>{CRITERIA_HELP[key][1]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="small muted">
              Label “dinilai aturan (tanpa AI)” berarti skor dihitung dengan aturan tetap. Label “dinilai AI” berarti Gemini ikut menilai, tetap dengan bukti yang sama.
            </p>
          </section>

          <section id="bukti" className="stack" aria-labelledby="bukti-title">
            <h2 id="bukti-title">Kode bukti</h2>
            <p>Kode kecil di samping fakta dan poin skor menunjukkan dari mana buktinya. Arahkan kursor ke kode untuk melihat isinya.</p>
            <dl className="facts-dl panel">
              <dt className="mono">V1, V2…</dt>
              <dd>Fakta terverifikasi dari riset, masing-masing dengan sumbernya.</dd>
              <dt className="mono">A1, A2…</dt>
              <dd>Asumsi. Ditampilkan terpisah dan tidak dihitung sebagai bukti.</dd>
              <dt className="mono">O1, O2…</dt>
              <dd>Peluang yang ditemukan (mis. “belum punya website”), dasar untuk draft pesan.</dd>
              <dt className="mono">F1, F2…</dt>
              <dd>Temuan audit website (mis. tidak memakai HTTPS, tidak ada form kontak).</dd>
              <dt className="mono">S1, S2…</dt>
              <dd>Sumber: data OpenStreetMap atau hasil pencarian web.</dd>
              <dt className="mono">W1</dt>
              <dd>Teks dari website bisnis itu sendiri.</dd>
            </dl>
          </section>

          <section id="ai" className="stack" aria-labelledby="ai-title">
            <h2 id="ai-title">Mode AI & kuota</h2>
            <p>
              Analisis tetap jalan walaupun Gemini sedang penuh atau kuotanya habis. Modenya diatur lewat <code className="mono">AI_MODE</code> di file <code className="mono">backend/.env</code>:
            </p>
            <ul>
              <li>
                <strong>off</strong>: semua dinilai dengan aturan, tanpa Gemini.
              </li>
              <li>
                <strong>assist</strong> (default): semua lead dinilai aturan dulu, lalu lead dengan skor ≥ 50 dinilai ulang oleh Gemini. Kalau Gemini gagal, hasil aturan tetap dipakai.
              </li>
              <li>
                <strong>full</strong>: Gemini dulu, aturan sebagai cadangan.
              </li>
            </ul>
            <p>
              Kuota gratis yang dipakai: Geoapify 3.000 kredit per hari (pencarian peta), Tavily sesuai paket (1 kredit per pencarian web), dan Gemini free tier (terbatas per menit dan per
              hari). Kalau muncul “model sedang sibuk”, tunggu sebentar lalu ulangi.
            </p>
          </section>

          <section id="kirim-otomatis" className="stack" aria-labelledby="kirim-title">
            <h2 id="kirim-title">Kirim email otomatis</h2>
            <p>
              Draft email yang sudah disetujui bisa dikirim langsung dari dashboard lewat mailbox NATY (SMTP). Fitur ini mati secara bawaan dan diatur di{' '}
              <code className="mono">backend/.env</code>. WhatsApp tetap dikirim manual.
            </p>
            <ol className="flow">
              <li>
                <h3>Jalankan migration</h3>
                <p>
                  Jalankan <code className="mono">database/migrations/20261125000000_outreach_sending.sql</code> di Supabase SQL Editor.
                </p>
              </li>
              <li>
                <h3>Siapkan mailbox pengirim</h3>
                <p>
                  Pakai alamat NATY asli yang bisa menerima balasan (opt-out datang sebagai balasan), di domain yang SPF dan DKIM-nya sudah diatur. Isi{' '}
                  <code className="mono">OUTREACH_FROM_EMAIL</code>, <code className="mono">SMTP_HOST</code>, <code className="mono">SMTP_PORT</code>,{' '}
                  <code className="mono">SMTP_USER</code>, dan <code className="mono">SMTP_PASSWORD</code>. Untuk Gmail atau Google Workspace: host{' '}
                  <code className="mono">smtp.gmail.com</code>, port 587, dan App Password (bukan password biasa).
                </p>
              </li>
              <li>
                <h3>Cek koneksi</h3>
                <p>
                  Jalankan <code className="mono">npm run check:integrations</code> di folder backend. Perintah ini hanya login ke server email, tidak mengirim apa pun. Kalau mau mencoba
                  alurnya tanpa mengirim ke siapa pun, arahkan SMTP ke Mailpit di komputer sendiri (<code className="mono">localhost:1025</code>).
                </p>
              </li>
              <li>
                <h3>Nyalakan</h3>
                <p>
                  Set <code className="mono">OUTREACH_SENDING_ENABLED=true</code>, lalu restart backend. Untuk menghentikan semua pengiriman otomatis sekaligus, ubah kembali ke{' '}
                  <code className="mono">false</code>.
                </p>
              </li>
            </ol>
            <p>Pengaman yang selalu berlaku:</p>
            <ul>
              <li>Setiap email dikirim lewat klik terpisah setelah disetujui. Nama pengirimnya tercatat.</li>
              <li>
                Paling banyak <code className="mono">OUTREACH_DAILY_SEND_LIMIT</code> email dalam 24 jam (bawaan 20). Mailbox baru sebaiknya mulai dari jumlah kecil.
              </li>
              <li>
                Lead atau alamat yang sama tidak bisa dikirimi lagi sebelum <code className="mono">OUTREACH_MIN_DAYS_BETWEEN_MESSAGES</code> hari (bawaan 3), termasuk pesan yang dikirim
                manual.
              </li>
              <li>Lead di daftar jangan-dihubungi tidak bisa dikirimi. Email dikirim sebagai teks biasa, tanpa pelacak buka atau klik.</li>
              <li>
                Kalau koneksi putus di tengah pengiriman, draft berstatus <Badge tone="danger">Gagal kirim, perlu dicek</Badge>. Cek folder Terkirim dulu: kalau emailnya ada, tandai
                terkirim; kalau tidak ada, kirim ulang.
              </li>
            </ul>
          </section>

          <section id="aturan" className="stack" aria-labelledby="aturan-title">
            <h2 id="aturan-title">Aturan wajib</h2>
            <ul>
              <li>Tidak ada pesan yang terkirim tanpa disetujui manusia, dan menyetujui belum berarti mengirim. Nama yang menyetujui dan yang mengirim selalu tercatat.</li>
              <li>Lead di daftar jangan-dihubungi (opt-out atau email gagal) tidak bisa disetujui atau dikirimi pesan. Database juga menolaknya.</li>
              <li>Setiap pesan berisi kalimat opt-out (“balas STOP”). Jangan dihapus saat mengedit.</li>
              <li>Jangan menambahkan klaim, harga, diskon, atau portofolio yang tidak benar ke dalam pesan.</li>
              <li>
                Data peta berasal dari OpenStreetMap: “© OpenStreetMap contributors” (ODbL), “Powered by Geoapify”. Website yang tidak ada di OpenStreetMap belum tentu tidak ada.
              </li>
            </ul>
          </section>

          <section id="faq" className="stack" aria-labelledby="faq-title">
            <h2 id="faq-title">Pertanyaan umum</h2>
            <div className="faq">
              <details>
                <summary>Kenapa tombol “Cari lead” tidak bisa diklik?</summary>
                <p>
                  Halaman campaign menjelaskan sebabnya di atas tombol. Biasanya campaign masih draf (klik Aktifkan), belum ada industri, batas jumlah lead sudah tercapai (naikkan di
                  Pengaturan target), atau pencarian sebelumnya masih berjalan.
                </p>
              </details>
              <details>
                <summary>Apa beda “Website tidak ditemukan” dan “Website belum tercatat”?</summary>
                <p>
                  “Belum tercatat” berarti data peta tidak mencantumkan website, dan itu sering terjadi. “Tidak ditemukan” berarti riset sudah mencari di web dan tetap tidak menemukan
                  website resmi. Keduanya bukan bukti pasti; cek dulu sebelum menyebutnya di pesan.
                </p>
              </details>
              <details>
                <summary>Kenapa “Buat draft pesan” tidak muncul?</summary>
                <p>
                  Draft butuh analisis yang menemukan minimal satu peluang berbukti. Kalau lead sudah punya draft yang belum selesai, kartu “Langkah berikutnya” mengarahkan ke draft
                  itu. Lead di daftar jangan-dihubungi juga tidak bisa dibuatkan draft.
                </p>
              </details>
              <details>
                <summary>Apakah pesan dikirim otomatis setelah disetujui?</summary>
                <p>
                  Tidak. Setelah disetujui, email baru terkirim saat kamu klik <strong>Kirim email sekarang</strong> (kalau <a href="#kirim-otomatis">pengiriman otomatis</a> aktif). Kalau
                  belum aktif, salin teksnya, kirim sendiri, lalu tandai “sudah dikirim”. Balasan dan bounce belum dibaca otomatis dari mailbox, jadi catat di halaman lead.
                </p>
              </details>
              <details>
                <summary>Ada proses agent yang gagal, harus apa?</summary>
                <p>
                  Buka <Link href="/activity?status=failed">Log agent</Link> dan klik baris yang gagal. Penyebab paling sering: model AI sedang sibuk atau kuota habis. Ulangi analisis
                  beberapa menit kemudian, atau set <code className="mono">AI_MODE=off</code> supaya semua dinilai dengan aturan.
                </p>
              </details>
              <details>
                <summary>Cara cepat mencari lead tertentu?</summary>
                <p>
                  Tekan <kbd>/</kbd> atau <kbd>Ctrl</kbd> + <kbd>K</kbd> di halaman mana saja, ketik nama bisnis, lalu Enter.
                </p>
              </details>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
