import { countryName } from '../../utils/validation.js';
import { placeCategoriesFor } from './categories.js';

const VARIANTS = {
  id: [
    (industry, place) => `${industry} ${place}`,
    (industry, place) => `${industry} di ${place}`,
    (industry, place) => `${industry} ${place} website resmi`,
  ],
  en: [
    (industry, place) => `${industry} ${place}`,
    (industry, place) => `${industry} in ${place}`,
    (industry, place) => `${industry} ${place} official website`,
  ],
};

// Ordered so that early runs cover every industry/city pair before trying
// alternative phrasings of the same pair.
export function buildDiscoveryQueries(campaign) {
  const industries = campaign.target_industries ?? [];
  const cities = campaign.target_cities ?? [];
  const places = cities.length ? cities : [countryName(campaign.target_country_code) ?? campaign.target_country_code];
  const variants = VARIANTS[campaign.preferred_language] ?? VARIANTS.en;

  const seen = new Set();
  const queries = [];
  for (const variant of variants) {
    for (const industry of industries) {
      for (const place of places) {
        const text = variant(industry, place).replace(/\s+/g, ' ').trim();
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        queries.push({ text, industry, city: cities.length ? place : null });
      }
    }
  }
  return queries;
}

export function selectPendingQueries(queries, executedTexts, maxQueries) {
  const done = new Set(executedTexts.map((text) => text.toLowerCase()));
  return queries.filter((query) => !done.has(query.text.toLowerCase())).slice(0, maxQueries);
}

// Places pages per industry and area. Later pages are only requested once
// every pair has been covered; the Lead Finder skips them once an earlier
// page of the same pair comes back short.
export const PLACE_QUERY_PAGES = 5;

export const placeQueryText = (industry, areaName, page) => `places: ${industry} @ ${areaName} #${page + 1}`;

export function buildPlaceQueries(campaign, { fromPage = 0, toPage = PLACE_QUERY_PAGES } = {}) {
  const cities = campaign.target_cities ?? [];
  const countryLabel = countryName(campaign.target_country_code) ?? campaign.target_country_code;
  const areas = cities.length
    ? cities.map((city) => ({ name: city, type: 'city', city }))
    : [{ name: countryLabel, type: 'country', city: null }];

  const seen = new Set();
  const queries = [];
  for (let page = fromPage; page < toPage; page += 1) {
    for (const industry of campaign.target_industries ?? []) {
      const categories = placeCategoriesFor(industry);
      if (!categories.length) continue;
      for (const area of areas) {
        const text = placeQueryText(industry, area.name, page);
        if (seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        queries.push({ source: 'places', text, industry, city: area.city, area: { name: area.name, type: area.type }, categories, page });
      }
    }
  }
  return queries;
}

// Places first (structured, no AI cost), then web search for industries that
// have no place category, then deeper Places pages, then web search as a
// supplement for the mapped industries.
export function planDiscoveryQueries(campaign, { places = false, search = true } = {}) {
  const searchQueries = search ? buildDiscoveryQueries(campaign) : [];
  if (!places) return searchQueries;
  const mapped = (query) => placeCategoriesFor(query.industry).length > 0;
  return [
    ...buildPlaceQueries(campaign, { toPage: 1 }),
    ...searchQueries.filter((query) => !mapped(query)),
    ...buildPlaceQueries(campaign, { fromPage: 1 }),
    ...searchQueries.filter(mapped),
  ];
}
