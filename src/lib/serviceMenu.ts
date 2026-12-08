/* =====================================================================
   PUBLIC SERVICES MENU — pure logic (tested in tests/serviceMenu.test.ts)
   ---------------------------------------------------------------------
   Turns the services the owner has published in the admin into the
   home page menu. Names, categories, prices and durations always come
   from Firestore; this file holds only presentation (category copy and
   photos) and never a price.

   Price variations without a schema change: services whose names share
   a base name are shown as one treatment with a variant selector, e.g.
     "Haircut — Short hair", "Haircut — Long hair"   (— – or - with spaces)
     "Hair Spa (Medium)", "Hair Spa (Long)"
   Each variant stays its own service in the admin and on bills.
   ===================================================================== */
import type { Photo } from '../types/content.ts';
import { HAIR_IMAGES, LASH_IMAGES, NAILS_IMAGES, SKIN_IMAGES, CARD_IMAGES } from '../data/images.ts';
import { BOOK_PATH } from '../data/content.ts';

/** What the website may read of a published service (see firestore.rules). */
export interface MenuService {
  id: string;
  name: string;
  category: string;
  price: number | null;
  /** A starting price, shown as "₹499+" (as printed on the studio menu). */
  priceFrom?: boolean;
  durationMin: number | null;
  image: string;
}

/** Category names in the admin are free text: they are matched on this normalised form. */
export const norm = (s: string): string =>
  String(s || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/colou?r/g, 'colour')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export interface MenuCategoryInfo {
  key: string;
  title: string;
  blurb: string;
  image: Photo;
  /** Admin category names that belong here (normalised with `norm`), besides the title. */
  aliases: string[];
  /** The booking form's service list entry this category books under. */
  booking: string;
}

/** The ten categories of the studio menu, in display order. Add these names in Admin → Settings → Service categories. */
export const MENU_CATEGORIES: MenuCategoryInfo[] = [
  { key: 'haircuts-styling', title: 'Haircuts & Styling', blurb: 'Precision cuts, blow-dries and styling shaped to your face and texture.', image: HAIR_IMAGES.cut, aliases: ['haircut', 'haircuts', 'hair cut', 'hair styling', 'styling', 'haircut and styling'], booking: 'Hair' },
  { key: 'hair-colour', title: 'Hair Colour', blurb: 'Global colour, highlights and balayage in tones chosen with you.', image: HAIR_IMAGES.colour, aliases: ['colour', 'hair colouring', 'colouring'], booking: 'Hair' },
  { key: 'hair-treatments', title: 'Hair Treatments', blurb: 'Smoothing, repair and scalp treatments for healthier-feeling hair.', image: HAIR_IMAGES.treatment, aliases: ['hair treatment', 'treatments', 'treatment'], booking: 'Hair' },
  { key: 'hair-spa', title: 'Hair Spa', blurb: 'Deep-conditioning rituals that restore softness and shine.', image: HAIR_IMAGES.intro, aliases: ['spa', 'hair spas'], booking: 'Hair' },
  { key: 'facial-skin', title: 'Facial & Skin Care', blurb: 'Facials and skin rituals that leave skin calm, clear and radiant.', image: SKIN_IMAGES.facial, aliases: ['facial', 'facials', 'skin', 'skin care', 'skincare', 'facial and skincare'], booking: 'Skin' },
  { key: 'detan', title: 'Detan', blurb: 'Gentle de-tan treatments to brighten face, hands and feet.', image: SKIN_IMAGES.mask, aliases: ['de tan', 'detan pack', 'detan packs'], booking: 'Skin' },
  { key: 'waxing', title: 'Waxing', blurb: 'Smooth, careful waxing with quality wax for every area.', image: SKIN_IMAGES.cleanse, aliases: ['wax'], booking: 'Skin' },
  { key: 'lash-brow', title: 'Eyelash & Brow Services', blurb: 'Lash extensions, lifts and brow shaping that frame your eyes.', image: LASH_IMAGES.technician, aliases: ['lashes', 'lash', 'eyelash', 'eyelashes', 'brows', 'brow', 'eyebrow', 'eyebrows', 'lash and brow', 'eyelash and eyebrow'], booking: 'Lashes' },
  { key: 'nail-extensions', title: 'Nail Extensions', blurb: 'Gel and acrylic extensions with refined, lasting finishes.', image: NAILS_IMAGES.gel, aliases: ['nail extension', 'extensions', 'nail art'], booking: 'Nails' },
  { key: 'pedicure-manicure', title: 'Pedicure & Manicure', blurb: 'Relaxing hand and foot care, finished just so.', image: NAILS_IMAGES.pedicure, aliases: ['manicure', 'pedicure', 'manicure and pedicure', 'mani pedi'], booking: 'Nails' },
];

const FALLBACK_IMAGE: Photo = CARD_IMAGES.makeup;
/** Photos for other admin categories, by how their name starts (e.g. "Hair", "Nails", "Makeup"). */
const GROUP_IMAGES: [string, Photo][] = [['hair', CARD_IMAGES.hair], ['skin', CARD_IMAGES.skin], ['nail', CARD_IMAGES.nails], ['lash', CARD_IMAGES.lashes], ['makeup', CARD_IMAGES.makeup], ['bridal', CARD_IMAGES.makeup]];
const BY_NAME = new Map<string, MenuCategoryInfo>();
for (const c of MENU_CATEGORIES) for (const n of [c.title, ...c.aliases]) BY_NAME.set(norm(n), c);

/** Booking entries the form knows (kept in step with BOOKING_SERVICES in data/content.ts). */
const BOOKING_PREFIX: [string, string][] = [['hair', 'Hair'], ['skin', 'Skin'], ['nail', 'Nails'], ['lash', 'Lashes'], ['makeup', 'Makeup'], ['bridal', 'Bridal makeup']];

/* The admin's original broad categories (Hair, Skin, Nails, Lashes) cover several studio
   categories. A service filed under one is placed by words in its own name; when the name says
   nothing clear it keeps a group of its own rather than being guessed into the wrong one. */
const KEY = (k: string) => MENU_CATEGORIES.find((c) => c.key === k)!;
const BROAD: Record<string, { rules: [RegExp, string][]; otherwise?: string }> = {
  hair: {
    rules: [
      [/\bcolou?rs?\b|colouring|highlight|balayage|streak|root touch|global|ombre|toner/, 'hair-colour'],
      [/\bspa\b/, 'hair-spa'],
      [/\bcut\b|haircut|trim|fringe|bangs|blow ?dry|blow ?out|\bwash\b|ironing|styling|curling/, 'haircuts-styling'],
      [/smooth|keratin|botox|nanoplast|rebond|straighten|\bperm|curls\b|waves\b|protein|treatment/, 'hair-treatments'],
    ],
  },
  skin: {
    rules: [
      [/\bde ?tan\b|\bd tan\b/, 'detan'],
      [/\bwax/, 'waxing'],
      [/thread|\bbrows?\b|eyebrow|lash/, 'lash-brow'],
    ],
    otherwise: 'facial-skin',
  },
  nails: {
    rules: [
      [/pedicure|manicure|mani pedi/, 'pedicure-manicure'],
      [/extension|acrylic|\bgel\b|overlay|polish|refill|removal|\btips?\b|nail art/, 'nail-extensions'],
    ],
  },
  lashes: { rules: [], otherwise: 'lash-brow' },
};
BROAD.nail = BROAD.nails;
BROAD.lash = BROAD.lashes;

/** The display category for a service: its admin category name, and for the broad admin
    categories (Hair, Skin, Nails, Lashes) the words in the service's own name. */
export function categoryFor(adminCategory: string, serviceName = ''): MenuCategoryInfo {
  const n = norm(adminCategory);
  const broad = BROAD[n];
  if (broad) {
    const name = norm(serviceName);
    const hit = broad.rules.find(([re]) => re.test(name))?.[1] ?? broad.otherwise;
    if (hit) return KEY(hit);
  }
  const known = BY_NAME.get(n);
  if (known) return known;
  const title = String(adminCategory || '').trim() || 'Other services';
  const booking = BOOKING_PREFIX.find(([p]) => n.startsWith(p))?.[1] ?? 'Not sure yet';
  const image = GROUP_IMAGES.find(([p]) => n.startsWith(p))?.[1] ?? FALLBACK_IMAGE;
  return { key: `c-${n.replace(/ /g, '-') || 'other'}`, title, blurb: '', image, aliases: [], booking };
}

/** Default photo for a service without its own: its studio category's photo. */
export const defaultServiceImage = (adminCategory: string, serviceName = ''): Photo => categoryFor(adminCategory, serviceName).image;

/* ---------- price variants ---------- */

export function splitVariant(name: string): { base: string; variant: string } {
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  const dash = /^(.+?)\s+[—–-]\s+(.+)$/.exec(clean);
  if (dash) return { base: dash[1].trim(), variant: dash[2].trim() };
  const paren = /^(.+?)\s*\(([^()]+)\)$/.exec(clean);
  if (paren) return { base: paren[1].trim(), variant: paren[2].trim() };
  return { base: clean, variant: '' };
}

export interface MenuVariant {
  id: string;
  /** Label of this option ("Long hair"); the full service name when the item has a single option. */
  label: string;
  /** The service's own name, as on bills. */
  name: string;
  price: number | null;
  /** A starting price ("₹499+"). */
  priceFrom: boolean;
  durationMin: number | null;
}

export interface MenuItem {
  key: string;
  name: string;
  categoryKey: string;
  categoryTitle: string;
  /** The photo uploaded in the admin ('' when none). */
  image: string;
  /** Shown when there is no uploaded photo (or it fails to load). */
  categoryImage: Photo;
  /** Cheapest first; always at least one. */
  variants: MenuVariant[];
  /** Lowest known price across the variants. */
  fromPrice: number | null;
  /** That lowest price is itself a starting price ("₹499+"). */
  fromPriceFrom: boolean;
  /** True when the variants have different prices. */
  priceVaries: boolean;
}

export interface MenuCategory extends MenuCategoryInfo {
  items: MenuItem[];
  /** Lowest price in the category; null when no service has a price yet. */
  fromPrice: number | null;
}

export interface Menu {
  /** The ten studio categories (even when empty), then any other admin categories that have services. */
  categories: MenuCategory[];
  count: number;
}

const validPrice = (p: unknown): number | null => (typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null);
const validDuration = (d: unknown): number | null => (typeof d === 'number' && Number.isFinite(d) && d > 0 ? Math.round(d) : null);
const minOf = (xs: (number | null)[]): number | null => {
  const ok = xs.filter((x): x is number => x !== null);
  return ok.length ? Math.min(...ok) : null;
};
const byPrice = (a: MenuVariant, b: MenuVariant) => (a.price ?? Infinity) - (b.price ?? Infinity) || a.label.localeCompare(b.label);

export function buildMenu(services: MenuService[]): Menu {
  const groups = new Map<string, { info: MenuCategoryInfo; items: Map<string, { base: string; image: string; rows: { s: MenuService; variant: string }[] }> }>();
  for (const c of MENU_CATEGORIES) groups.set(c.key, { info: c, items: new Map() });

  for (const s of services) {
    if (!s || !String(s.name || '').trim()) continue;
    const info = categoryFor(s.category, s.name);
    if (!groups.has(info.key)) groups.set(info.key, { info, items: new Map() });
    const { base, variant } = splitVariant(s.name);
    const items = groups.get(info.key)!.items;
    const k = norm(base);
    if (!items.has(k)) items.set(k, { base, image: '', rows: [] });
    const g = items.get(k)!;
    g.rows.push({ s, variant });
    if (!g.image && s.image) g.image = s.image;
  }

  const categories: MenuCategory[] = [];
  let count = 0;
  for (const { info, items } of groups.values()) {
    const list: MenuItem[] = [...items.entries()].map(([k, g]) => {
      const single = g.rows.length === 1;
      const variants = g.rows
        .map(({ s, variant }) => ({ id: s.id, label: single ? s.name.trim() : variant || 'Standard', name: s.name.trim(), price: validPrice(s.price), priceFrom: s.priceFrom === true && validPrice(s.price) !== null, durationMin: validDuration(s.durationMin) }))
        .sort(byPrice);
      const prices = new Set(variants.map((v) => v.price));
      const fromPrice = minOf(variants.map((v) => v.price));
      return {
        key: `${info.key}/${k}`,
        name: single ? g.rows[0].s.name.trim() : g.base,
        categoryKey: info.key,
        categoryTitle: info.title,
        image: g.image,
        categoryImage: info.image,
        variants,
        fromPrice,
        fromPriceFrom: variants.some((v) => v.price === fromPrice && v.priceFrom),
        priceVaries: prices.size > 1,
      };
    });
    list.sort((a, b) => (a.fromPrice ?? Infinity) - (b.fromPrice ?? Infinity) || a.name.localeCompare(b.name));
    const known = MENU_CATEGORIES.includes(info);
    if (!known && !list.length) continue;
    count += list.reduce((n, it) => n + it.variants.length, 0);
    categories.push({ ...info, items: list, fromPrice: minOf(list.map((i) => i.fromPrice)) });
  }
  return { categories, count };
}

/** Items matching a search (name, option or category), across all categories. */
export function searchMenu(menu: Menu, query: string): MenuItem[] {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return menu.categories.flatMap((c) => c.items);
  return menu.categories.flatMap((c) =>
    c.items.filter((it) => {
      const hay = norm([it.name, it.categoryTitle, ...it.variants.map((v) => v.label)].join(' '));
      return words.every((w) => hay.includes(w));
    }),
  );
}

/* ---------- audience filters (Men / Women / Kids) ----------
   Services have no audience field, so a treatment counts as "for men" etc. only when its own
   name or option says so ("Men Haircut", "Haircut — Kids"). Nothing is guessed: a category
   shows a filter only for audiences its services actually name. */

export type Audience = 'men' | 'women' | 'kids';
export const AUDIENCES: { key: Audience; label: string }[] = [
  { key: 'men', label: 'Men' },
  { key: 'women', label: 'Women' },
  { key: 'kids', label: 'Kids' },
];
const AUDIENCE_WORDS: Record<Audience, RegExp> = {
  kids: /\b(kids?|child|children|boys?|girls?|junior|baby|toddlers?)\b/,
  women: /\b(women|womens|woman|ladies|lady|female|bridal|bride)\b/,
  men: /\b(men|mens|man|male|gents?|gentlemen|groom|beard)\b/,
};

/** The audiences a treatment's own name or options mention. */
export function audiencesOf(item: Pick<MenuItem, 'name' | 'variants'>): Audience[] {
  const hay = norm([item.name, ...item.variants.map((v) => v.label)].join(' '));
  return AUDIENCES.map((a) => a.key).filter((a) => AUDIENCE_WORDS[a].test(hay));
}

/** Audience filters worth offering for a list: only those that match at least one treatment. */
export function audienceFilters(items: Pick<MenuItem, 'name' | 'variants'>[]): Audience[] {
  const found = new Set(items.flatMap(audiencesOf));
  return AUDIENCES.map((a) => a.key).filter((a) => found.has(a));
}

/* ---------- formatting ---------- */

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
export const formatPrice = (p: number | null): string => (p === null ? '' : `₹${inr.format(p)}`);
/** A price as the studio prints it: "₹1,499", or "₹1,499+" for a starting price. */
export const priceLabel = (p: number | null, from = false): string => (p === null ? '' : `${formatPrice(p)}${from ? '+' : ''}`);

export function formatDuration(min: number | null): string {
  if (!min) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

/* ---------- booking ---------- */

/** The existing booking form, with this service pre-selected (it re-reads the service from Firestore). */
export function bookItemLink(categoryTitleOrAdminName: string, serviceId: string): string {
  const q = new URLSearchParams();
  q.set('service', categoryFor(categoryTitleOrAdminName).booking);
  q.set('item', serviceId);
  return `${BOOK_PATH}?${q.toString()}`;
}

/** Firestore document ids: letters, digits, - and _ only (anything else in the URL is ignored). */
export const isServiceId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id);
