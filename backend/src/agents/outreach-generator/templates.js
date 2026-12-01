// Evidence-based outreach templates (Indonesian and English). Every sentence
// about the prospect is built from a stored fact, audit finding or listing;
// nothing about prices, results, clients or free offers is ever stated.

export const TEMPLATE_MODEL = 'template-v1';

export const OPT_OUT = {
  id: 'Jika Anda tidak ingin menerima pesan dari kami lagi, cukup balas "STOP" dan kami tidak akan menghubungi Anda lagi.',
  en: 'If you would rather not hear from us again, just reply "STOP" and we will not contact you again.',
};

const FINDING_PHRASES = {
  no_https: { id: 'website belum memakai HTTPS (koneksi aman), sehingga browser bisa menandainya "tidak aman"', en: 'the site is not served over HTTPS, so browsers may flag it as "not secure"' },
  missing_viewport: { id: 'tampilan website belum menyesuaikan layar HP', en: 'the layout does not adapt to mobile screens' },
  fixed_viewport: { id: 'tampilan di HP belum fleksibel', en: 'the mobile layout has a fixed width' },
  no_contact_path: { id: 'di halaman utama belum ada cara langsung untuk menghubungi (WhatsApp, telepon, atau form)', en: 'the homepage has no direct way to get in touch (WhatsApp, phone or a form)' },
  no_whatsapp_link: { id: 'belum ada tombol WhatsApp di halaman utama', en: 'there is no WhatsApp button on the homepage' },
  slow_server_response: { id: 'server website merespons cukup lambat saat kami cek', en: 'the server responded slowly when we checked' },
  poor_performance: { id: 'skor kecepatan halaman di Google PageSpeed masih rendah', en: 'the Google PageSpeed score is low' },
  slow_lcp: { id: 'konten utama halaman muncul cukup lambat', en: 'the main content takes a while to appear' },
  outdated_copyright: { id: 'tahun copyright di footer belum diperbarui', en: 'the footer copyright year looks outdated' },
  site_unreachable: { id: 'website tidak bisa dibuka saat kami cek', en: 'the website could not be opened when we checked' },
  http_error: { id: 'halaman utama menampilkan error saat kami buka', en: 'the homepage returned an error when we opened it' },
  missing_meta_description: { id: 'belum ada deskripsi halaman untuk hasil pencarian Google', en: 'there is no page description for Google results' },
  thin_content: { id: 'isi halaman utama masih sangat sedikit', en: 'the homepage has very little content' },
  missing_title: { id: 'halaman utama belum punya judul untuk Google', en: 'the homepage has no title for Google' },
};

const SERVICES = {
  company_profile_website: { id: 'website company profile yang menjelaskan layanan Anda dan mudah ditemukan di Google', en: 'a company profile website that explains your services and is easy to find on Google' },
  landing_page: { id: 'halaman dengan tombol kontak yang jelas, supaya pengunjung bisa langsung menghubungi Anda lewat WhatsApp atau form', en: 'a page with clear contact buttons so visitors can reach you straight away via WhatsApp or a form' },
  business_website: { id: 'website bisnis yang rapi di HP, mudah ditemukan di Google, dan memudahkan pelanggan menghubungi Anda', en: 'a business website that works well on phones, is easy to find on Google and makes it easy for customers to reach you' },
  interactive_website: { id: 'website interaktif sesuai kebutuhan bisnis Anda', en: 'an interactive website tailored to your business' },
  ecommerce_website: { id: 'toko online atau halaman pemesanan milik sendiri, supaya pelanggan bisa melihat produk atau menu dan memesan langsung', en: 'your own online store or ordering page, so customers can browse and order directly' },
  custom_web_application: { id: 'sistem booking atau pendaftaran online, supaya pelanggan bisa memilih jadwal sendiri dan Anda menerima reservasi dengan rapi', en: 'an online booking or registration system, so customers can pick a slot themselves and you receive bookings in one place' },
  saas_application: { id: 'aplikasi berbasis web sesuai kebutuhan Anda', en: 'a web application built around your needs' },
  business_dashboard: { id: 'dashboard untuk memantau data bisnis Anda', en: 'a dashboard to keep track of your business data' },
  internal_management_system: { id: 'sistem internal untuk mengelola operasional (misalnya jadwal, stok, atau data pelanggan)', en: 'an internal system to run operations (for example scheduling, stock or customer records)' },
  custom_software: { id: 'software sesuai kebutuhan Anda', en: 'custom software for your needs' },
};

const DELIVERY_PLATFORMS = /^(gofood|grabfood|shopeefood)$/i;
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

const joinList = (items, language) => {
  if (items.length <= 1) return items.join('');
  const last = items[items.length - 1];
  return `${items.slice(0, -1).join(', ')} ${language === 'id' ? 'dan' : 'and'} ${last}`;
};

// Chooses what the message is about: the highest-priority opportunity and the
// concrete, sourced observations behind it.
export function selectAngle({ lead, analysis, audit }) {
  const opportunities = [...(analysis?.opportunities ?? [])].sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3));
  const main = opportunities[0];
  if (!main) return null;
  const presence = analysis.digital_presence ?? {};
  const findingByRef = new Map((audit?.findings ?? []).map((f, i) => [`F${i + 1}`, f]));
  const findings = (main.evidence_refs ?? []).map((ref) => findingByRef.get(ref)).filter((f) => f && FINDING_PHRASES[f.id]);
  const listings = (presence.other_listings ?? []).map((l) => l.platform);
  const socials = (presence.social_profiles ?? []).map((s) => s.network);
  const domain = hostOf(lead.website_url);

  let kind = 'generic';
  if (presence.website_status === 'none' && !lead.website_url) kind = 'no_website';
  else if (findings.length && domain) kind = 'website_issues';
  else if (main.naty_service === 'ecommerce_website' && listings.some((p) => DELIVERY_PLATFORMS.test(p))) kind = 'delivery';
  else if (main.naty_service === 'custom_web_application' && domain) kind = 'booking';

  return {
    kind,
    opportunity: main,
    service: main.naty_service,
    findings: findings.slice(0, 2),
    listings,
    socials,
    domain,
    evidence_refs: main.evidence_refs ?? [],
  };
}

function observation(angle, { name, city, language }) {
  const id = language === 'id';
  const where = city ? (id ? ` di ${city}` : ` in ${city}`) : '';
  if (angle.kind === 'no_website') {
    const found = [
      ...angle.socials.slice(0, 2).map((n) => (id ? `profil ${n}` : `a ${n} profile`)),
      ...angle.listings.slice(0, 2).map((p) => (id ? `listing ${p}` : `a ${p} listing`)),
    ];
    if (id) {
      return found.length
        ? `Saat mencari ${name}${where} secara online, kami menemukan ${joinList(found, language)}, tetapi belum menemukan website resmi. Mohon maaf jika ternyata sudah ada dan kami melewatkannya.`
        : `Saat mencari ${name}${where} secara online, kami belum menemukan website resmi. Mohon maaf jika ternyata sudah ada dan kami melewatkannya.`;
    }
    return found.length
      ? `When we looked up ${name}${where} online, we found ${joinList(found, language)} but no official website. Apologies if you do have one and we missed it.`
      : `When we looked up ${name}${where} online, we could not find an official website. Apologies if you do have one and we missed it.`;
  }
  if (angle.kind === 'website_issues') {
    const phrases = angle.findings.map((f) => FINDING_PHRASES[f.id][language]);
    return id
      ? `Kami sempat membuka website ${angle.domain} dan melihat beberapa hal yang bisa diperbaiki: ${joinList(phrases, language)}.`
      : `We had a look at ${angle.domain} and noticed a few things that could be improved: ${joinList(phrases, language)}.`;
  }
  if (angle.kind === 'delivery') {
    const platforms = joinList(angle.listings.filter((p) => DELIVERY_PLATFORMS.test(p)), language);
    return id
      ? `Kami lihat ${name} sudah tersedia di ${platforms}. Halaman pemesanan milik sendiri bisa membantu pelanggan setia memesan langsung, tanpa potongan komisi platform.`
      : `We noticed ${name} is available on ${platforms}. Your own ordering page could let regular customers order directly, without the platform commission.`;
  }
  if (angle.kind === 'booking') {
    return id
      ? `Di website ${angle.domain} kami belum melihat fitur booking atau pendaftaran online.`
      : `We could not find an online booking or registration option on ${angle.domain}.`;
  }
  return id
    ? `Dari informasi publik tentang ${name}${where}, kami melihat ada peluang untuk memperkuat kehadiran online-nya.`
    : `From public information about ${name}${where}, we see an opportunity to strengthen its online presence.`;
}

const SUBJECTS = {
  no_website: { id: (a) => `Website untuk ${a.name}`, en: (a) => `A website for ${a.name}` },
  website_issues: { id: (a) => `Beberapa masukan untuk website ${a.domain}`, en: (a) => `A few notes on ${a.domain}` },
  delivery: { id: (a) => `Pemesanan langsung untuk pelanggan ${a.name}`, en: (a) => `Direct ordering for ${a.name}` },
  booking: { id: (a) => `Booking online untuk ${a.name}`, en: (a) => `Online booking for ${a.name}` },
  generic: { id: (a) => `Ide digital untuk ${a.name}`, en: (a) => `Digital ideas for ${a.name}` },
};

export function buildTemplateMessage({ lead, angle, language, channel, sender }) {
  const id = language === 'id';
  const name = lead.business_name;
  const sentences = {
    greeting: id ? `Halo tim ${name},` : `Hi ${name} team,`,
    intro: id
      ? `Saya ${sender.name} dari NATY (Nusantara Technology), tim pengembang website dan software.`
      : `I'm ${sender.name} from NATY (Nusantara Technology), a website and software development team.`,
    observation: observation(angle, { name, city: lead.city, language }),
    offer: id ? `NATY bisa membantu membuat ${SERVICES[angle.service]?.id ?? SERVICES.business_website.id}.` : `NATY can help you build ${SERVICES[angle.service]?.en ?? SERVICES.business_website.en}.`,
    cta: id
      ? 'Apakah Anda terbuka untuk ngobrol singkat sekitar 15 menit dalam minggu ini? Waktunya bisa menyesuaikan Anda.'
      : 'Would you be open to a short 15-minute chat this week? Happy to work around your schedule.',
    signature: [id ? 'Salam,' : 'Best regards,', sender.title ? `${sender.name}, ${sender.title}` : sender.name, 'NATY — Turning ideas into software that works.', 'https://natynext.com'].join('\n'),
  };

  const footer = [OPT_OUT[language], channel === 'email' && sender.address ? sender.address : null].filter(Boolean).join('\n');
  const body =
    channel === 'whatsapp'
      ? [`${sentences.greeting} ${sentences.intro}`, sentences.observation, sentences.offer, sentences.cta, `${sender.name} — NATY (natynext.com)`, OPT_OUT[language]].join('\n\n')
      : [sentences.greeting, sentences.intro, sentences.observation, sentences.offer, sentences.cta, sentences.signature, footer].join('\n\n');

  return {
    subject: channel === 'email' ? SUBJECTS[angle.kind][language]({ name, domain: angle.domain }) : null,
    body,
  };
}

export function findingPhrase(findingId, language) {
  return FINDING_PHRASES[findingId]?.[language] ?? null;
}

export function serviceDescription(serviceId, language) {
  return SERVICES[serviceId]?.[language] ?? null;
}
