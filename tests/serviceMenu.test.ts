import { describe, expect, it } from 'vitest';
import { bookItemLink, buildMenu, categoryFor, formatDuration, formatPrice, isServiceId, MENU_CATEGORIES, searchMenu, splitVariant, type MenuService } from '../src/lib/serviceMenu.ts';

const svc = (id: string, name: string, category: string, price: number | null, durationMin: number | null = null, image = ''): MenuService => ({ id, name, category, price, durationMin, image });

describe('home services menu', () => {
  it('admin category names map onto the ten studio categories (case, "&"/"and", colour/color)', () => {
    expect(categoryFor('Haircuts & Styling').key).toBe('haircuts-styling');
    expect(categoryFor('haircuts and styling').key).toBe('haircuts-styling');
    expect(categoryFor('Hair Color').key).toBe('hair-colour');
    expect(categoryFor('Skin').key).toBe('facial-skin');
    expect(categoryFor('Lashes').key).toBe('lash-brow');
    expect(categoryFor('Manicure').key).toBe('pedicure-manicure');
    // other categories keep their own name and still book under the right form entry
    expect(categoryFor('Hair')).toMatchObject({ title: 'Hair', booking: 'Hair' });
    expect(categoryFor('Makeup')).toMatchObject({ title: 'Makeup', booking: 'Makeup' });
    expect(categoryFor('Massage').booking).toBe('Not sure yet');
    expect(MENU_CATEGORIES).toHaveLength(10);
  });

  it('price variations: names sharing a base become one treatment with every option and price shown', () => {
    expect(splitVariant('Haircut — Long hair')).toEqual({ base: 'Haircut', variant: 'Long hair' });
    expect(splitVariant('Hair Spa (Medium)')).toEqual({ base: 'Hair Spa', variant: 'Medium' });
    expect(splitVariant('Anti-frizz Treatment')).toEqual({ base: 'Anti-frizz Treatment', variant: '' });

    const menu = buildMenu([
      svc('a', 'Global Colour - Long', 'Hair Colour', 4500, 150),
      svc('b', 'Global Colour - Short', 'Hair Colour', 2500, 90),
      svc('c', 'Global Colour - Medium', 'Hair Colour', 3500, 120),
      svc('d', 'Root Touch-up', 'Hair Colour', 1200, 60),
    ]);
    const colour = menu.categories.find((c) => c.key === 'hair-colour')!;
    expect(colour.fromPrice).toBe(1200);
    const global = colour.items.find((i) => i.name === 'Global Colour')!;
    expect(global.variants.map((v) => [v.label, v.price, v.id])).toEqual([['Short', 2500, 'b'], ['Medium', 3500, 'c'], ['Long', 4500, 'a']]);
    expect(global).toMatchObject({ fromPrice: 2500, priceVaries: true });
    const single = colour.items.find((i) => i.name === 'Root Touch-up')!;
    expect(single.variants).toEqual([{ id: 'd', label: 'Root Touch-up', name: 'Root Touch-up', price: 1200, durationMin: 60 }]);
    expect(single.priceVaries).toBe(false);
    expect(menu.count).toBe(4);
  });

  it('shows exactly the Firestore prices; no price means "on consultation", never a made-up number', () => {
    const menu = buildMenu([svc('x', 'Bridal Facial', 'Facial & Skin Care', null), svc('y', 'Clean-up', 'Facial', 800, 45)]);
    const skin = menu.categories.find((c) => c.key === 'facial-skin')!;
    expect(skin.items.map((i) => [i.name, i.fromPrice])).toEqual([['Clean-up', 800], ['Bridal Facial', null]]);
    expect(skin.fromPrice).toBe(800);
    // empty studio categories are still listed (with no starting price); unknown empty ones are not
    expect(menu.categories.find((c) => c.key === 'waxing')).toMatchObject({ items: [], fromPrice: null });
    expect(menu.categories).toHaveLength(10);
    expect(buildMenu([svc('z', 'Party Makeup', 'Makeup', 3000)]).categories).toHaveLength(11);
  });

  it('search matches names, options and category titles across all categories', () => {
    const menu = buildMenu([svc('1', 'Balayage — Long', 'Hair Colour', 6000), svc('2', 'Gel Extensions', 'Nail Extensions', 1800), svc('3', 'Full Arms', 'Waxing', 400)]);
    expect(searchMenu(menu, 'balayage').map((i) => i.name)).toEqual(['Balayage — Long']);
    expect(searchMenu(menu, 'GEL nail').map((i) => i.name)).toEqual(['Gel Extensions']);
    expect(searchMenu(menu, 'waxing').map((i) => i.name)).toEqual(['Full Arms']);
    expect(searchMenu(menu, 'xyz')).toEqual([]);
  });

  it('formats rupees and durations', () => {
    expect(formatPrice(125000)).toBe('₹1,25,000');
    expect(formatPrice(null)).toBe('');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(90)).toBe('1 hr 30 min');
    expect(formatDuration(120)).toBe('2 hr');
    expect(formatDuration(null)).toBe('');
  });

  it('Book Now opens the existing booking form with the service pre-selected', () => {
    expect(bookItemLink('Hair Colour', 'abc123')).toBe('/book-appointment?service=Hair&item=abc123');
    expect(bookItemLink('Eyelash & Brow Services', 'q')).toBe('/book-appointment?service=Lashes&item=q');
    expect(isServiceId('abcXYZ_09-')).toBe(true);
    expect(isServiceId('../x')).toBe(false);
    expect(isServiceId('')).toBe(false);
  });
});
