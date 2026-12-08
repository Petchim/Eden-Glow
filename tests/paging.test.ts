import { describe, expect, it } from 'vitest';
import { clampPage, clampPageSize, FIRST_PAGE, lastPageNav, navTo, pageCount, pageRange, parseRowCursor, repairNav, rowCursor, slicePage } from '../src/admin/lib/paging.ts';

/* The rules behind every grid's pager. */
const items = Array.from({ length: 125 }, (_, i) => i + 1);

describe('pages of a loaded list', () => {
  it('cuts first, middle and last pages', () => {
    expect(slicePage(items, 1, 10)).toEqual(items.slice(0, 10));
    expect(slicePage(items, 2, 10)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(slicePage(items, 13, 10)).toEqual([121, 122, 123, 124, 125]);
    expect(slicePage(items, 2, 100)).toEqual(items.slice(100));
  });
  it('describes the range shown', () => {
    expect(pageRange(2, 10, 125)).toEqual({ from: 11, to: 20 });
    expect(pageRange(13, 10, 125)).toEqual({ from: 121, to: 125 });
    expect(pageRange(1, 10, 0)).toEqual({ from: 0, to: 0 });
  });
  it('never shows a page that does not exist', () => {
    expect(pageCount(0, 10)).toBe(1);
    expect(pageCount(100, 25)).toBe(4);
    expect(clampPage(3, 20, 10)).toBe(2); // the only row of page 3 was deleted
    expect(clampPage(0, 20, 10)).toBe(1);
    expect(clampPage(5, 0, 10)).toBe(1);
  });
  it('keeps the page size within the options', () => {
    expect(clampPageSize()).toBe(10);
    expect(clampPageSize(100)).toBe(100);
    expect(clampPageSize(5000)).toBe(100);
    expect(clampPageSize(-3)).toBe(1);
  });
});

describe('cursor pages', () => {
  const rows = [rowCursor('2026-01-05', 'b'), rowCursor('2026-01-04', 'a')];

  it('round-trips a cursor and rejects a broken one', () => {
    expect(parseRowCursor(rowCursor('2026-01-05', 'abc|def'))).toEqual({ value: '2026-01-05', id: 'abc|def' });
    for (const bad of ['', 'abc', '|abc', '2026-01-05|']) expect(parseRowCursor(bad)).toBeNull();
  });
  it('moves with First, Previous, Next and Last', () => {
    expect(navTo(1, 3, rows, 25, 2)).toEqual(FIRST_PAGE);
    expect(navTo(4, 3, rows, 25, 2)).toEqual({ page: 4, cursor: { after: rows[1] } });
    expect(navTo(2, 3, rows, 25, 2)).toEqual({ page: 2, cursor: { before: rows[0] } });
    expect(navTo(13, 3, rows, 25, 2)).toEqual({ page: 13, cursor: { last: 1 } });
  });
  it('goes nowhere for the same page, a page that does not exist or a jump', () => {
    expect(navTo(3, 3, rows, 25, 2)).toBeNull();
    expect(navTo(0, 1, rows, 25, 2)).toBeNull();
    expect(navTo(14, 13, rows, 25, 2)).toBeNull();
    expect(navTo(7, 3, rows, 25, 2)).toBeNull();
    expect(navTo(4, 3, [], 25, 2)).toBeNull();
  });
  it('reads a full last page when the total divides evenly', () => {
    expect(lastPageNav(30, 10)).toEqual({ page: 3, cursor: { last: 10 } });
    expect(lastPageNav(7, 10)).toEqual(FIRST_PAGE);
  });
  it('repairs the page after rows are added or removed, without looping', () => {
    expect(repairNav({ page: 3, cursor: { last: 1 } }, 0, 20, 10)).toEqual({ page: 2, cursor: { last: 10 } });
    expect(repairNav({ page: 3, cursor: { last: 5 } }, 5, 24, 10)).toEqual({ page: 3, cursor: { last: 4 } });
    expect(repairNav({ page: 2, cursor: { after: rows[0] } }, 10, 25, 10)).toBeNull();
    expect(repairNav(FIRST_PAGE, 0, 0, 10)).toBeNull();
    expect(repairNav({ page: 2, cursor: { last: 10 } }, 0, 20, 10)).toBeNull(); // same request again would not help
  });
});
