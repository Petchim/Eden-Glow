/* =====================================================================
   EDEN GLOW STUDIO — THE STUDIO'S OWN PRICE LIST
   ---------------------------------------------------------------------
   Transcribed from the studio's printed menu boards (9 images supplied
   by the owner). Every name and price below is exactly as printed;
   nothing is estimated, rounded or added.

   How names are built (so the website menu groups options correctly and
   bills stay unambiguous):
     • length prices   → "Smoothing — Short", "Smoothing — Medium", …
     • board sections  → kept in the name where a printed name alone would be
                         ambiguous: "Men · Beard — Short",
                         "Premium Pedicure — Express (Quick Polish & Trim)"
     • "(30 mins)" printed after a facial → stored as its duration
     • "₹499+"         → price 499 with `priceFrom` (shown as "₹499+")

   Rows marked `review` are NOT imported until the owner confirms them
   (unclear wording on the board). See OWNER REVIEW in the import report.
   ===================================================================== */

export type StudioCategory =
  | 'Haircuts & Styling'
  | 'Hair Colour'
  | 'Hair Treatments'
  | 'Hair Spa'
  | 'Facial & Skin Care'
  | 'Detan'
  | 'Waxing'
  | 'Eyelash & Brow Services'
  | 'Nail Extensions'
  | 'Pedicure & Manicure';

/** The ten studio categories, in menu order (added to Admin → Settings by the import). */
export const STUDIO_CATEGORIES: StudioCategory[] = [
  'Haircuts & Styling', 'Hair Colour', 'Hair Treatments', 'Hair Spa', 'Facial & Skin Care',
  'Detan', 'Waxing', 'Eyelash & Brow Services', 'Nail Extensions', 'Pedicure & Manicure',
];

export interface PriceRow {
  /** Service name as saved in the admin (see "How names are built"). */
  name: string;
  category: StudioCategory;
  price: number;
  /** Printed with a "+" (a starting price). */
  priceFrom: boolean;
  durationMin: number | null;
  /** Which menu board it comes from, and the section heading on that board. */
  source: string;
  section: string;
  /** Exactly what is printed for this line (name and any length/option column). */
  printed: string;
  /** Set when the board is unclear: the row is held back until the owner confirms. */
  review?: string;
}

type Spec = { category: StudioCategory; source: string; section: string; from?: boolean; prefix?: string };

const LENGTHS = ['Short', 'Medium', 'Long'] as const;

/** One printed line with a single price. */
function one(s: Spec, printed: string, price: number, extra: Partial<Pick<PriceRow, 'durationMin' | 'review' | 'name'>> = {}): PriceRow {
  return {
    name: extra.name ?? `${s.prefix ?? ''}${printed}`,
    category: s.category,
    price,
    priceFrom: !!s.from,
    durationMin: extra.durationMin ?? null,
    source: s.source,
    section: s.section,
    printed: `${printed} … ₹${price}${s.from ? '+' : ''}`,
    ...(extra.review ? { review: extra.review } : {}),
  };
}

/** One printed line with Short / Medium / Long prices. */
function sml(s: Spec, printed: string, prices: [number, number, number], review?: string): PriceRow[] {
  return LENGTHS.map((len, i) => ({
    name: `${s.prefix ?? ''}${printed} — ${len}`,
    category: s.category,
    price: prices[i],
    priceFrom: !!s.from,
    durationMin: null,
    source: s.source,
    section: s.section,
    printed: `${printed} · ${len.toUpperCase()} … ₹${prices[i]}${s.from ? '+' : ''}`,
    ...(review ? { review } : {}),
  }));
}

/* ---------- Board: HAIRCUT (Eden Glow Studio unisex salon) ---------- */
const HAIRCUT: Spec = { category: 'Haircuts & Styling', source: 'Haircut', section: 'Haircut' };
const haircut: PriceRow[] = [
  one(HAIRCUT, 'Men Haircut', 449),
  one(HAIRCUT, 'Beard Trim & Styling', 249),
  one(HAIRCUT, 'Kids Haircut', 349),
  one(HAIRCUT, 'Basic Haircut', 499),
  one(HAIRCUT, 'Layer Cut', 799),
  one(HAIRCUT, 'Creative Haircut', 1200),
  one(HAIRCUT, 'Fringe / Bangs', 249),
  one(HAIRCUT, 'Hair Wash', 499),
  one(HAIRCUT, 'Blow Dry / Blow Outs', 799),
  one(HAIRCUT, 'Ironing & Straightening', 999),
  one(HAIRCUT, 'Curling (Loose / Tight / Extra Tight)', 999),
];

/* ---------- Board: HAIR COLOR (prices for Short / Medium / Long) ---------- */
const COLOUR_MEN: Spec = { category: 'Hair Colour', source: 'Hair Color', section: 'Hair Color for Men', prefix: 'Men · ' };
const COLOUR_WOMEN: Spec = { category: 'Hair Colour', source: 'Hair Color', section: 'Hair Color for Women', prefix: 'Women · ' };
const EXPRESS_BALAYAGE: Spec = { category: 'Hair Colour', source: 'Hair Color', section: 'Express Balayage / Highlights', prefix: 'Express Balayage / Highlights · ' };
const FULL_BALAYAGE: Spec = { category: 'Hair Colour', source: 'Hair Color', section: 'Full Balayage / Highlights', prefix: 'Full Balayage / Highlights · ' };
const hairColour: PriceRow[] = [
  ...sml(COLOUR_MEN, 'Beard', [350, 450, 550]),
  ...sml(COLOUR_MEN, 'Hair Colour Ammonia', [999, 1299, 1599]),
  ...sml(COLOUR_MEN, 'Hair Colour Ammonia free', [1199, 1599, 1999]),
  ...sml(COLOUR_MEN, 'Hair Colour creative', [2999, 3499, 4499]),
  ...sml(COLOUR_WOMEN, 'Root Touch Up ammonia', [1199, 1599, 1999]),
  ...sml(COLOUR_WOMEN, 'Root Touch Up ammonia free', [1499, 1999, 2499]),
  ...sml(COLOUR_WOMEN, 'Per Streak (Basic Colors)', [199, 299, 399]),
  ...sml(COLOUR_WOMEN, 'Per Streak (Creative Colors)', [399, 599, 799]),
  ...sml(COLOUR_WOMEN, 'Per Streak (Pre-lightening)', [599, 799, 1199]),
  ...sml(COLOUR_WOMEN, 'Standard GLOBAL color', [2999, 3999, 4999]),
  ...sml(COLOUR_WOMEN, 'Fashion GLOBAL color', [3999, 4999, 5999]),
  ...sml(EXPRESS_BALAYAGE, 'Lite', [4999, 5999, 7999]),
  ...sml(EXPRESS_BALAYAGE, 'Standard', [5999, 6999, 8999]),
  ...sml(FULL_BALAYAGE, 'Standard', [6999, 7999, 9999]),
  ...sml(FULL_BALAYAGE, 'Full', [8999, 10999, 13999]),
  ...sml(FULL_BALAYAGE, 'Customized / Color Correction', [12000, 14999, 17999]),
];

/* ---------- Board: HAIR TREATMENTS (Short / Medium / Long) ---------- */
const CHEMICAL: Spec = { category: 'Hair Treatments', source: 'Hair Treatments', section: 'Chemical Hair Treatment' };
const PERMING: Spec = { category: 'Hair Treatments', source: 'Hair Treatments', section: 'Perming / Curling Treatment' };
const PROTEIN: Spec = { category: 'Hair Treatments', source: 'Hair Treatments', section: 'Protein Hair Treatment' };
const hairTreatments: PriceRow[] = [
  ...sml(CHEMICAL, 'Smoothing', [3999, 5999, 8999]),
  ...sml(CHEMICAL, 'Straightening', [4999, 6999, 9999]),
  ...sml(CHEMICAL, 'Rebonding', [5999, 7999, 10999]),
  ...sml(PERMING, 'Beach Waves', [4999, 5999, 7999]),
  ...sml(PERMING, 'Medium Curls', [5999, 7999, 9999]),
  ...sml(PERMING, 'Tight Curls', [6999, 8999, 10999]),
  ...sml(PROTEIN, 'Keratin Treatment', [6999, 8999, 12999]),
  ...sml(PROTEIN, 'Express Botox Treatment', [5999, 7999, 10999]),
  ...sml(PROTEIN, 'Pro Botox / Nanoplastia', [7999, 10999, 14999]),
  ...sml(PROTEIN, 'Kera Smooth Treatment', [8999, 11999, 15999]),
];

/* ---------- Board: HAIR SPA (Short / Medium / Long, all "+") ---------- */
const SPA: Spec = { category: 'Hair Spa', source: 'Hair Spa', section: 'Hair Spa', from: true };
const hairSpa: PriceRow[] = [
  ...sml(SPA, 'Swatchcoff', [999, 1299, 1599], 'Printed "SWATCHCOFF" — is this the brand Schwarzkopf? Confirm the exact name to use.'),
  ...sml(SPA, 'Hydrating', [1199, 1599, 1999]),
  ...sml(SPA, 'Nourishing', [1299, 1799, 2199]),
  ...sml(SPA, 'Anti-Frizz', [1599, 2199, 2799]),
  ...sml(SPA, 'Scalp Detox', [1299, 1799, 2299]),
  ...sml(SPA, 'Deep Repair', [1899, 2599, 3299]),
  ...sml(SPA, 'Premium Luxury', [2499, 3499, 4499]),
];

/* ---------- Board: BEAUTY — Facial and Detan (all "+") ---------- */
const FACIAL: Spec = { category: 'Facial & Skin Care', source: 'Beauty', section: 'Facial', from: true };
const DETAN: Spec = { category: 'Detan', source: 'Beauty', section: 'Detan', from: true };
const beauty: PriceRow[] = [
  one(FACIAL, 'Clean Up', 499),
  one(FACIAL, 'Basic Facial', 1499, { durationMin: 30 }),
  one(FACIAL, 'Premium Facial', 1999, { durationMin: 60 }),
  one(FACIAL, 'Luxury Facial', 2499, { durationMin: 75 }),
  one(FACIAL, 'Acne Control Facial', 1899),
  one(FACIAL, 'Anti-Ageing Facial', 2899),
  one(FACIAL, 'Brightening Facial', 1899),
  one(FACIAL, 'Hydro Facial', 1799),
  one(DETAN, 'Face Detan', 799),
  one(DETAN, 'Neck Detan', 499),
  one(DETAN, 'Underarms Detan', 499),
  one(DETAN, 'Half Arms Detan', 899),
  one(DETAN, 'Fulf Arms Detan', 1299, { review: 'Printed "Fulf Arms Detan" — is this "Full Arms Detan"?' }),
  one(DETAN, 'Half Legs Detan', 999),
  one(DETAN, 'Full Legs Detan', 1499),
  one(DETAN, 'Feet Detan', 699),
  one(DETAN, 'Stomach Area Detan', 999),
  one(DETAN, 'Back Area Detan', 1299),
];

/* ---------- Board: WAXING ---------- */
const wax = (section: string): Spec => ({ category: 'Waxing', source: 'Waxing', section });
const waxing: PriceRow[] = [
  one(wax('Face'), 'Upper Lip', 100),
  one(wax('Face'), 'Chin', 120),
  one(wax('Face'), 'Forehead', 150),
  one(wax('Face'), 'Side Face', 200),
  one(wax('Face'), 'Full Face', 450),
  one(wax('Arms & Underarms'), 'Underarms', 250),
  one(wax('Arms & Underarms'), 'Half Arms', 350),
  one(wax('Arms & Underarms'), 'Full Arms', 550),
  one(wax('Legs'), 'Half Legs', 450),
  one(wax('Legs'), 'Full Legs', 800),
  one(wax('Body'), 'Half Back', 550),
  one(wax('Body'), 'Full Back', 900),
  one(wax('Body'), 'Stomach', 500),
  one(wax('Body'), 'Full Body Waxing (Women)', 2499),
  one(wax('Body'), 'Full Body Waxing (Men)', 3499),
  one(wax('Bikini & Intimate'), 'Bikini Line', 700),
  one(wax('Bikini & Intimate'), 'Bikini Line + Back Crack', 1000),
  one(wax('Bikini & Intimate'), 'Brazilian Wax (Women)', 1499),
];

/* ---------- Board: EYELASH EXTENSIONS & BROW SERVICES ---------- */
const LASH: Spec = { category: 'Eyelash & Brow Services', source: 'Eyelash Extensions & Brow Services', section: 'Eyelash Extensions' };
const BROW: Spec = { category: 'Eyelash & Brow Services', source: 'Eyelash Extensions & Brow Services', section: 'Brow Services' };
const lashBrow: PriceRow[] = [
  one(LASH, 'Classic Standard', 1999),
  one(LASH, 'Classic Bold', 2499),
  one(LASH, 'Mascara Standard', 2999),
  one(LASH, 'Hybrid Standard', 3999),
  one(LASH, 'Volume Standard', 4999),
  one(LASH, 'Volume Volume (Shea Butter Mulberry)', 4999, { review: 'Printed "Volume Volume (Shea Butter Mulberry)" — the word "Volume" appears twice. Confirm the name.' }),
  one(LASH, 'Russian Volume (Italian Artisan Shea Oils & Vetiver)', 5999),
  one(LASH, 'Custom Mapping Add-on (Cat Eye, Wispy, Dolly, Squirrel, Dramatic)', 499, { review: 'Printed as an add-on "+₹499" to a lash set. Should it be its own service at ₹499 (added to the bill next to the lash set)?' }),
  one(BROW, 'Waxing & Threading', 399),
  one(BROW, 'Brow Tint', 999),
  one(BROW, 'Brow Shape + Tint', 1999),
  one(BROW, 'Brow Lamination & Lift', 2499),
];

/* ---------- Board: CUSTOM NAIL EXTENSIONS ---------- */
const nail = (section: string): Spec => ({ category: 'Nail Extensions', source: 'Custom Nail Extensions', section });
const nails: PriceRow[] = [
  one(nail('Extension Options'), 'Acrylic Tips Standard', 999),
  one(nail('Extension Options'), 'Acrylic Tips Premium', 1999),
  one(nail('Extension Options'), 'Acrylic Powder / Dipping Powder', 2499),
  one(nail('Extension Options'), 'Soft Gel Standard', 2499),
  one(nail('Extension Options'), 'Hard Gel Standard', 2999),
  one(nail('Extension Options'), 'Form Gel Standard', 3999),
  one(nail('Extension Options'), 'Gel Overlay Standard', 1999),
  one(nail('Removals & Refills'), 'Gel Polish Removal', 399),
  one(nail('Removals & Refills'), 'Extension Removal', 599),
  one(nail('Removals & Refills'), 'Single Tip Refill / Extension', 199),
  one(nail('Custom Paint Options'), 'Regular Polish', 150),
  one(nail('Custom Paint Options'), 'Gel Polish Solid Colors', 799),
  one(nail('Custom Paint Options'), 'Gel Polish Glitter', 999),
  one(nail('Custom Paint Options'), 'Gel Polish French', 1299),
  one(nail('Custom Paint Options'), 'Gel Polish Cat Eye', 1499),
];

/* ---------- Board: PEDICURE & MANICURE (Premium / Luxury) ---------- */
const pm = (section: string, prefix: string): Spec => ({ category: 'Pedicure & Manicure', source: 'Pedicure & Manicure', section, prefix });
const PED_PREMIUM = pm('Pedicure · Premium', 'Premium Pedicure — ');
const PED_LUXURY = pm('Pedicure · Luxury', 'Luxury Pedicure — ');
const MAN_PREMIUM = pm('Manicure · Premium', 'Premium Manicure — ');
const MAN_LUXURY = pm('Manicure · Luxury', 'Luxury Manicure — ');
const pediMani: PriceRow[] = [
  one(PED_PREMIUM, 'Express (Quick Polish & Trim)', 599),
  one(PED_PREMIUM, 'Standard (Full Spa Foot Soak)', 999),
  one(PED_LUXURY, 'Vitamin C de-tan', 1299),
  one(PED_LUXURY, 'Spa Pedicure', 1999),
  one(PED_LUXURY, 'Signature Pedicure', 2999),
  one(MAN_PREMIUM, 'Express (Quick File & Polish)', 499),
  one(MAN_PREMIUM, 'Standard (Full Spa Hand Soak)', 999),
  one(MAN_LUXURY, 'Vitamin C de-tan', 1199),
  one(MAN_LUXURY, 'Spa Manicure', 1899),
  one(MAN_LUXURY, 'Signature Manicure', 2499),
];

/** Every line on the nine boards, in board order (including rows held for review). */
export const STUDIO_PRICE_LIST: PriceRow[] = [
  ...haircut, ...hairColour, ...hairTreatments, ...hairSpa, ...beauty, ...waxing, ...lashBrow, ...nails, ...pediMani,
];

/** The menu boards the list was transcribed from. */
export const PRICE_LIST_SOURCES = [
  'Haircut', 'Hair Color', 'Hair Treatments', 'Hair Spa', 'Beauty', 'Waxing',
  'Eyelash Extensions & Brow Services', 'Custom Nail Extensions', 'Pedicure & Manicure',
] as const;

/** Printed notes that are not services (kept for the owner; nothing is imported for them). */
export const PRICE_LIST_NOTES = [
  'Hair Color, Hair Treatments: "Extra charges for customization & very long hair" and "5% GST applicable".',
  'Eyelash, Nails, Pedicure & Manicure, Waxing: "Prices may vary depending on hair growth and service requirements."',
  'Beauty: Facial duration "30 / 60 / 75 mins" and Detan duration "30 / 45 / 60 mins" are printed for the section, not per treatment (only Basic, Premium and Luxury Facial have their own: 30, 60 and 75 mins).',
  'Hair Spa: each spa has a printed tagline (e.g. "Moisture & softness"); services have no description field, so these are not stored.',
];

/** The rows ready to import (everything not held for review). */
export const importablePriceList = (): PriceRow[] => STUDIO_PRICE_LIST.filter((r) => !r.review);
