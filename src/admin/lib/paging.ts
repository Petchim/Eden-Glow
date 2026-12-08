/* =====================================================================
   PAGINATION — the rules every grid shares (no React, no Firebase).
   ---------------------------------------------------------------------
   Two kinds of grid:
   • in memory  — the list is already loaded; slicePage() cuts a page.
   • from the server — rows are fetched a page at a time with cursors
     (a row's sort value + its id), see api/firestorePaging.ts.
   ===================================================================== */

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE: number = PAGE_SIZES[0];
export const MAX_PAGE_SIZE: number = PAGE_SIZES[PAGE_SIZES.length - 1];

export const clampPageSize = (n?: number): number => Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(n) || DEFAULT_PAGE_SIZE)));
export const pageCount = (total: number, size: number): number => Math.max(1, Math.ceil(total / size));
/** The page to show: never before the first or after the last (e.g. once the last row of a page is deleted). */
export const clampPage = (page: number, total: number, size: number): number => Math.min(Math.max(1, page), pageCount(total, size));
export const slicePage = <T>(items: T[], page: number, size: number): T[] => items.slice((page - 1) * size, page * size);
/** "Showing 11–20 of 125". Both ends are 0 for an empty list. */
export const pageRange = (page: number, size: number, total: number): { from: number; to: number } =>
  total ? { from: (page - 1) * size + 1, to: Math.min(page * size, total) } : { from: 0, to: 0 };

/* ---------- cursors (server pages) ---------- */

/**
 * Where a server page starts: `after` = the last row of the page before, `before` = the first row of
 * the page after, `last` = the final page (its number of rows). Nothing = the first page.
 */
export interface PageCursor {
  after?: string;
  before?: string;
  last?: number;
}
export interface PageRequest {
  pageSize: number;
  cursor: PageCursor;
}
export interface PageNav {
  page: number;
  cursor: PageCursor;
}
export const FIRST_PAGE: PageNav = { page: 1, cursor: {} };

/** A row's position in the sort order. The sort value (a date or timestamp) never contains "|". */
export const rowCursor = (value: string, id: string): string => `${value}|${id}`;
export function parseRowCursor(c: string): { value: string; id: string } | null {
  const i = c.indexOf('|');
  return i > 0 && i < c.length - 1 ? { value: c.slice(0, i), id: c.slice(i + 1) } : null;
}

/** The final page: only its own rows are read, however many pages come before it. */
export function lastPageNav(total: number, size: number): PageNav {
  const page = pageCount(total, size);
  return page === 1 ? FIRST_PAGE : { page, cursor: { last: total - (page - 1) * size } };
}

/**
 * Where First / Previous / Next / Last lead. `rows` are the cursors of the rows now on screen.
 * Returns null when there is nowhere to go (cursor pages can't jump to an arbitrary number).
 */
export function navTo(target: number, current: number, rows: string[], total: number, size: number): PageNav | null {
  const pages = pageCount(total, size);
  if (target === current || target < 1 || target > pages) return null;
  if (target === 1) return FIRST_PAGE;
  if (target === pages) return lastPageNav(total, size);
  if (!rows.length) return null;
  if (target === current + 1) return { page: target, cursor: { after: rows[rows.length - 1] } };
  if (target === current - 1) return { page: target, cursor: { before: rows[0] } };
  return null;
}

/** After rows were added or removed: where to move so the page still exists and is full, or null to stay. */
export function repairNav(nav: PageNav, rowsOnPage: number, total: number, size: number): PageNav | null {
  const last = lastPageNav(total, size);
  const gone = nav.page > last.page || (!rowsOnPage && nav.page > 1);
  const stale = nav.cursor.last !== undefined && nav.page === last.page && nav.cursor.last !== last.cursor.last;
  if (!gone && !stale) return null;
  return last.page === nav.page && last.cursor.last === nav.cursor.last ? null : last; // never loop on the same request
}
