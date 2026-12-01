import Link from 'next/link';
import { Icon } from '@/components/icons';
import { Empty, ErrorNotice, Pagination, StatusBadge } from '@/components/ui';
import { api, load } from '@/lib/api';
import { CAMPAIGN_STATUS, countryLabel, formatDate } from '@/lib/format';

export const metadata = { title: 'Campaign' };

const LIMIT = 25;

export default async function CampaignsPage({ searchParams }) {
  const raw = await searchParams;
  const status = typeof raw.status === 'string' && CAMPAIGN_STATUS[raw.status] ? raw.status : undefined;
  const offset = Math.max(0, Number(raw.offset) || 0);
  const result = await load(api.campaigns({ status, limit: LIMIT, offset }));
  const rows = result.data?.data ?? [];

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Campaign</h1>
          <p>Campaign = target pencarian: negara, kota, dan industri yang dicari agent, berapa banyak lead, dan skor minimum supaya lead dianggap qualified.</p>
        </div>
        <Link href="/campaigns/new" className="button primary">
          <Icon name="plus" size={16} />
          Campaign baru
        </Link>
      </header>

      <nav className="tabs" aria-label="Filter status">
        <Link href="/campaigns" aria-current={status ? undefined : 'page'}>
          Semua
        </Link>
        {Object.entries(CAMPAIGN_STATUS).map(([value, { label }]) => (
          <Link key={value} href={`/campaigns?status=${value}`} aria-current={status === value ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>

      <ErrorNotice error={result.error} />

      <div className="panel flush">
        {rows.length ? (
          <>
            <div className="table-wrap">
              <table className="table">
                <caption className="visually-hidden">Daftar campaign</caption>
                <thead>
                  <tr>
                    <th scope="col">Campaign</th>
                    <th scope="col">Status</th>
                    <th scope="col">Target</th>
                    <th scope="col" className="num">
                      Batas lead
                    </th>
                    <th scope="col" className="num">
                      Skor min.
                    </th>
                    <th scope="col">Dibuat</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((campaign) => (
                    <tr key={campaign.id}>
                      <td>
                        <div className="cell-title">
                          <Link href={`/campaigns/${campaign.id}`}>{campaign.name}</Link>
                          <span>{campaign.target_industries.join(', ') || 'Belum ada industri'}</span>
                        </div>
                      </td>
                      <td>
                        <StatusBadge map={CAMPAIGN_STATUS} value={campaign.status} />
                      </td>
                      <td>
                        {countryLabel(campaign.target_country_code)}
                        <span className="muted small"> · {campaign.target_cities.join(', ') || 'semua kota'}</span>
                      </td>
                      <td className="num">{campaign.lead_limit}</td>
                      <td className="num">{campaign.min_score}</td>
                      <td className="muted">{formatDate(campaign.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pathname="/campaigns" searchParams={status ? { status } : {}} limit={LIMIT} offset={offset} total={result.data.pagination.total} />
          </>
        ) : result.error ? null : (
          <Empty title="Belum ada campaign">
            <Link href="/campaigns/new">Buat campaign pertama</Link>
          </Empty>
        )}
      </div>
    </div>
  );
}
