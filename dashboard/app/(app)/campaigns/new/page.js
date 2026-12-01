import Link from 'next/link';
import { createCampaignAction } from '@/lib/actions';
import { api, load } from '@/lib/api';
import { CampaignForm } from '../CampaignForm';

export const metadata = { title: 'Campaign baru' };

export default async function NewCampaignPage() {
  const industries = await load(api.industries());
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Campaign baru</h1>
          <p>
            Campaign menentukan bisnis apa yang dicari agent. Setelah disimpan, campaign berstatus draf: aktifkan, lalu klik “Cari lead”. <Link href="/panduan#alur">Lihat alur lengkap</Link>
          </p>
        </div>
      </header>
      <section className="panel">
        <CampaignForm action={createCampaignAction} industryOptions={industries.data} submitLabel="Buat campaign" />
      </section>
    </div>
  );
}
