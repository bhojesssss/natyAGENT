import { OSM_ATTRIBUTION, OSM_LICENSE } from '../../services/geoapify.js';
import { normalizeBusinessName, normalizeDomain, normalizeUrl } from '../../utils/normalize.js';
import { isBusinessCategory } from './categories.js';
import { brandKey, isChainName } from './chains.js';
import { prefilterResult } from './filters.js';

// Turns Geoapify (OpenStreetMap) places into lead candidates. The data is
// already structured as one business per place, so no AI classification is
// needed. A missing website tag only means OpenStreetMap does not list one:
// it is never evidence that the business has no website.

function classifyWebsite(value) {
  if (!value) return null;
  const url = normalizeUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  const domain = url ? normalizeDomain(url) : null;
  if (!url || !domain?.includes('.')) return null;
  const verdict = prefilterResult({ url, domain, title: '' });
  return { url, domain, kind: verdict.keep ? verdict.kind : verdict.reason };
}

const PUBLIC_OPERATORS = new Set(['government', 'public', 'military']);
// Indonesian public facilities rarely carry operator tags, so their names are
// checked too: community health centres, state hospitals and state schools.
const PUBLIC_FACILITY_NAME =
  /^(puskesmas|pustu|posyandu|poskesdes|polindes|rsud|rsup|rs bhayangkara|dinas|kantor (kelurahan|kecamatan|desa|camat|lurah))\b|\b(sd|smp|sma|smk|mi|mts|ma|universitas|politeknik|institut|sekolah tinggi)\s+negeri\b|\b(sdn|smpn|sman|smkn|min|mtsn)\s*\d/i;

// Brands of places that OpenStreetMap links to Wikidata (well-known chains),
// used to catch untagged branches of the same chain in the same run.
export function notableBrandKeys(places) {
  return places.filter((place) => place.brandWikidata).flatMap((place) => [brandKey(place.brand), brandKey(place.name)]).filter(Boolean);
}

export function placeVerdict(place, campaign, { seenBrands = [] } = {}) {
  if (!place.name) return { keep: false, reason: 'unnamed' };
  if (place.countryCode && place.countryCode !== campaign.target_country_code) return { keep: false, reason: 'other_country' };
  // A local branch of a large chain cannot commission its own software.
  if (place.brandWikidata || isChainName(normalizeBusinessName(place.name), seenBrands)) return { keep: false, reason: 'chain_branch' };
  if (PUBLIC_OPERATORS.has(place.operatorType) || PUBLIC_FACILITY_NAME.test(place.name)) return { keep: false, reason: 'public_facility' };
  const website = classifyWebsite(place.website);
  if (website?.kind === 'own_domain') return { keep: false, reason: 'own_business' };
  if (website?.kind === 'government') return { keep: false, reason: 'government' };
  return { keep: true };
}

const categoryLabel = (category) => category.split('.').pop().replace(/_/g, ' ');

export function describePlace(place) {
  const lines = [`OpenStreetMap listing (via Geoapify) for "${place.name}".`];
  const categories = [...new Set(place.categories.filter(isBusinessCategory).map(categoryLabel))];
  if (categories.length) lines.push(`Categories: ${categories.slice(0, 6).join(', ')}.`);
  if (place.address) lines.push(`Address: ${place.address}.`);
  if (place.website) lines.push(`Website listed: ${place.website}.`);
  if (place.phone) lines.push(`Phone listed: ${place.phone}.`);
  if (place.email) lines.push(`Email listed: ${place.email}.`);
  if (place.openingHours) lines.push(`Opening hours: ${place.openingHours}.`);
  for (const [network, handle] of Object.entries(place.socials ?? {})) lines.push(`${network}: ${handle}.`);
  if (!place.website) lines.push('No website is listed on OpenStreetMap (this does not mean the business has none).');
  return lines.join(' ');
}

export function toPlaceCandidate({ place, campaign, query, retrievedAt = new Date().toISOString() }) {
  const site = classifyWebsite(place.website);
  const website = site?.kind === 'website' ? site : null;
  const socials = { ...place.socials, ...(site?.kind === 'social_profile' ? { website_field: site.url } : {}) };
  const completeness =
    (place.website ? 3 : 0) + (place.phone ? 2 : 0) + (place.email ? 1 : 0) + (place.openingHours ? 1 : 0) + (place.address ? 1 : 0) + (Object.keys(socials).length ? 1 : 0);

  return {
    score: completeness,
    lead: {
      campaign_id: campaign.id,
      business_name: place.name,
      normalized_name: normalizeBusinessName(place.name),
      industry: query.industry,
      country_code: campaign.target_country_code,
      // The campaign's city keeps leads comparable across sources; the
      // place's own locality stays in the address.
      city: query.city ?? place.city ?? null,
      address: place.address,
      website_url: website ? new URL(website.url).origin : null,
      website_domain: website?.domain ?? null,
      public_phone: place.phone,
      public_email: place.email,
      status: 'new',
    },
    source: {
      source_type: 'geoapify',
      source_url: place.url,
      external_id: place.osm ? `osm:${place.osm.type}/${place.osm.id}` : place.placeId ? `geoapify:${place.placeId}` : null,
      retrieved_at: retrievedAt,
      raw_data: {
        provider: 'geoapify',
        datasource: 'openstreetmap',
        attribution: OSM_ATTRIBUTION,
        license: OSM_LICENSE,
        query: query.text,
        title: place.name,
        snippet: describePlace(place),
        categories: place.categories,
        address: place.address,
        locality: place.city,
        coordinates: place.lat !== null && place.lon !== null ? { lat: place.lat, lon: place.lon } : null,
        place_id: place.placeId,
        osm: place.osm,
        contact: {
          website: place.website,
          phone: place.phone,
          email: place.email,
          opening_hours: place.openingHours,
          socials,
        },
      },
    },
  };
}
