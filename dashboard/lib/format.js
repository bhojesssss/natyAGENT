export const LEAD_STATUS = {
  new: { label: 'Baru', tone: 'neutral' },
  researching: { label: 'Diriset', tone: 'info' },
  analyzed: { label: 'Dianalisis', tone: 'info' },
  qualified: { label: 'Qualified', tone: 'accent' },
  disqualified: { label: 'Tidak cocok', tone: 'muted' },
  contacted: { label: 'Dihubungi', tone: 'info' },
  replied: { label: 'Membalas', tone: 'accent' },
  meeting: { label: 'Meeting', tone: 'accent' },
  won: { label: 'Deal', tone: 'accent' },
  lost: { label: 'Gagal', tone: 'muted' },
  archived: { label: 'Diarsipkan', tone: 'muted' },
};

export const PIPELINE_ORDER = ['new', 'researching', 'analyzed', 'qualified', 'contacted', 'replied', 'meeting', 'won'];

export const CAMPAIGN_STATUS = {
  draft: { label: 'Draf', tone: 'neutral' },
  active: { label: 'Aktif', tone: 'accent' },
  paused: { label: 'Dijeda', tone: 'warning' },
  completed: { label: 'Selesai', tone: 'info' },
  archived: { label: 'Diarsipkan', tone: 'muted' },
};

export const CAMPAIGN_ACTIONS = {
  activate: { label: 'Aktifkan', from: ['draft'] },
  pause: { label: 'Jeda', from: ['active'] },
  resume: { label: 'Lanjutkan', from: ['paused'] },
  complete: { label: 'Tandai selesai', from: ['active', 'paused'] },
  archive: { label: 'Arsipkan', from: ['draft', 'active', 'paused', 'completed'] },
};

export const RUN_STATUS = {
  queued: { label: 'Antre', tone: 'neutral' },
  running: { label: 'Berjalan', tone: 'info' },
  succeeded: { label: 'Berhasil', tone: 'accent' },
  failed: { label: 'Gagal', tone: 'danger' },
  cancelled: { label: 'Dibatalkan', tone: 'muted' },
};

export const AGENT_LABEL = {
  lead_finder: 'Lead Finder',
  website_analyzer: 'Website Analyzer',
  business_researcher: 'Business Researcher',
  lead_scoring: 'Lead Scoring',
  outreach_generator: 'Outreach Generator',
  follow_up: 'Follow-up',
  system: 'Pipeline analisis',
};

export const PRIORITY = {
  high: { label: 'Tinggi', tone: 'accent' },
  medium: { label: 'Sedang', tone: 'warning' },
  low: { label: 'Rendah', tone: 'muted' },
};

export const SEVERITY = {
  high: { label: 'Tinggi', tone: 'danger' },
  medium: { label: 'Sedang', tone: 'warning' },
  low: { label: 'Rendah', tone: 'neutral' },
  info: { label: 'Info', tone: 'muted' },
};

export const CRITERIA = {
  website_opportunity: 'Peluang website',
  digital_potential: 'Potensi digital',
  service_fit: 'Kecocokan layanan NATY',
  info_availability: 'Ketersediaan info publik',
  buying_potential: 'Sinyal daya beli',
};

export const BASIS_LABEL = {
  audit: 'Audit',
  rule: 'Aturan',
  research: 'Riset',
  research_estimate: 'Estimasi riset',
  ai: 'AI + bukti',
};

export const NATY_SERVICE_LABEL = {
  company_profile_website: 'Company Profile Website',
  landing_page: 'Landing Page',
  business_website: 'Business Website',
  interactive_website: 'Interactive Website',
  ecommerce_website: 'E-commerce Website',
  custom_web_application: 'Custom Web Application',
  saas_application: 'SaaS Application',
  business_dashboard: 'Business Dashboard',
  internal_management_system: 'Internal Management System',
  custom_software: 'Custom Software',
};

export const SOURCE_TYPE = {
  geoapify: 'Geoapify · OpenStreetMap',
  openstreetmap: 'OpenStreetMap',
  tavily: 'Pencarian web (Tavily)',
  google_places: 'Google Places',
  website: 'Website',
  manual: 'Manual',
  other: 'Lainnya',
};

// Required wherever OpenStreetMap data from Geoapify is shown.
export const OSM_SOURCE_TYPES = new Set(['geoapify', 'openstreetmap']);

export const COUNTRIES = [
  ['ID', 'Indonesia'],
  ['SG', 'Singapura'],
  ['MY', 'Malaysia'],
  ['AU', 'Australia'],
  ['US', 'Amerika Serikat'],
  ['GB', 'Inggris'],
  ['NZ', 'Selandia Baru'],
  ['AE', 'Uni Emirat Arab'],
  ['HK', 'Hong Kong'],
  ['JP', 'Jepang'],
];

const countryNames = new Map(COUNTRIES);
export const countryLabel = (code) => (code ? countryNames.get(code) ?? code : '—');

const dateTime = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });
const dateOnly = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' });
const relative = new Intl.RelativeTimeFormat('id-ID', { numeric: 'auto' });

export function formatDateTime(value) {
  return value ? dateTime.format(new Date(value)) : '—';
}

export function formatDate(value) {
  return value ? dateOnly.format(new Date(value)) : '—';
}

export function formatRelative(value, now = Date.now()) {
  if (!value) return '—';
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return relative.format(seconds, 'second');
  if (abs < 3600) return relative.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), 'hour');
  if (abs < 30 * 86400) return relative.format(Math.round(seconds / 86400), 'day');
  return formatDate(value);
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} dtk`;
  return `${Math.floor(seconds / 60)} mnt ${Math.round(seconds % 60)} dtk`;
}

export const formatNumber = (value) => (value === null || value === undefined ? '—' : new Intl.NumberFormat('id-ID').format(value));

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// Research and scores made without AI carry a "rules-…" model id.
export function methodLabel(model) {
  if (!model) return 'metode tidak tercatat';
  if (model.startsWith('rules')) return 'dinilai aturan (tanpa AI)';
  if (model === 'demo') return 'data demo';
  return `dinilai AI (${model})`;
}

export const DRAFT_STATUS = {
  pending_approval: { label: 'Menunggu persetujuan', tone: 'warning' },
  approved: { label: 'Disetujui', tone: 'info' },
  sending: { label: 'Sedang dikirim', tone: 'info' },
  sent: { label: 'Terkirim', tone: 'accent' },
  rejected: { label: 'Ditolak', tone: 'danger' },
  cancelled: { label: 'Dibatalkan', tone: 'muted' },
  failed: { label: 'Gagal kirim, perlu dicek', tone: 'danger' },
};

export const CHANNEL_LABEL = { email: 'Email', whatsapp: 'WhatsApp', linkedin: 'LinkedIn', other: 'Lainnya' };

export const COMMUNICATION_EVENT = {
  sent: 'Pesan terkirim',
  replied: 'Membalas',
  meeting_booked: 'Meeting dijadwalkan',
  opt_out: 'Minta tidak dihubungi (opt-out)',
  bounced: 'Email tidak terkirim (bounce)',
  note: 'Catatan',
  delivered: 'Terkirim ke server tujuan',
  opened: 'Dibuka',
  failed: 'Pengiriman gagal',
};

export const LOG_PROVIDER = { manual: 'dicatat manual', smtp: 'dikirim otomatis' };

// Why an SMTP attempt failed, in words a salesperson can act on.
export function sendFailureHint(details = {}) {
  if (details.delivered === 'unknown') return 'Koneksi ke server email terputus saat mengirim, jadi belum pasti emailnya terkirim. Cek folder Terkirim sebelum mencoba lagi.';
  if (details.code === 'EAUTH' || details.code === 'ENOAUTH') return 'Login ke server email ditolak. Periksa SMTP_USER dan SMTP_PASSWORD (untuk Gmail/Google Workspace pakai App Password).';
  if (['EDNS', 'ECONNECTION', 'ETLS', 'ETIMEDOUT'].includes(details.code)) return 'Server email tidak bisa dihubungi. Periksa SMTP_HOST, SMTP_PORT, dan SMTP_SECURE.';
  if (details.code === 'EENVELOPE' && details.permanent) return 'Alamat penerima ditolak server tujuan, kemungkinan alamatnya tidak ada. Kalau benar begitu, catat sebagai bounce di halaman lead.';
  if (details.code === 'EMESSAGE' && details.permanent) return 'Server menolak isi pesan (misalnya dianggap spam). Periksa isi pesan dan reputasi alamat pengirim.';
  return 'Server email menolak pengiriman.';
}

export const SUPPRESSION_REASON = { opt_out: 'opt-out', bounce: 'bounce', complaint: 'keluhan', manual: 'manual', legal: 'alasan hukum' };

export function draftAuthorLabel(model) {
  if (!model) return 'penulis tidak tercatat';
  if (model.startsWith('template')) return 'template berbasis bukti (tanpa AI)';
  return `ditulis AI (${model})`;
}
