import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { ApiError } from './api/index.ts';
import { useAuth } from './auth.tsx';
import { clampPage, DEFAULT_PAGE_SIZE, FIRST_PAGE, navTo, repairNav, slicePage, type PageNav, type PageRequest } from './lib/paging.ts';

/** Any thrown value as an ApiError, so screens can rely on `message` (and `status`/`fields` when the API set them). */
export const asApiError = (e: unknown): ApiError =>
  e instanceof ApiError ? e : new ApiError(500, e instanceof Error && e.message ? e.message : 'Something went wrong. Please try again.');

export interface ApiState<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
}

/** Load data from the API; re-runs when `deps` change. A 401 signs the admin out. */
export function useApi<T>(fn: () => Promise<T>, deps: DependencyList = []) {
  const { expired } = useAuth();
  const [state, setState] = useState<ApiState<T>>({ data: null, error: null, loading: true });
  const seq = useRef(0);

  const run = useCallback(() => {
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    return fn().then(
      (data) => n === seq.current && setState({ data, error: null, loading: false }),
      (e: unknown) => {
        if (n !== seq.current) return;
        const error = asApiError(e);
        if (error.status === 401) expired();
        setState((s) => ({ ...s, error, loading: false }));
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    run();
  }, [run]);

  return { ...state, reload: run, setData: (data: T) => setState((s) => ({ ...s, data })) };
}

/** Wrap a submit action: tracks busy/error and blocks a second click while one is running. */
export function useAction() {
  const { expired } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const running = useRef(false);
  const run = useCallback(
    async <R>(fn: () => Promise<R>): Promise<R | undefined> => {
      if (running.current) return undefined;
      running.current = true;
      setBusy(true);
      setError(null);
      try {
        return await fn();
      } catch (e) {
        const err = asApiError(e);
        if (err.status === 401) expired();
        setError(err);
        return undefined;
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [expired],
  );
  return { busy, error, setError, run };
}

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useAdminTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Eden Glow Admin`;
  }, [title]);
}

/* ---------- pagination ---------- */

/** What <Pagination> needs; every hook below returns one. */
export interface PagerState {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  busy?: boolean;
}

/**
 * Page number and rows per page for one grid. `resetKey` is the search and filters joined into a
 * string: when it changes the grid is back on page 1 in the same render (so only one request is made).
 */
export function usePageState(resetKey: string) {
  const [state, setState] = useState({ key: resetKey, page: 1, pageSize: DEFAULT_PAGE_SIZE });
  if (state.key !== resetKey) setState({ ...state, key: resetKey, page: 1 });
  const setPage = useCallback((page: number) => setState((s) => ({ ...s, page })), []);
  const setPageSize = useCallback((pageSize: number) => setState((s) => ({ ...s, pageSize, page: 1 })), []);
  return { page: state.key === resetKey ? state.page : 1, pageSize: state.pageSize, setPage, setPageSize };
}

/** Pages of a list that is already loaded. Deleting the last row of the last page moves back one. */
export function usePagedList<T>(items: T[], resetKey = '') {
  const { page, pageSize, setPage, setPageSize } = usePageState(resetKey);
  const current = clampPage(page, items.length, pageSize);
  const pager: PagerState = { page: current, pageSize, total: items.length, onPage: setPage, onPageSize: setPageSize };
  return { rows: slicePage(items, current, pageSize), pager };
}

/** For an API that returns { items, total } for the asked page: go back if that page no longer exists. */
export function useClampPage(total: number | undefined, page: number, pageSize: number, setPage: (page: number) => void): void {
  useEffect(() => {
    if (total !== undefined && page > clampPage(page, total, pageSize)) setPage(clampPage(page, total, pageSize));
  }, [total, page, pageSize, setPage]);
}

interface CursorOptions<T, R> {
  /** The filters joined into a string; a change returns to the first page. */
  resetKey: string;
  fetch: (request: PageRequest) => Promise<R>;
  /** A row's position in the server's sort order (lib/paging rowCursor). */
  cursorOf: (row: T) => string;
}

/** Server pages: only the rows on screen are read. `first()` is for after adding a record. */
export function useCursorPages<T, R extends { items: T[]; count: number }>({ resetKey, fetch, cursorOf }: CursorOptions<T, R>) {
  const [state, setState] = useState<{ key: string; pageSize: number; nav: PageNav }>({ key: resetKey, pageSize: DEFAULT_PAGE_SIZE, nav: FIRST_PAGE });
  if (state.key !== resetKey) setState({ ...state, key: resetKey, nav: FIRST_PAGE });
  const { data, error, loading, reload } = useApi(() => fetch({ pageSize: state.pageSize, cursor: state.nav.cursor }), [state]);
  const rows: T[] = data?.items || [];
  const count = data?.count || 0;

  // after an add or delete the page may be gone or short
  useEffect(() => {
    if (!data) return;
    const next = repairNav(state.nav, data.items.length, data.count, state.pageSize);
    if (next) setState((s) => ({ ...s, nav: next }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const pager: PagerState = {
    page: state.nav.page,
    pageSize: state.pageSize,
    total: count,
    busy: loading, // while loading, the rows on screen are not the ones a cursor should start from
    onPage: (target) => {
      const next = navTo(target, state.nav.page, rows.map(cursorOf), count, state.pageSize);
      if (next) setState((s) => ({ ...s, nav: next }));
    },
    onPageSize: (pageSize) => setState((s) => ({ ...s, pageSize, nav: FIRST_PAGE })),
  };
  const first = useCallback(() => setState((s) => ({ ...s, nav: FIRST_PAGE })), []);
  return { data, rows, error, loading, reload, first, pager };
}
