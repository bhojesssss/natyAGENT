// Normalisation used for deduplication. Keys are compared, never displayed.

const LEGAL_TERMS = new Set([
  'pt', 'cv', 'tbk', 'ud', 'pd', 'persero', 'yayasan',
  'pte', 'ltd', 'limited', 'sdn', 'bhd', 'berhad', 'pty', 'plc', 'llp',
  'inc', 'incorporated', 'llc', 'corp', 'corporation', 'co', 'company',
]);

const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|igshid$|hl$|ref$|ref_src$|mc_)/i;

export function stripDiacritics(value) {
  return value.normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

export function normalizeText(value) {
  return stripDiacritics(String(value ?? ''))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeBusinessName(name) {
  return normalizeText(name)
    .split(' ')
    .filter((word) => word && !LEGAL_TERMS.has(word))
    .join(' ');
}

export function normalizeDomain(input) {
  if (!input) return null;
  try {
    const host = input.includes('://') ? new URL(input).hostname : new URL(`https://${input}`).hostname;
    return host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

export function normalizeUrl(input) {
  try {
    const url = new URL(input);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${path}${url.search}`;
  } catch {
    return null;
  }
}
