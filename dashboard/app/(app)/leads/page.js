import Link from 'next/link';
import { Empty, ErrorNotice, Pagination, ScoreBar, StatusBadge } from '@/components/ui';
import { api, load } from '@/lib/api';
import { COUNTRIES, countryLabel, formatRelative, hostOf, LEAD_STATUS, PRIORITY } from '@/lib/format';

export const metadata = { title: 'Leads' };

const FILTER_KEYS = ['q', 'country', 'status', 'priority', 'min_score', 'has_website', 'industry', 'city', 'campaign_id', 'sort', 'order', 'offset'];
const LIMIT = 25;

const STATUS_TABS = [
  ['', 'Semua'],
  ['new', 'Belum dianalisis'],
  ['analyzed', 'Di bawah batas skor'],
  ['qualified', 'Qualified'],
  ['contacted', 'Dihubungi'],
  ['replied', 'Membalas'],
  ['meeting', 'Meeting'],
  ['won', 'Deal'],
  ['disqualified', 'Tidak cocok'],
];

function tabHref(params, status) {
  const query = new URLSearchParams(Object.entries({ ...params, status, offset: undefined }).filter(([, value]) => value));
  const text = query.toString();
  return text ? `/leads?${text}` : '/leads';
}

export default async function LeadsPage({ searchParams }) {
  const raw = await searchParams;
  const params = Object.fromEntries(FILTER_KEYS.flatMap((key) => (typeof raw[key] === 'string' && raw[key] !== '' ? [[key, raw[key]]] : [])));
  const offset = Math.max(0, Number(params.offset) || 0);
  const sort = params.sort ?? 'discovered_at';

  const [result, campaign] = await Promise.all([
    load(api.leads({ ...params, sort, order: params.order ?? (sort === 'name' ? 'asc' : 'desc'), limit: LIMIT, offset })),
    params.campaign_id ? load(api.campaign(params.campaign_id)) : Promise.resolve({ data: null }),
  ]);

  const rows = result.data?.data ?? [];
  const total = result.data?.pagination.total ?? 0;
  const hasFilters = FILTER_KEYS.some((key) => key !== 'sort' && key !== 'order' && key !== 'offset' && params[key]);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Lead</h1>
          <p>Semua bisnis yang ditemukan agent. Buka lead untuk melihat skornya, riset, dan langkah berikutnya.</p>
        </div>
      </header>

      <nav className="tabs" aria-label="Status lead">
        {STATUS_TABS.map(([value, label]) => (
          <Link key={value || 'all'} href={tabHref(params, value)} aria-current={(params.status ?? '') === value ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>

      <form className="panel form" method="get" role="search">
        {params.campaign_id ? <input type="hidden" name="campaign_id" value={params.campaign_id} /> : null}
        {params.status ? <input type="hidden" name="status" value={params.status} /> : null}
        <div className="toolbar">
          <div className="field grow">
            <label htmlFor="q">Cari nama bisnis</label>
            <input id="q" name="q" type="search" className="input" defaultValue={params.q ?? ''} placeholder="mis. Ocean Dental" />
          </div>
          <div className="field">
            <label htmlFor="sort">Urutkan</label>
            <select id="sort" name="sort" className="select" defaultValue={sort}>
              <option value="discovered_at">Terbaru ditemukan</option>
              <option value="score">Skor tertinggi</option>
              <option value="name">Nama (A–Z)</option>
            </select>
          </div>
          <div className="row">
            <button type="submit" className="button primary">
              Terapkan
            </button>
            {hasFilters ? (
              <Link href="/leads" className="button quiet">
                Hapus filter
              </Link>
            ) : null}
          </div>
        </div>
        {campaign.data ? (
          <p className="small muted">
            Hanya lead dari campaign <strong>{campaign.data.name}</strong>. <Link href={tabHref({ ...params, campaign_id: undefined }, params.status ?? '')}>Tampilkan semua campaign</Link>
          </p>
        ) : null}
        <details className="disclosure" open={Boolean(params.country || params.priority || params.industry || params.min_score || params.has_website)}>
          <summary>Filter lanjutan</summary>
        <div className="filters">
          <div className="field">
            <label htmlFor="country">Negara</label>
            <select id="country" name="country" className="select" defaultValue={params.country ?? ''}>
              <option value="">Semua</option>
              {COUNTRIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="priority">Prioritas</label>
            <select id="priority" name="priority" className="select" defaultValue={params.priority ?? ''}>
              <option value="">Semua</option>
              {Object.entries(PRIORITY).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="industry">Industri</label>
            <input id="industry" name="industry" className="input" defaultValue={params.industry ?? ''} placeholder="sama persis" />
          </div>
          <div className="field">
            <label htmlFor="min_score">Skor minimum</label>
            <input id="min_score" name="min_score" type="number" min="0" max="100" className="input" defaultValue={params.min_score ?? ''} />
          </div>
          <div className="field">
            <label htmlFor="has_website">Website</label>
            <select id="has_website" name="has_website" className="select" defaultValue={params.has_website ?? ''}>
              <option value="">Semua</option>
              <option value="false">Belum punya</option>
              <option value="true">Punya</option>
            </select>
          </div>
        </div>
        </details>
      </form>

      <ErrorNotice error={result.error} />

      <div className="panel flush">
        {rows.length ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">Daftar lead</caption>
                <thead>
                  <tr>
                    <th scope="col">Bisnis</th>
                    <th scope="col">Lokasi</th>
                    <th scope="col">Industri</th>
                    <th scope="col">Status</th>
                    <th scope="col">Skor</th>
                    <th scope="col">Ditemukan</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((lead) => (
                    <tr key={lead.id}>
                      <td>
                        <div className="cell-title">
                          <Link href={`/leads/${lead.id}`}>{lead.business_name}</Link>
                          <span>{lead.website_url ? hostOf(lead.website_url) : 'Website belum tercatat'}</span>
                        </div>
                      </td>
                      <td>{lead.city ?? countryLabel(lead.country_code)}{lead.city ? <span className="muted small"> · {lead.country_code}</span> : null}</td>
                      <td>{lead.industry ?? '—'}</td>
                      <td className="nowrap">
                        <StatusBadge map={LEAD_STATUS} value={lead.status} />
                      </td>
                      <td className="nowrap">
                        <ScoreBar value={lead.latest_score} />
                      </td>
                      <td className="muted nowrap">{formatRelative(lead.discovered_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pathname="/leads" searchParams={params} limit={LIMIT} offset={offset} total={total} />
          </>
        ) : result.error ? null : (
          <Empty title={hasFilters ? 'Tidak ada lead yang cocok dengan filter ini' : 'Belum ada lead'}>
            {hasFilters ? <Link href="/leads">Hapus filter</Link> : <Link href="/campaigns">Jalankan pencarian lead dari sebuah campaign</Link>}
          </Empty>
        )}
      </div>
    </div>
  );
}
