import { normalizeBusinessName } from '../../utils/normalize.js';

// Branches of large national and international chains cannot commission
// their own software, and OpenStreetMap often lists them without a brand tag.
// Mid-sized local chains are deliberately not listed: their head office can
// be a client. Names are compared after normalisation; KNOWN_CHAINS match
// when the place name starts with the chain name ("Tomoro Coffee Dago"),
// KNOWN_CHAINS_EXACT only on the whole name because the words are common.
export const KNOWN_CHAINS = [
  // coffee, tea and desserts
  'kopi kenangan', 'janji jiwa', 'kopi janji jiwa', 'fore coffee', 'tomoro', 'point coffee', 'maxx coffee', 'starbucks',
  'excelso', 'kopi soe', 'flash coffee', 'jco', 'j co', 'dunkin', 'chatime', 'mixue', 'es teh indonesia',
  'xing fu tang', 'tealive', 'nescafe', 'kopi dari hati',
  // restaurants and fast food
  'kfc', 'mcdonald', 'mcdonalds', 'burger king', 'a and w', 'pizza hut', 'dominos', 'richeese factory', 'hokben',
  'hoka hoka bento', 'yoshinoya', 'solaria', 'marugame', 'mie gacoan', 'sushi tei', 'genki sushi', 'ichiban sushi',
  'bakmi gm', 'wingstop', 'texas chicken', 'geprek bensu', 'ayam geprek bensu',
  // bakeries
  'roti o', 'rotio', 'roti boy', 'holland bakery', 'breadtalk', 'bread talk', 'tous les jours', 'paris baguette',
  // retail and pharmacy
  'indomaret', 'alfamart', 'alfamidi', 'lawson', 'circle k', 'familymart', 'family mart', 'superindo', 'super indo',
  'hypermart', 'transmart', 'carrefour', 'ramayana', 'matahari', 'kimia farma', 'apotek k 24', 'watsons',
];

export const KNOWN_CHAINS_EXACT = ['giant', 'century', 'guardian', 'yogya', 'haus', 'cfc', 'k 24', 'roti'];

const PREFIX_NAMES = KNOWN_CHAINS.map(normalizeBusinessName).filter(Boolean);
const EXACT_NAMES = new Set(KNOWN_CHAINS_EXACT.map(normalizeBusinessName).filter(Boolean));

const GENERIC_WORDS = new Set(['kopi', 'cafe', 'coffee', 'kafe', 'roti', 'warung', 'kedai', 'toko', 'apotek', 'klinik', 'bakery', 'resto', 'restoran']);

export const startsWithName = (name, prefix) => name === prefix || name.startsWith(`${prefix} `);

// A brand name usable for matching other branches: distinctive enough that
// it cannot swallow unrelated businesses ("Kopi" alone is not).
export function brandKey(value) {
  const key = normalizeBusinessName(value);
  return key && key.length >= 4 && !GENERIC_WORDS.has(key) ? key : null;
}

// `seenBrands` holds names of places tagged with a brand in the same run, so
// untagged branches of the same chain are caught too.
export function isChainName(normalizedName, seenBrands = []) {
  if (!normalizedName) return false;
  if (EXACT_NAMES.has(normalizedName)) return true;
  return [...PREFIX_NAMES, ...seenBrands].some((chain) => startsWithName(normalizedName, chain));
}
