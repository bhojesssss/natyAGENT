import { normalizeBusinessName, normalizeDomain, normalizeText } from '../../utils/normalize.js';
import { countryName } from '../../utils/validation.js';
import { isBusinessCategory } from '../lead-finder/categories.js';
import { prefilterResult } from '../lead-finder/filters.js';

// Research without AI: every statement is derived from structured data
// (discovery listings, the website audit, web search results) and cites the
// numbered source it came from. Nothing is inferred from free text, so the
// result is narrower than AI research but never invented.

export const RULES_MODEL = 'rules-v1';

const SEVERITY_WEIGHT = { high: 6, medium: 3, low: 1, info: 0 };

// Beauty comes before health so that "klinik kecantikan" is not a clinic.
const GROUP_PATTERNS = [
  ['beauty', /\b(salon|spa|beauty|kecantikan|barber\w*|aesthetic|estetika?|hairdresser|nail)\b/],
  ['health', /\b(klinik|clinic|dokter|doctor|dentist\w*|dental|gigi|hospital|rumah sakit|apotek|pharmacy|medical|healthcare|praxis|fisioterapi|physiotherap\w*|veterinary|hewan)\b/],
  ['food', /\b(cafe|kafe|coffee|kopi|restoran|restaurant|resto|rumah makan|warung|kuliner|food|bakery|roti|catering|katering|fast food|ice cream)\b/],
  ['hospitality', /\b(hotel|penginapan|guest house|homestay|villa|resort|hostel|motel|accommodation)\b/],
  ['education', /\b(sekolah|school|kursus|bimbel|education|pendidikan|academy|akademi|university|universitas|college|kindergarten|childcare|paud)\b/],
  ['retail', /\b(toko|shop|store|retail|butik|boutique|commercial|supermarket|minimarket|grosir|wholesale|distributor|supplier|furniture|clothing|elektronik|electronics|florist|jewelry|perhiasan|optik|optician)\b/],
];

const GROUPS = {
  food: {
    label: 'food and beverage business',
    website: { service: 'business_website', title: 'Own website with menu, location and ordering links', need: 'Menu, opening hours and ordering information online' },
    gaps: ['Menu and price range', 'Ordering and delivery channels', 'Number of outlets'],
  },
  health: {
    label: 'healthcare practice',
    website: { service: 'business_website', title: 'Website with services, practitioners and appointment requests', need: 'Patients finding services and booking appointments online' },
    booking: { title: 'Online appointment booking', need: 'Appointment scheduling' },
    gaps: ['Services and practitioners', 'Current appointment process', 'Number of branches'],
  },
  beauty: {
    label: 'beauty and personal care business',
    website: { service: 'business_website', title: 'Website with treatments, prices and booking requests', need: 'Clients browsing treatments and booking online' },
    booking: { title: 'Online treatment booking', need: 'Appointment scheduling' },
    gaps: ['Treatments and price list', 'Current booking process', 'Number of outlets'],
  },
  hospitality: {
    label: 'accommodation business',
    website: { service: 'business_website', title: 'Website with rooms, photos and direct booking requests', need: 'Guests booking directly instead of through travel platforms' },
    booking: { title: 'Direct room booking', need: 'Reservations' },
    gaps: ['Room types and rates', 'Share of bookings through travel platforms'],
  },
  education: {
    label: 'education provider',
    website: { service: 'business_website', title: 'Website with programmes, fees and online registration', need: 'Prospective students finding programmes and registering online' },
    booking: { title: 'Online registration and enquiries', need: 'Student registration' },
    gaps: ['Programmes offered', 'Current registration process', 'Number of students'],
  },
  retail: {
    label: 'retail or trading business',
    website: { service: 'ecommerce_website', title: 'Online store with product catalogue', need: 'Customers browsing products and ordering online' },
    store: true,
    gaps: ['Product range', 'Current sales channels', 'Order volume'],
  },
  other: {
    label: 'business',
    website: { service: 'company_profile_website', title: 'Company profile website', need: 'Prospects finding and checking the business online' },
    gaps: ['Products or services offered', 'Size of the business', 'Current sales channels'],
  },
};

const LISTING_PLATFORMS = [
  { pattern: /(^|\.)gofood\.co\.id$/, name: 'GoFood', kind: 'delivery' },
  { pattern: /(^|\.)grab\.com$/, path: /\/food|restaurant/i, name: 'GrabFood', kind: 'delivery' },
  { pattern: /(^|\.)shopee\.co\.id$/, name: 'Shopee', kind: 'marketplace' },
  { pattern: /(^|\.)tokopedia\.com$/, name: 'Tokopedia', kind: 'marketplace' },
  { pattern: /(^|\.)tripadvisor\.(com|co\.id)$/, name: 'Tripadvisor', kind: 'reviews' },
  { pattern: /(^|\.)zomato\.com$/, name: 'Zomato', kind: 'reviews' },
  { pattern: /(^|\.)traveloka\.com$/, name: 'Traveloka', kind: 'booking' },
  { pattern: /(^|\.)tiket\.com$/, name: 'tiket.com', kind: 'booking' },
  { pattern: /(^|\.)agoda\.com$/, name: 'Agoda', kind: 'booking' },
  { pattern: /(^|\.)booking\.com$/, name: 'Booking.com', kind: 'booking' },
  { pattern: /(^|\.)halodoc\.com$/, name: 'Halodoc', kind: 'booking' },
  { pattern: /(^|\.)alodokter\.com$/, name: 'Alodokter', kind: 'booking' },
  { pattern: /(^|\.)google\.[a-z.]+$/, path: /\/maps/i, name: 'Google Maps', kind: 'map' },
  { pattern: /(^|\.)foursquare\.com$/, name: 'Foursquare', kind: 'reviews' },
  { pattern: /(^|\.)yelp\.com$/, name: 'Yelp', kind: 'reviews' },
];

const SOCIAL_NETWORKS = [
  ['Instagram', /(^|\.)instagram\.com$/],
  ['Facebook', /(^|\.)(facebook\.com|fb\.com)$/],
  ['TikTok', /(^|\.)tiktok\.com$/],
  ['LinkedIn', /(^|\.)linkedin\.com$/],
  ['YouTube', /(^|\.)(youtube\.com|youtu\.be)$/],
  ['X', /(^|\.)(twitter\.com|x\.com)$/],
];

const GENERIC_NAME_WORDS = new Set([
  'kopi', 'cafe', 'kafe', 'coffee', 'klinik', 'clinic', 'gigi', 'dental', 'dentist', 'dokter', 'drg', 'restoran', 'restaurant',
  'resto', 'warung', 'rumah', 'makan', 'toko', 'the', 'and', 'dan', 'di', 'salon', 'hotel', 'shop', 'store', 'house', 'center',
  'centre', 'care', 'eatery', 'kedai', 'bakery', 'sekolah', 'school', 'studio', 'group', 'indonesia', 'official',
]);

const BOOKING_TEXT = /\b(booking|book now|book an appointment|reservasi|reservation|janji temu|appointment|daftar sekarang|registrasi|pendaftaran|jadwal)\b/i;

const clip = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
const categoryLabel = (category) => category.split('.').pop().replace(/_/g, ' ');
const article = (word) => (/^[AEIOU]/i.test(word) ? 'an' : 'a');

export function industryGroup({ industry, categories = [], businessType } = {}) {
  const text = normalizeText([industry, businessType, ...categories.map((c) => c.replace(/[._]/g, ' '))].filter(Boolean).join(' '));
  return GROUP_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other';
}

function listingFor(url) {
  const host = hostOf(url);
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  return LISTING_PLATFORMS.find((p) => p.pattern.test(host) && (!p.path || p.path.test(path))) ?? null;
}

const socialNetworkFor = (url) => SOCIAL_NETWORKS.find(([, pattern]) => pattern.test(hostOf(url)))?.[0] ?? null;

// The domain must carry the business name: every distinctive word of it, or
// the whole compact name when every word is generic ("Kopi Kenangan" →
// "kenangan"; "Klinik Gigi" → "klinikgigi").
export function domainMatchesName(domain, businessName) {
  const label = String(domain ?? '').split('.')[0].replace(/[^a-z0-9]/g, '');
  const words = normalizeBusinessName(businessName).split(' ').filter(Boolean);
  if (!label || !words.length) return false;
  const distinctive = words.filter((word) => word.length >= 3 && !GENERIC_NAME_WORDS.has(word));
  return distinctive.length ? distinctive.every((word) => label.includes(word)) : label.includes(words.join(''));
}

function websiteStatusFrom({ lead, audit, ownWebsiteCandidate, searchStatus }) {
  if (lead.website_url && audit) {
    const ids = new Set((audit.findings ?? []).map((f) => f.id));
    if (audit.is_reachable === false || ids.has('http_error') || ids.has('site_unreachable')) return 'unreachable';
    if (ids.has('analyzer_blocked') || ids.has('robots_disallowed')) return 'unknown';
    const weight = (audit.findings ?? []).reduce((sum, f) => sum + (SEVERITY_WEIGHT[f.severity] ?? 0), 0);
    if (weight >= 15) return 'basic';
    if (weight >= 6) return 'adequate';
    return 'strong';
  }
  if (lead.website_url || ownWebsiteCandidate) return 'unknown';
  return searchStatus === 'ok' ? 'none' : 'unknown';
}

export function researchByRules({ lead, audit = null, sources, findings, search = { status: 'skipped', results: [] } }) {
  const verifiedFacts = [];
  const cited = new Set();
  const socialProfiles = [];
  const otherListings = [];
  const seenLinks = new Set();
  const categories = [];
  let ownWebsiteCandidate = null;

  const fact = (text, topic, source) => {
    verifiedFacts.push({ fact: clip(text, 400), topic, source_ref: source.id, source_url: source.url });
    cited.add(source.url);
  };
  const link = (list, labelKey, label, url, source) => {
    const key = url.toLowerCase();
    if (seenLinks.has(key)) return false;
    seenLinks.add(key);
    list.push({ [labelKey]: label, url, source_ref: source.id });
    return true;
  };

  const rawBySourceUrl = new Map((lead.sources ?? []).map((s) => [s.source_url, s]));
  for (const source of sources.filter((s) => s.kind === 'discovery')) {
    const raw = rawBySourceUrl.get(source.url)?.raw_data ?? {};
    if (raw.provider === 'geoapify') {
      const labels = [...new Set((raw.categories ?? []).filter(isBusinessCategory).map(categoryLabel))];
      categories.push(...(raw.categories ?? []));
      if (labels.length) fact(`Listed on OpenStreetMap as: ${labels.slice(0, 4).join(', ')}.`, 'business', source);
      if (raw.address) fact(`Address listed: ${raw.address}.`, 'business', source);
      if (raw.contact?.phone) fact(`Phone number listed: ${raw.contact.phone}.`, 'business', source);
      if (raw.contact?.email) fact(`Email address listed: ${raw.contact.email}.`, 'business', source);
      if (raw.contact?.opening_hours) fact(`Opening hours listed: ${raw.contact.opening_hours}.`, 'operations', source);
      if (raw.contact?.website) fact(`Website listed on OpenStreetMap: ${raw.contact.website}.`, 'digital_presence', source);
      for (const [network, value] of Object.entries(raw.contact?.socials ?? {})) {
        fact(`${network === 'website_field' ? 'Social profile' : network} listed on OpenStreetMap: ${value}.`, 'digital_presence', source);
      }
      continue;
    }
    const network = socialNetworkFor(source.url);
    if (network) {
      if (link(socialProfiles, 'network', network, source.url, source)) fact(`Has ${article(network)} ${network} profile: ${source.url}.`, 'digital_presence', source);
    } else if (normalizeDomain(source.url) === lead.website_domain) {
      fact(`The business website ${hostOf(source.url)} was found through web search.`, 'digital_presence', source);
    }
  }

  const signals = audit?.raw_result?.signals;
  const website = sources.find((s) => s.kind === 'website');
  const auditUsable = Boolean(website && signals && audit.is_reachable !== false);
  if (auditUsable) {
    fact(`The website ${hostOf(website.url)} loads over ${audit.uses_https ? 'HTTPS' : 'plain HTTP'}.`, 'digital_presence', website);
    if (signals.platform) fact(`The website runs on ${signals.platform}.`, 'digital_presence', website);
    const channels = [signals.links?.whatsapp && 'WhatsApp', signals.links?.phone && 'a phone number', signals.links?.email && 'an email address'].filter(Boolean);
    if (channels.length) fact(`The website links to ${channels.join(', ')}.`, 'digital_presence', website);
    if (signals.forms) fact('The website has at least one form.', 'digital_presence', website);
    if (signals.hasEcommerceSignals) fact('The website shows shopping cart or checkout features.', 'digital_presence', website);
    for (const [network, url] of Object.entries(signals.socialProfiles ?? {})) {
      const label = socialNetworkFor(url) ?? network;
      if (link(socialProfiles, 'network', label, url, website)) fact(`The website links to ${article(label)} ${label} profile.`, 'digital_presence', website);
    }
  }

  const listings = [];
  for (const source of sources.filter((s) => s.kind === 'web_search')) {
    const network = socialNetworkFor(source.url);
    const verdict = prefilterResult({ url: source.url, domain: hostOf(source.url), title: source.title ?? '' });
    if (network) {
      if (verdict.kind === 'social_profile' && link(socialProfiles, 'network', network, source.url, source)) {
        fact(`Has ${article(network)} ${network} profile: ${source.url}.`, 'digital_presence', source);
      }
      continue;
    }
    const platform = listingFor(source.url);
    if (platform) {
      if (link(otherListings, 'platform', platform.name, source.url, source)) {
        listings.push({ ...platform, source });
        fact(`Listed on ${platform.name}.`, 'digital_presence', source);
      }
      continue;
    }
    const domain = normalizeDomain(source.url);
    if (!lead.website_url && !ownWebsiteCandidate && verdict.keep && verdict.kind === 'website' && domainMatchesName(domain, lead.business_name)) {
      ownWebsiteCandidate = { url: new URL(source.url).origin, domain, source };
      fact(`A website on ${domain} appears in web search results for the business name.`, 'digital_presence', source);
    }
  }

  const group = industryGroup({ industry: lead.industry, categories });
  const profile = GROUPS[group];
  const status = websiteStatusFrom({ lead, audit, ownWebsiteCandidate, searchStatus: search.status });
  const findingRefs = (predicate) => findings.filter((f) => predicate(f)).map((f) => f.id);
  const discoveryRefs = sources.filter((s) => s.kind === 'discovery').map((s) => s.id);
  const searchedCount = sources.filter((s) => s.kind === 'web_search').length;

  const hasBooking = auditUsable ? Boolean(signals.forms && BOOKING_TEXT.test(`${signals.textExcerpt ?? ''} ${signals.title ?? ''}`)) : null;
  const hasStore = auditUsable ? Boolean(signals.hasEcommerceSignals) : null;

  const opportunities = [];
  const opportunity = (service, title, description, refs, priority) => {
    const evidence = [...new Set(refs)].filter(Boolean);
    if (evidence.length) opportunities.push({ title, description: clip(description, 600), naty_service: service, evidence_refs: evidence, priority });
  };

  if (status === 'none') {
    opportunity(
      profile.website.service,
      profile.website.title,
      `No website was found for this business: OpenStreetMap lists none and ${searchedCount ? `none of ${searchedCount} matching web search results is its own site` : 'web search found no own site'}. It may still have one that was not found.`,
      [...discoveryRefs, ...sources.filter((s) => s.kind === 'web_search').map((s) => s.id)].slice(0, 4),
      'high',
    );
  }
  if (status === 'unreachable') {
    opportunity('business_website', 'Restore or rebuild the website', 'The website could not be loaded or returned an error during the audit.', findingRefs((f) => ['site_unreachable', 'http_error'].includes(f.finding_id)), 'high');
  }
  if (status === 'basic') {
    opportunity('business_website', 'Modernise the website', 'The audit found several serious issues (security, mobile layout, speed or outdated content).', findingRefs((f) => f.severity === 'high' || f.finding_id === 'outdated_copyright'), 'high');
  }
  if (auditUsable && status !== 'unreachable') {
    const contactRefs = findingRefs((f) => ['no_contact_path', 'no_whatsapp_link', 'no_contact_form'].includes(f.finding_id));
    if (contactRefs.length) {
      opportunity('landing_page', 'Clear contact and enquiry paths', 'Visitors have no direct way, or no quick WhatsApp option, to contact the business from the homepage.', contactRefs, contactRefs.length > 1 ? 'medium' : 'low');
    }
  }
  if (profile.booking && hasBooking === false) {
    opportunity('custom_web_application', profile.booking.title, `The website shows no booking or registration flow, which ${profile.label}s commonly use.`, [website?.id], 'medium');
  }
  if (group === 'food') {
    const delivery = listings.filter((l) => l.kind === 'delivery');
    if (delivery.length && !hasStore) {
      opportunity('ecommerce_website', 'Direct online ordering', `The business sells through ${delivery.map((l) => l.name).join(' and ')}; its own ordering page would avoid platform commission on repeat customers.`, delivery.map((l) => l.source.id), 'medium');
    }
  }
  if (profile.store && hasStore === false) {
    opportunity('ecommerce_website', 'Online store', 'The website has no shopping cart or checkout.', [website?.id], 'medium');
  }

  const order = { high: 0, medium: 1, low: 2 };
  opportunities.sort((a, b) => order[a.priority] - order[b.priority]);
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  for (const item of opportunities) {
    for (const ref of item.evidence_refs) if (sourceById.has(ref)) cited.add(sourceById.get(ref).url);
  }
  const recommendedServices = [...new Set(opportunities.map((o) => o.naty_service))].slice(0, 3);

  const assumptions = [];
  if (status === 'none') {
    assumptions.push({ assumption: 'The business may rely on walk-in customers, social media or platform listings instead of a website.', basis: 'No own website was found in the sources checked.', confidence: 'medium' });
  }
  if (!auditUsable && lead.website_url) {
    assumptions.push({ assumption: 'Website quality is unknown.', basis: 'The website could not be analysed.', confidence: 'low' });
  }

  const operationalNeeds = opportunities.length ? [{ need: profile.website.need, basis: `Typical for a ${profile.label}; not confirmed by a source.`, is_assumption: true }] : [];
  const dataGaps = [...profile.gaps, 'Decision maker and preferred contact channel'];
  if (!auditUsable) dataGaps.push('Website quality (not measured)');
  if (search.status !== 'ok') dataGaps.push('Web presence beyond the discovery source (web search not run)');

  const labels = [...new Set(categories.filter(isBusinessCategory).map(categoryLabel))];
  const businessType = labels[0] ? labels[0].replace(/^./, (c) => c.toUpperCase()) : clip(lead.industry, 100) || null;
  const place = [lead.city, countryName(lead.country_code)].filter(Boolean).join(', ');
  const presence =
    status === 'none'
      ? 'No own website was found in the sources checked.'
      : status === 'unknown' && ownWebsiteCandidate
        ? `A possible website was found at ${ownWebsiteCandidate.domain}.`
        : auditUsable
          ? `Its website was audited (${findings.filter((f) => f.severity === 'high').length} high-severity issues).`
          : 'Its website could not be assessed.';
  const extras = [socialProfiles.length && `${socialProfiles.length} social profile(s)`, otherListings.length && `${otherListings.length} platform listing(s)`].filter(Boolean);

  return {
    business_type: businessType,
    summary: clip(`${lead.business_name} is a ${(businessType ?? profile.label).toLowerCase()}${place ? ` in ${place}` : ''}. ${presence}${extras.length ? ` Found: ${extras.join(', ')}.` : ''}`, 600),
    verified_facts: verifiedFacts,
    assumptions,
    services_offered: [],
    operational_needs: operationalNeeds,
    digital_presence: {
      website_status: status,
      website_notes: clip(presence, 500),
      website_url: ownWebsiteCandidate?.url ?? null,
      social_profiles: socialProfiles.map(({ network, url }) => ({ network, url })),
      other_listings: otherListings.map(({ platform, url }) => ({ platform, url })),
      has_online_booking: hasBooking,
      has_online_store: hasStore,
    },
    opportunities,
    recommended_services: recommendedServices,
    confidence: verifiedFacts.length >= 4 && (auditUsable || search.status === 'ok') ? 'medium' : 'low',
    data_gaps: dataGaps.slice(0, 10),
    source_urls: [...cited],
  };
}
