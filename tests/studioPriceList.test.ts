import { describe, expect, it } from 'vitest';
import { importablePriceList, PRICE_LIST_SOURCES, STUDIO_CATEGORIES, STUDIO_PRICE_LIST } from '../src/admin/lib/studioPriceList.ts';
import { buildMenu, categoryFor, MENU_CATEGORIES, priceLabel, type MenuService } from '../src/lib/serviceMenu.ts';

/* The studio's printed price list (9 menu boards), checked as the admin will save it. */
const rows = STUDIO_PRICE_LIST;
const asServices = (list = importablePriceList()): MenuService[] =>
  list.map((r, i) => ({ id: `s${i}`, name: r.name, category: r.category, price: r.price, priceFrom: r.priceFrom, durationMin: r.durationMin, image: '' }));
const menu = buildMenu(asServices());
const item = (cat: string, name: string) => menu.categories.find((c) => c.title === cat)!.items.find((i) => i.name === name)!;

describe('studio price list', () => {
  it('has every line of all nine boards, by board', () => {
    expect(PRICE_LIST_SOURCES).toHaveLength(9);
    const count = (source: string) => rows.filter((r) => r.source === source).length;
    expect(count('Haircut')).toBe(11);
    expect(count('Hair Color')).toBe(48); // 16 lines × Short / Medium / Long
    expect(count('Hair Treatments')).toBe(30); // 10 × 3
    expect(count('Hair Spa')).toBe(21); // 7 × 3
    expect(count('Beauty')).toBe(18); // 8 facials + 10 detan
    expect(count('Waxing')).toBe(18);
    expect(count('Eyelash Extensions & Brow Services')).toBe(12);
    expect(count('Custom Nail Extensions')).toBe(15);
    expect(count('Pedicure & Manicure')).toBe(10);
    expect(rows).toHaveLength(183);
  });

  it('holds back only the unclear lines', () => {
    expect(rows.filter((r) => r.review).map((r) => r.name)).toEqual([
      'Swatchcoff — Short', 'Swatchcoff — Medium', 'Swatchcoff — Long', 'Fulf Arms Detan',
      'Volume Volume (Shea Butter Mulberry)', 'Custom Mapping Add-on (Cat Eye, Wispy, Dolly, Squirrel, Dramatic)',
    ]);
    expect(importablePriceList()).toHaveLength(177);
  });

  it('every row is a valid service: whole rupees, a real price, a unique name, a known category', () => {
    const names = new Set<string>();
    for (const r of rows) {
      expect(Number.isInteger(r.price) && r.price > 0 && r.price <= 500000, r.name).toBe(true);
      expect(r.name.length, r.name).toBeLessThanOrEqual(80);
      expect(names.has(r.name.toLowerCase()), `duplicate ${r.name}`).toBe(false);
      names.add(r.name.toLowerCase());
      expect(STUDIO_CATEGORIES).toContain(r.category);
      // lands in the matching studio category of the website menu (not an "other" category)
      expect(categoryFor(r.category).title).toBe(r.category);
    }
    expect(MENU_CATEGORIES.map((c) => c.title)).toEqual(STUDIO_CATEGORIES);
  });

  it('starting prices ("+") are exactly the Facial, Detan and Hair Spa boards', () => {
    const from = new Set(rows.filter((r) => r.priceFrom).map((r) => r.section));
    expect([...from].sort()).toEqual(['Detan', 'Facial', 'Hair Spa']);
    expect(rows.filter((r) => r.section === 'Facial' || r.section === 'Detan' || r.section === 'Hair Spa').every((r) => r.priceFrom)).toBe(true);
    expect(priceLabel(1499, true)).toBe('₹1,499+');
  });

  it('only durations printed per treatment are stored (Basic 30, Premium 60, Luxury Facial 75)', () => {
    expect(rows.filter((r) => r.durationMin !== null).map((r) => [r.name, r.durationMin])).toEqual([['Basic Facial', 30], ['Premium Facial', 60], ['Luxury Facial', 75]]);
  });

  it('groups lengths and board sections into one treatment with every printed price', () => {
    const opts = (cat: string, name: string) => item(cat, name).variants.map((v) => [v.label, v.price]);
    expect(opts('Hair Treatments', 'Smoothing')).toEqual([['Short', 3999], ['Medium', 5999], ['Long', 8999]]);
    expect(opts('Hair Colour', 'Men · Beard')).toEqual([['Short', 350], ['Medium', 450], ['Long', 550]]);
    expect(opts('Hair Colour', 'Full Balayage / Highlights · Customized / Color Correction')).toEqual([['Short', 12000], ['Medium', 14999], ['Long', 17999]]);
    expect(opts('Hair Spa', 'Premium Luxury')).toEqual([['Short', 2499], ['Medium', 3499], ['Long', 4499]]);
    expect(item('Hair Spa', 'Hydrating').variants.every((v) => v.priceFrom)).toBe(true);
    expect(opts('Pedicure & Manicure', 'Premium Pedicure')).toEqual([['Express (Quick Polish & Trim)', 599], ['Standard (Full Spa Foot Soak)', 999]]);
    expect(opts('Pedicure & Manicure', 'Luxury Manicure')).toEqual([['Vitamin C de-tan', 1199], ['Spa Manicure', 1899], ['Signature Manicure', 2499]]);
    expect(opts('Waxing', 'Full Body Waxing')).toEqual([['Women', 2499], ['Men', 3499]]);
    // single lines keep their printed name
    expect(opts('Haircuts & Styling', 'Curling (Loose / Tight / Extra Tight)')).toEqual([['Curling (Loose / Tight / Extra Tight)', 999]]);
    expect(opts('Eyelash & Brow Services', 'Russian Volume (Italian Artisan Shea Oils & Vetiver)')).toEqual([['Russian Volume (Italian Artisan Shea Oils & Vetiver)', 5999]]);
  });

  it('no studio category is left empty once imported', () => {
    for (const c of STUDIO_CATEGORIES) expect(menu.categories.find((x) => x.title === c)!.items.length, c).toBeGreaterThan(0);
    expect(menu.count).toBe(177);
  });
});
