import { normalizeText } from '../../utils/normalize.js';

// Maps a campaign industry (free text, Indonesian or English) to Geoapify
// place categories. Industries without a match are found through web search
// only. Fallback rules apply only when no specific rule matched, so that
// "Klinik gigi" becomes dentists rather than every clinic. IT companies are
// left out on purpose: they are NATY's competitors, not its clients.
export const PLACE_CATEGORY_RULES = [
  { pattern: /\b(dokter gigi|klinik gigi|drg|dental|dentist\w*|orthodont\w*|ortodont\w*)\b/, categories: ['healthcare.dentist'] },
  { pattern: /\b(salon|barber\w*|spa|kecantikan|beauty|aesthetic|estetika?|skin ?care|nail art)\b/, categories: ['service.beauty'] },
  { pattern: /\b(rumah sakit|hospital)\b/, categories: ['healthcare.hospital'] },
  { pattern: /\b(apotek|apotik|pharmacy|drugstore|farmasi)\b/, categories: ['healthcare.pharmacy'] },
  { pattern: /\b(dokter hewan|klinik hewan|veterinar\w*|vet)\b/, categories: ['pet.veterinary'] },
  { pattern: /\b(pet ?shop|toko hewan|pet store|pet grooming)\b/, categories: ['pet.shop', 'pet.service'] },
  { pattern: /\b(cafe|kafe|coffee ?shop|coffee|kopi|kedai kopi|tea house)\b/, categories: ['catering.cafe'] },
  {
    pattern: /\b(restoran|restaurant|resto|rumah makan|warung makan|warung|kuliner|culinary|catering|katering|makanan|food|f and b|bistro|eatery)\b/,
    categories: ['catering.restaurant', 'catering.fast_food'],
  },
  { pattern: /\b(bakery|toko roti|roti|toko kue|pastry|patisserie|cake shop)\b/, categories: ['commercial.food_and_drink.bakery'] },
  { pattern: /\b(hotel|penginapan|guest ?house|homestay|villa|resort|hostel|motel|losmen|akomodasi|accommodation)\b/, categories: ['accommodation'] },
  { pattern: /\b(paud|taman kanak kanak|daycare|day care|penitipan anak|kindergarten|pre ?school)\b/, categories: ['childcare'] },
  {
    pattern: /\b(sekolah|school|kursus|bimbel|bimbingan belajar|tutor\w*|lembaga pendidikan|pendidikan|education\w*|academy|akademi|kampus|universitas|university|college|lembaga bahasa)\b/,
    categories: ['education.school', 'education.language_school', 'education.music_school', 'education.driving_school', 'education.college', 'education.university'],
  },
  { pattern: /\b(gym|fitness|kebugaran|yoga|pilates|crossfit)\b/, categories: ['sport.fitness'] },
  { pattern: /\b(interior|furniture|furnitur|mebel|meubel|perabot|home decor)\b/, categories: ['commercial.furniture_and_interior'] },
  { pattern: /\b(toko bangunan|material bangunan|bahan bangunan|building materials?|hardware store|perkakas)\b/, categories: ['commercial.houseware_and_hardware'] },
  { pattern: /\b(butik|boutique|fashion|pakaian|busana|clothing|apparel)\b/, categories: ['commercial.clothing'] },
  { pattern: /\b(toko elektronik|elektronik|electronics?|gadget|handphone|smartphone|ponsel|komputer|computer store|laptop)\b/, categories: ['commercial.elektronics'] },
  { pattern: /\b(perhiasan|jewel\w*|toko emas)\b/, categories: ['commercial.jewelry'] },
  { pattern: /\b(florist|toko bunga|flower shop)\b/, categories: ['commercial.florist'] },
  { pattern: /\b(optik|optical|optician)\b/, categories: ['commercial.health_and_beauty.optician'] },
  { pattern: /\b(supermarket|minimarket|swalayan|grocery|groceries|toko kelontong)\b/, categories: ['commercial.supermarket', 'commercial.convenience'] },
  { pattern: /\b(distributor|supplier|grosir|wholesale\w*|pemasok)\b/, categories: ['commercial.trade'] },
  { pattern: /\b(bengkel|car repair|auto repair|servis mobil|service mobil|servis motor|service motor|car wash|cuci mobil)\b/, categories: ['service.vehicle.repair', 'service.vehicle.car_wash'] },
  { pattern: /\b(dealer|showroom|otomotif|automotive)\b/, categories: ['commercial.vehicle'] },
  { pattern: /\b(rental mobil|sewa mobil|car rental|rent a car)\b/, categories: ['rental.car'] },
  { pattern: /\b(laundry|binatu|dry clean\w*)\b/, categories: ['service.cleaning'] },
  { pattern: /\b(fotografer|fotografi|photograph\w*|studio foto)\b/, categories: ['service.photographer'] },
  { pattern: /\b(wedding|pernikahan|bridal)\b/, categories: ['commercial.wedding'] },
  { pattern: /\b(penjahit|tailor\w*)\b/, categories: ['service.tailor'] },
  { pattern: /\b(travel|tour|tours|biro perjalanan|agen perjalanan|umroh|umrah|haji)\b/, categories: ['service.travel_agency', 'office.travel_agent'] },
  { pattern: /\b(properti|property|real estate|realty|realtor|estate agent|perumahan)\b/, categories: ['office.estate_agent'] },
  { pattern: /\b(pengacara|advokat|law ?firm|lawyers?|kantor hukum|konsultan hukum)\b/, categories: ['office.lawyer'] },
  { pattern: /\b(notaris|notary|ppat)\b/, categories: ['office.notary'] },
  { pattern: /\b(akuntan\w*|accountants?|accounting|konsultan pajak|tax advis\w*)\b/, categories: ['office.accountant', 'office.tax_advisor'] },
  { pattern: /\b(arsitek|architect\w*)\b/, categories: ['office.architect'] },
  { pattern: /\b(asuransi|insurance)\b/, categories: ['office.insurance'] },
  { pattern: /\b(ekspedisi|logistik|logistics?|freight|cargo|kargo|kurir|courier)\b/, categories: ['office.logistics'] },
  { pattern: /\b(coworking|co working)\b/, categories: ['office.coworking'] },
  {
    pattern: /\b(klinik|clinic|praktik dokter|praktek dokter|dokter|doctor|medical|medis|kesehatan|healthcare|fisioterapi|physiotherap\w*)\b/,
    categories: ['healthcare.clinic_or_praxis'],
    fallback: true,
  },
  { pattern: /\b(konsultan|consult\w*)\b/, categories: ['office.consulting'], fallback: true },
  { pattern: /\b(perusahaan|company|companies|corporate|kantor|office|startup|start up)\b/, categories: ['office.company'], fallback: true },
];

export const ALL_PLACE_CATEGORIES = [...new Set(PLACE_CATEGORY_RULES.flatMap((rule) => rule.categories))];

export function placeCategoriesFor(industry) {
  const text = normalizeText(industry);
  if (!text) return [];
  const specific = PLACE_CATEGORY_RULES.filter((rule) => !rule.fallback && rule.pattern.test(text));
  const matched = specific.length ? specific : PLACE_CATEGORY_RULES.filter((rule) => rule.fallback && rule.pattern.test(text));
  return [...new Set(matched.flatMap((rule) => rule.categories))];
}

// Geoapify also tags amenities ("internet_access.free", "wheelchair.yes",
// "building.*"); only these roots describe what a business does.
const BUSINESS_CATEGORY_ROOTS = new Set([
  'catering', 'healthcare', 'commercial', 'accommodation', 'education', 'childcare', 'office', 'service', 'sport', 'pet',
  'rental', 'entertainment', 'leisure', 'tourism', 'production',
]);

export const isBusinessCategory = (category) => typeof category === 'string' && category.includes('.') && BUSINESS_CATEGORY_ROOTS.has(category.split('.')[0]);
