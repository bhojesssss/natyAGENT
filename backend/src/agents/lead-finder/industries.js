import { PLACE_CATEGORY_RULES, placeCategoriesFor } from './categories.js';

// Industries the dashboard suggests while a campaign is being set up. Each
// label is a term the Lead Finder understands: the Indonesian and English
// labels map to the same Geoapify categories (tested), and the entries with
// no place category are found through web search only. `aliases` only help
// the dashboard match what someone types; they are never sent to a provider.
export const INDUSTRY_CATALOG = [
  { id: 'Cafe', en: 'Cafe', group: 'food', aliases: ['kafe', 'coffee shop', 'kedai kopi', 'kopi', 'coffee'] },
  { id: 'Restoran', en: 'Restaurant', group: 'food', aliases: ['resto', 'rumah makan', 'warung makan', 'kuliner', 'bistro', 'food'] },
  { id: 'Bakery', en: 'Bakery', group: 'food', aliases: ['toko roti', 'toko kue', 'pastry', 'cake shop', 'roti', 'kue'] },
  { id: 'Katering', en: 'Catering', group: 'food', aliases: ['catering', 'nasi box', 'prasmanan'] },

  { id: 'Klinik gigi', en: 'Dental clinic', group: 'health', aliases: ['dokter gigi', 'dentist', 'drg', 'dental', 'ortodonti', 'orthodontist'] },
  { id: 'Klinik umum', en: 'Medical clinic', group: 'health', aliases: ['klinik', 'clinic', 'praktik dokter', 'dokter', 'doctor'] },
  { id: 'Fisioterapi', en: 'Physiotherapy', group: 'health', aliases: ['physio', 'terapi', 'rehabilitasi'] },
  { id: 'Apotek', en: 'Pharmacy', group: 'health', aliases: ['apotik', 'farmasi', 'drugstore', 'obat'] },
  { id: 'Rumah sakit', en: 'Hospital', group: 'health', aliases: ['rs', 'rsia', 'hospital'] },
  { id: 'Optik', en: 'Optician', group: 'health', aliases: ['kacamata', 'optical', 'eyewear'] },
  { id: 'Dokter hewan', en: 'Veterinary clinic', group: 'pets', aliases: ['klinik hewan', 'vet', 'veterinarian'] },
  { id: 'Pet shop', en: 'Pet shop', group: 'pets', aliases: ['toko hewan', 'pet store', 'pet grooming', 'grooming'] },

  { id: 'Klinik kecantikan', en: 'Aesthetic clinic', group: 'beauty', aliases: ['estetika', 'skincare', 'skin care', 'aesthetic', 'kecantikan'] },
  { id: 'Salon kecantikan', en: 'Beauty salon', group: 'beauty', aliases: ['salon', 'nail art', 'hair salon', 'beauty'] },
  { id: 'Barbershop', en: 'Barbershop', group: 'beauty', aliases: ['barber', 'pangkas rambut', 'cukur'] },
  { id: 'Spa', en: 'Spa', group: 'beauty', aliases: ['pijat', 'massage', 'reflexology', 'refleksi'] },

  { id: 'Hotel', en: 'Hotel', group: 'stay', aliases: ['penginapan', 'akomodasi', 'resort', 'motel', 'hostel'] },
  { id: 'Villa', en: 'Villa', group: 'stay', aliases: ['vila', 'sewa villa'] },
  { id: 'Homestay', en: 'Guest house', group: 'stay', aliases: ['guesthouse', 'guest house', 'losmen', 'kost harian'] },

  { id: 'Travel agent', en: 'Travel agency', group: 'travel', aliases: ['biro perjalanan', 'agen perjalanan', 'tour', 'tiket pesawat'] },
  { id: 'Umroh & haji', en: 'Umrah & Hajj travel', group: 'travel', aliases: ['umroh', 'umrah', 'haji', 'hajj'] },
  { id: 'Rental mobil', en: 'Car rental', group: 'travel', aliases: ['sewa mobil', 'rent a car', 'rental'] },

  { id: 'Sekolah', en: 'School', group: 'education', aliases: ['sd', 'smp', 'sma', 'sekolah swasta', 'international school'] },
  { id: 'Bimbel', en: 'Tutoring centre', group: 'education', aliases: ['bimbingan belajar', 'les privat', 'les', 'tutor', 'tutoring'] },
  { id: 'Kursus & pelatihan', en: 'Training academy', group: 'education', aliases: ['kursus', 'pelatihan', 'training', 'academy', 'akademi'] },
  { id: 'Lembaga bahasa', en: 'Language school', group: 'education', aliases: ['kursus bahasa', 'english course', 'kursus inggris'] },
  { id: 'PAUD & daycare', en: 'Daycare', group: 'education', aliases: ['paud', 'tk', 'taman kanak kanak', 'penitipan anak', 'preschool', 'kindergarten'] },
  { id: 'Universitas', en: 'University', group: 'education', aliases: ['kampus', 'kuliah', 'college', 'perguruan tinggi'] },

  { id: 'Gym', en: 'Gym', group: 'fitness', aliases: ['fitness', 'fitness center', 'kebugaran', 'crossfit'] },
  { id: 'Studio yoga', en: 'Yoga studio', group: 'fitness', aliases: ['yoga', 'pilates'] },

  { id: 'Desain interior', en: 'Interior design', group: 'building', aliases: ['interior', 'interior designer', 'home decor'] },
  { id: 'Furniture', en: 'Furniture store', group: 'building', aliases: ['mebel', 'meubel', 'furnitur', 'perabot'] },
  { id: 'Toko bangunan', en: 'Building materials store', group: 'building', aliases: ['material bangunan', 'bahan bangunan', 'hardware store'] },
  { id: 'Arsitek', en: 'Architect', group: 'building', aliases: ['architecture', 'jasa arsitek'] },
  { id: 'Kontraktor', en: 'Building contractor', group: 'building', aliases: ['konstruksi', 'construction', 'renovasi', 'pemborong', 'contractor'] },

  { id: 'Agen properti', en: 'Real estate agency', group: 'property', aliases: ['properti', 'property', 'real estate', 'realtor', 'broker properti'] },
  { id: 'Developer perumahan', en: 'Property developer', group: 'property', aliases: ['developer', 'perumahan', 'housing developer'] },

  { id: 'Butik', en: 'Boutique', group: 'retail', aliases: ['fashion', 'pakaian', 'baju', 'clothing', 'apparel'] },
  { id: 'Toko elektronik', en: 'Electronics store', group: 'retail', aliases: ['elektronik', 'gadget', 'handphone', 'komputer', 'laptop'] },
  { id: 'Toko perhiasan', en: 'Jewellery store', group: 'retail', aliases: ['perhiasan', 'toko emas', 'jewelry', 'jewellery'] },
  { id: 'Toko bunga', en: 'Florist', group: 'retail', aliases: ['florist', 'bunga', 'flower shop'] },
  { id: 'Supermarket', en: 'Supermarket', group: 'retail', aliases: ['minimarket', 'swalayan', 'grocery', 'toko kelontong'] },

  { id: 'Distributor', en: 'Distributor', group: 'trade', aliases: ['distribusi', 'agen'] },
  { id: 'Supplier', en: 'Supplier', group: 'trade', aliases: ['pemasok', 'vendor'] },
  { id: 'Grosir', en: 'Wholesaler', group: 'trade', aliases: ['wholesale', 'grosiran'] },
  { id: 'Pabrik', en: 'Manufacturer', group: 'trade', aliases: ['manufaktur', 'factory', 'produsen', 'konveksi', 'industri'] },
  { id: 'Ekspedisi', en: 'Logistics company', group: 'trade', aliases: ['logistik', 'cargo', 'kargo', 'freight', 'pengiriman'] },
  { id: 'Kurir', en: 'Courier service', group: 'trade', aliases: ['courier', 'jasa antar'] },

  { id: 'Bengkel', en: 'Auto repair shop', group: 'auto', aliases: ['servis mobil', 'servis motor', 'car repair', 'workshop'] },
  { id: 'Cuci mobil', en: 'Car wash', group: 'auto', aliases: ['car wash', 'detailing', 'salon mobil'] },
  { id: 'Dealer mobil', en: 'Car dealer', group: 'auto', aliases: ['dealer', 'showroom', 'otomotif', 'dealer motor'] },

  { id: 'Laundry', en: 'Laundry', group: 'services', aliases: ['binatu', 'dry clean', 'dry cleaning'] },
  { id: 'Fotografer', en: 'Photographer', group: 'services', aliases: ['studio foto', 'fotografi', 'photography'] },
  { id: 'Wedding organizer', en: 'Wedding organizer', group: 'services', aliases: ['wo', 'pernikahan', 'bridal', 'wedding'] },
  { id: 'Event organizer', en: 'Event organizer', group: 'services', aliases: ['eo', 'event', 'acara'] },
  { id: 'Percetakan', en: 'Printing service', group: 'services', aliases: ['printing', 'sablon', 'digital printing'] },
  { id: 'Penjahit', en: 'Tailor', group: 'services', aliases: ['jahit', 'tailor', 'konveksi kecil'] },

  { id: 'Kantor hukum', en: 'Law firm', group: 'professional', aliases: ['pengacara', 'advokat', 'lawyer', 'konsultan hukum'] },
  { id: 'Notaris', en: 'Notary', group: 'professional', aliases: ['ppat', 'notary'] },
  { id: 'Kantor akuntan', en: 'Accounting firm', group: 'professional', aliases: ['akuntan', 'accountant', 'accounting', 'pembukuan'] },
  { id: 'Konsultan pajak', en: 'Tax advisor', group: 'professional', aliases: ['pajak', 'tax', 'tax consultant'] },
  { id: 'Asuransi', en: 'Insurance agency', group: 'professional', aliases: ['insurance', 'agen asuransi'] },
  { id: 'Konsultan bisnis', en: 'Business consultant', group: 'professional', aliases: ['konsultan', 'consulting', 'consultant'] },
  { id: 'Coworking', en: 'Coworking space', group: 'professional', aliases: ['co working', 'ruang kerja', 'shared office'] },
  { id: 'Startup', en: 'Startup', group: 'professional', aliases: ['start up', 'perusahaan rintisan', 'tech startup'] },
];

// Groups whose industries are worth suggesting next to each other, beyond
// the industry's own group.
export const INDUSTRY_GROUP_LINKS = {
  food: ['stay'],
  health: ['beauty'],
  beauty: ['health', 'fitness'],
  pets: ['health'],
  stay: ['travel', 'food'],
  travel: ['stay'],
  education: [],
  fitness: ['beauty'],
  building: ['property'],
  property: ['building'],
  retail: ['trade'],
  trade: ['retail'],
  auto: ['travel'],
  services: [],
  professional: ['property'],
};

export const STARTER_INDUSTRIES = ['Klinik gigi', 'Cafe', 'Restoran', 'Hotel', 'Sekolah', 'Bengkel', 'Desain interior', 'Distributor'];

// What the dashboard needs to suggest industries and to tell, for any typed
// term, whether map search can find it. The rules are sent as regex sources
// so the dashboard applies exactly the matching used by placeCategoriesFor.
export function industryOptions() {
  return {
    industries: INDUSTRY_CATALOG.map((entry) => ({ ...entry, places: placeCategoriesFor(entry.id).length > 0 })),
    group_links: INDUSTRY_GROUP_LINKS,
    starters: STARTER_INDUSTRIES,
    place_rules: PLACE_CATEGORY_RULES.map((rule) => ({ pattern: rule.pattern.source, fallback: Boolean(rule.fallback) })),
  };
}
