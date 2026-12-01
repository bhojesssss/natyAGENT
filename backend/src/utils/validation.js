import { z } from 'zod';

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const NON_COUNTRY_REGIONS = new Set(['EU', 'EZ', 'UN', 'ZZ']);

export function isCountryCode(code) {
  if (!/^[A-Z]{2}$/.test(code) || NON_COUNTRY_REGIONS.has(code)) return false;
  try {
    const name = regionNames.of(code);
    return Boolean(name) && name !== code;
  } catch {
    return false;
  }
}

export function countryName(code) {
  return isCountryCode(code) ? regionNames.of(code) : undefined;
}

export const countryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isCountryCode, 'Must be a valid ISO 3166-1 alpha-2 country code (e.g. ID, SG, AU)');

export const idParamsSchema = z.object({ id: z.uuid('id must be a UUID') });

export const paginationSchema = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
};
