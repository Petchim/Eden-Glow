import { describe, expect, it } from 'vitest';
import { audienceFilters, audiencesOf, bookItemLink, buildMenu, categoryFor, defaultServiceImage, formatDuration, formatPrice, isServiceId, MENU_CATEGORIES, searchMenu, splitVariant, type MenuService } from '../src/lib/serviceMenu.ts';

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

  it("services under the admin's broad categories (Hair, Skin, Nails, Lashes) go to the studio category their name names", () => {
    const key = (cat: string, name: string) => categoryFor(cat, name).key;
    expect(key('Hair', 'Men Haircut')).toBe('haircuts-styling');
    expect(key('Hair', 'Blow Dry / Blow Outs')).toBe('haircuts-styling');
    expect(key('Hair', 'Global Colour — Long')).toBe('hair-colour');
    expect(key('Hair', 'Balayage')).toBe('hair-colour');
    expect(key('Hair', 'Keratin Treatment — Short')).toBe('hair-treatments');
    expect(key('Hair', 'Smoothing — Long')).toBe('hair-treatments');
    expect(key('Hair', 'Hair Spa — Short')).toBe('hair-spa');
    expect(key('Skin', 'Face Detan')).toBe('detan');
    expect(key('Skin', 'Full Arms Waxing')).toBe('waxing');
    expect(key('Skin', 'Eyebrow Threading')).toBe('lash-brow');
    expect(key('Skin', 'Hydra Facial')).toBe('facial-skin');
    expect(key('Nails', 'Spa Pedicure')).toBe('pedicure-manicure');
    expect(key('Nails', 'Gel Extensions')).toBe('nail-extensions');
    expect(key('Lashes', 'Classic Set')).toBe('lash-brow');
    // a name that says nothing clear is not guessed into a studio category
    expect(categoryFor('Hair', 'saran testing')).toMatchObject({ title: 'Hair', booking: 'Hair' });
    expect(categoryFor('Nails', 'Something')).toMatchObject({ title: 'Nails', booking: 'Nails' });
    // a studio category name is never second-guessed by the service name
    expect(key('Waxing', 'Hair Colour (Men)')).toBe('waxing');
    // the menu groups them the same way
    const m = buildMenu([svc('a', 'Men Haircut', 'Hair', 449), svc('b', 'Face Detan', 'Skin', 799)]);
    expect(m.categories.find((c) => c.key === 'haircuts-styling')!.items.map((i) => i.name)).toEqual(['Men Haircut']);
    expect(m.categories.find((c) => c.key === 'detan')!.items.map((i) => i.name)).toEqual(['Face Detan']);
  });

  it("every service has a default photo: its studio category's, or its own group's", () => {
    for (const c of MENU_CATEGORIES) expect(defaultServiceImage(c.title).src).toBe(c.image.src);
    expect(defaultServiceImage('Hair', 'Root Touch Up')).toBe(MENU_CATEGORIES.find((c) => c.key === 'hair-colour')!.image);
    expect(defaultServiceImage('Hair', 'saran testing').src).toMatch(/service-hair/);
    expect(defaultServiceImage('Makeup', 'Party Makeup').src).toMatch(/service-makeup/);
    const item = buildMenu([svc('x', 'Clean-up', 'Facial', 800), svc('y', 'Hydra Facial', 'Facial', 1500, null, 'https://example.com/own.jpg')]).categories.find((c) => c.key === 'facial-skin')!.items;
    expect(item.find((i) => i.name === 'Clean-up')).toMatchObject({ image: '', categoryImage: MENU_CATEGORIES.find((c) => c.key === 'facial-skin')!.image });
    expect(item.find((i) => i.name === 'Hydra Facial')!.image).toBe('https://example.com/own.jpg'); // an uploaded photo always wins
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
    expect(single.variants).toEqual([{ id: 'd', label: 'Root Touch-up', name: 'Root Touch-up', price: 1200, priceFrom: false, durationMin: 60 }]);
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

  it('Men / Women / Kids filters come only from what the service names say', () => {
    const menu = buildMenu([
      svc('m', 'Men Haircut', 'Haircuts & Styling', 449, 30),
      svc('b', 'Beard Trim & Styling', 'Haircuts & Styling', 249, 20),
      svc('k', 'Kids Haircut', 'Haircuts & Styling', 349, 30),
      svc('w1', 'Haircut — Women', 'Haircuts & Styling', 599),
      svc('l', 'Layer Cut', 'Haircuts & Styling', 799, 45),
    ]);
    const items = menu.categories.find((c) => c.key === 'haircuts-styling')!.items;
    const of = (name: string) => audiencesOf(items.find((i) => i.name === name)!);
    expect(of('Men Haircut')).toEqual(['men']);
    expect(of('Beard Trim & Styling')).toEqual(['men']);
    expect(of('Kids Haircut')).toEqual(['kids']);
    expect(of('Haircut — Women')).toEqual(['women']); // "women" is not mistaken for "men"
    expect(of('Layer Cut')).toEqual([]); // no audience named → only under "All Services"
    expect(audienceFilters(items)).toEqual(['men', 'women', 'kids']);
    expect(audienceFilters(items.filter((i) => i.name === 'Layer Cut'))).toEqual([]);
  });

  it('Book Now opens the existing booking form with the service pre-selected', () => {
    expect(bookItemLink('Hair Colour', 'abc123')).toBe('/book-appointment?service=Hair&item=abc123');
    expect(bookItemLink('Eyelash & Brow Services', 'q')).toBe('/book-appointment?service=Lashes&item=q');
    expect(isServiceId('abcXYZ_09-')).toBe(true);
    expect(isServiceId('../x')).toBe(false);
    expect(isServiceId('')).toBe(false);
  });
});
