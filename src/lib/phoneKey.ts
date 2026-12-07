/* =====================================================================
   PHONE KEY — one normalised form of a mobile number.
   ---------------------------------------------------------------------
   Used as the id of customerPhones/{key}, the index that keeps one
   customer per mobile number. The SAME function runs in the admin
   panel, the public booking form and the Cloudflare Worker (it imports
   this file), so every part of the app matches numbers identically.

   Result: country code + number, digits only, e.g. "918124208240".
   India (+91) is the default for 10-digit numbers. Anything that is not
   clearly a mobile number gives null: such numbers are never matched,
   so two different customers are never merged by a guess.
   ===================================================================== */

export function phoneKey(raw: unknown): string | null {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2); // international prefix: 0091…
  if (/^0[6-9]\d{9}$/.test(d)) d = d.slice(1); // trunk 0: 08124208240
  if (/^[6-9]\d{9}$/.test(d)) return `91${d}`; // Indian mobile without code
  if (/^910[6-9]\d{9}$/.test(d)) return `91${d.slice(3)}`; // +91 0 81242 08240
  if (/^91[6-9]\d{9}$/.test(d)) return d; // +91 81242 08240
  if (d.startsWith('91')) return null; // +91 but not a valid Indian mobile
  // other countries, written with their country code: 11–15 digits
  if (/^[1-9]\d{10,14}$/.test(d)) return d;
  return null;
}

/** A tidy way to store a number found from its key: "+91 81242 08240" (India) or "+447911123456". */
export function formatPhoneKey(key: string): string {
  return /^91\d{10}$/.test(key) ? `+91 ${key.slice(2, 7)} ${key.slice(7)}` : `+${key}`;
}

/** The format firestore.rules accept for a customerPhones id. */
export const PHONE_KEY_RE = /^[1-9][0-9]{10,14}$/;
