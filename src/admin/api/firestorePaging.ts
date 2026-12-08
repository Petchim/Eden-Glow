/* =====================================================================
   FIRESTORE CURSOR PAGES — one page of a query, never the whole result.
   ---------------------------------------------------------------------
   Rows are ordered by one field and then by document id (so equal values
   have a fixed order). A cursor holds those two values rather than a
   snapshot, so it still works after the row it came from is deleted.
   Indexes: an equality filter plus this order needs a composite index
   (firestore.indexes.json); a missing one is reported as such.
   ===================================================================== */
import { documentId, endBefore, limit, limitToLast, orderBy, startAfter, type OrderByDirection, type QueryConstraint } from 'firebase/firestore';
import { clampPageSize, parseRowCursor, type PageRequest } from '../lib/paging.ts';
import { ApiError } from './engine.ts';

function position(cursor: string): [string, string] {
  const c = parseRowCursor(cursor);
  if (!c) throw new ApiError(400, 'This page position is no longer valid. Please go back to the first page.');
  return [c.value, c.id];
}

/** The ordering and limit for one page; add the filters (where…) before these. */
export function pageConstraints(sortField: string, direction: OrderByDirection, { pageSize, cursor }: PageRequest): QueryConstraint[] {
  const order = [orderBy(sortField, direction), orderBy(documentId(), direction)];
  const size = clampPageSize(pageSize);
  if (cursor.after) return [...order, startAfter(...position(cursor.after)), limit(size)];
  if (cursor.before) return [...order, endBefore(...position(cursor.before)), limitToLast(size)];
  if (cursor.last) return [...order, limitToLast(clampPageSize(cursor.last))];
  return [...order, limit(size)];
}
