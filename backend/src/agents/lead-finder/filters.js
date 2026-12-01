// Cheap, deterministic pre-filter applied before the AI classifier. It only
// removes results that can never be a single business's own presence, so a
// false negative here is acceptable (the classifier still checks), while a
// false positive would silently drop a real lead.

const OWN_DOMAINS = ['natynext.com'];

const SOCIAL_DOMAINS = ['instagram.com', 'facebook.com', 'fb.com', 'tiktok.com', 'linkedin.com', 'twitter.com', 'x.com', 'threads.net'];

const EXCLUDED_DOMAINS = [
  // maps, directories, reviews
  'yelp.com', 'tripadvisor.com', 'tripadvisor.co.id', 'foursquare.com', 'zomato.com', 'yellowpages.com',
  'yellowpages.co.id', 'trustpilot.com', 'waze.com', 'cylex.co.id', 'indonetwork.co.id', 'opentable.com',
  'hotfrog.com', 'brownbook.net', 'dentist.com.sg', 'hipages.com.au', 'truelocal.com.au', 'yell.com',
  // health and lifestyle publishers that list many businesses
  'halodoc.com', 'alodokter.com', 'hellosehat.com', 'klikdokter.com', 'sehatq.com', 'doktersehat.com',
  // marketplaces, delivery and travel platforms
  'tokopedia.com', 'shopee.co.id', 'shopee.sg', 'shopee.com.my', 'bukalapak.com', 'lazada.co.id', 'lazada.sg',
  'lazada.com.my', 'blibli.com', 'gofood.co.id', 'grab.com', 'traveloka.com', 'tiket.com', 'agoda.com',
  'booking.com', 'airbnb.com', 'amazon.com', 'ebay.com', 'olx.co.id', 'rumah123.com', '99.co', 'propertyguru.com.sg',
  // news and media
  'detik.com', 'kompas.com', 'tribunnews.com', 'liputan6.com', 'cnnindonesia.com', 'kumparan.com', 'idntimes.com',
  'okezone.com', 'tempo.co', 'antaranews.com', 'merdeka.com', 'sindonews.com', 'suara.com', 'viva.co.id',
  'jpnn.com', 'cnbcindonesia.com', 'kontan.co.id', 'bisnis.com', 'straitstimes.com', 'thestar.com.my',
  'bbc.com', 'bbc.co.uk', 'cnn.com', 'nytimes.com', 'theguardian.com', 'abc.net.au', 'timeout.com',
  // reference, video, Q&A and jobs
  'wikipedia.org', 'wikimedia.org', 'youtube.com', 'youtu.be', 'medium.com', 'quora.com', 'reddit.com',
  'pinterest.com', 'scribd.com', 'slideshare.net', 'glassdoor.com', 'jobstreet.co.id', 'jobstreet.com',
  'indeed.com', 'kalibrr.com', 'glints.com',
];

const GOOGLE_DOMAIN = /(^|\.)google\.[a-z.]+$|^goo\.gl$|(^|\.)app\.goo\.gl$/;
const GOVERNMENT_SUFFIXES = ['.go.id', '.mil.id', '.gov', '.gov.sg', '.gov.my', '.gov.au', '.gov.uk', '.mil'];
const SOCIAL_NON_PROFILE_PATH =
  /^\/(p|reel|reels|explore|stories|hashtag|search|share|watch|events|groups|jobs|pulse|status|video)(\/|$)|\/(posts|videos|photos|status|reel)\//i;

const LISTICLE_TITLE = [
  /\btop\s*\d{1,3}\b/i,
  /\b\d{1,3}\s+(best|top|terbaik|rekomendasi|daftar|tempat|places|things|ways|tips|cara)\b/i,
  /\b(rekomendasi|daftar|list of)\s+\d{1,3}\b/i,
  /^\s*\d{1,3}\s+.*\b(terbaik|terpopuler|populer|favorit|best|recommended|popular)\b/i,
];

const matchesDomain = (domain, list) => list.some((d) => domain === d || domain.endsWith(`.${d}`));

export function prefilterResult(result) {
  const domain = result.domain;
  if (matchesDomain(domain, OWN_DOMAINS)) return { keep: false, reason: 'own_domain' };
  if (GOVERNMENT_SUFFIXES.some((suffix) => domain.endsWith(suffix))) return { keep: false, reason: 'government' };

  if (matchesDomain(domain, SOCIAL_DOMAINS)) {
    const path = new URL(result.url).pathname;
    if (path === '/' || path === '' || SOCIAL_NON_PROFILE_PATH.test(path)) {
      return { keep: false, reason: 'social_non_profile' };
    }
    return { keep: true, kind: 'social_profile' };
  }

  if (GOOGLE_DOMAIN.test(domain) || matchesDomain(domain, EXCLUDED_DOMAINS)) {
    return { keep: false, reason: 'directory_media_or_marketplace' };
  }
  if (LISTICLE_TITLE.some((pattern) => pattern.test(result.title))) {
    return { keep: false, reason: 'listicle_title' };
  }
  return { keep: true, kind: 'website' };
}

export function isSocialDomain(domain) {
  return matchesDomain(domain, SOCIAL_DOMAINS);
}
