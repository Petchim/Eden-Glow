/* What the admin sends to add the studio's printed price list (see ./studioPriceList.ts). */

export interface PriceListImportRow {
  name: string;
  category: string;
  price: number;
  priceFrom: boolean;
  durationMin: number | null;
}

export interface PriceListImport {
  /** Categories to make sure exist in Settings (in menu order). */
  categories: string[];
  rows: PriceListImportRow[];
}

export interface PriceListResult {
  added: number;
  /** Names already in the service list (left exactly as they are). */
  skipped: string[];
  categoriesAdded: string[];
  /** Starting-price services not saved because the live security rules do not know `priceFrom` yet. */
  fromNotSaved: number;
}
