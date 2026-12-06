/* =====================================================================
   WHATSAPP CLICK-TO-CHAT (wa.me) — templates, placeholders, links.
   ---------------------------------------------------------------------
   The admin previews a message, then opens WhatsApp with it pre-filled
   and presses Send there. Nothing here sends a message, so nothing may
   ever be recorded as "sent" or "delivered": only "WhatsApp opened".
   (Automatic messages through the official WhatsApp Cloud API are a
   separate, opt-in part of Eden Glow Rewards.)
   ===================================================================== */

export const WA_TYPES = ['INVOICE', 'APPOINTMENT_CONFIRMATION', 'PAYMENT_REMINDER', 'REWARDS'] as const;
export type WaType = (typeof WA_TYPES)[number];

export const WA_TYPE_LABEL: Record<WaType, string> = {
  INVOICE: 'Invoice notification',
  APPOINTMENT_CONFIRMATION: 'Appointment confirmation',
  PAYMENT_REMINDER: 'Payment reminder',
  REWARDS: 'Rewards notification',
};

/** Placeholders each template can use (shown in the editor). */
export const WA_VARS: Record<WaType, string[]> = {
  INVOICE: ['customerName', 'invoiceNumber', 'totalAmount', 'paidAmount', 'balanceDue', 'paymentStatus', 'rewardCoins', 'invoiceLink'],
  APPOINTMENT_CONFIRMATION: ['customerName', 'serviceName', 'appointmentDate', 'appointmentTime'],
  PAYMENT_REMINDER: ['customerName', 'balanceDue', 'invoiceNumber', 'invoiceLink'],
  REWARDS: ['customerName', 'rewardCoins', 'availableCoins'],
};

export const DEFAULT_WA_TEMPLATES: Record<WaType, string> = {
  INVOICE: `Hello {{customerName}},

Thank you for choosing Eden Glow Studio!

Your invoice {{invoiceNumber}} is ready.

Total Amount: ₹{{totalAmount}}
Paid Amount: ₹{{paidAmount}}
Payment Status: {{paymentStatus}}
Reward Coins Earned: {{rewardCoins}}

View or download your bill: {{invoiceLink}}

Thank you for choosing us!`,
  APPOINTMENT_CONFIRMATION: `Hello {{customerName}},

Your appointment at Eden Glow Studio is confirmed.

Service: {{serviceName}}
Date: {{appointmentDate}}
Time: {{appointmentTime}}

We look forward to seeing you!`,
  PAYMENT_REMINDER: `Hello {{customerName}},

This is a friendly reminder about your pending payment of ₹{{balanceDue}} for invoice {{invoiceNumber}}.

Thank you!`,
  REWARDS: `Hello {{customerName}},

Congratulations! You earned {{rewardCoins}} reward coins at Eden Glow Studio.

Your available balance is {{availableCoins}} coins.

Thank you for being our valued customer!`,
};

export const WA_TEMPLATE_MAX = 2000;
/** wa.me links get unreliable past a few thousand characters. */
export const WA_MESSAGE_MAX = 3500;

export type WaVars = Record<string, string | number | null | undefined>;

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;

/**
 * Fills {{placeholders}}. A line whose placeholder has no value is left out
 * (e.g. "View your bill: {{invoiceLink}}" when no link was made), so the
 * customer never sees a half-finished sentence. Unknown placeholders count as empty.
 */
export function renderTemplate(body: string, vars: WaVars): string {
  const value = (k: string) => {
    const v = vars[k];
    return v === null || v === undefined ? '' : String(v).trim();
  };
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const keys = [...line.matchAll(PLACEHOLDER)].map((m) => m[1]);
    if (keys.length && keys.some((k) => value(k) === '')) continue;
    out.push(line.replace(PLACEHOLDER, (_, k: string) => value(k)));
  }
  // no runs of blank lines left behind by dropped lines
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Placeholders in a template that this message type does not know (shown as a warning when editing). */
export function unknownPlaceholders(type: WaType, body: string): string[] {
  return [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1]))].filter((k) => !WA_VARS[type].includes(k));
}

/**
 * Digits for wa.me (country code, no "+" or spaces). Indian 10-digit numbers get 91;
 * a leading 0 (trunk prefix) is dropped. Anything else that is not 10–15 digits → null.
 */
export function waPhone(phone: string | null | undefined): string | null {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return d.length >= 11 && d.length <= 15 && !d.startsWith('0') ? d : null;
}

/** https://wa.me/<digits>?text=<encoded> — every character of the message is URL-encoded. */
export function waUrl(phoneDigits: string, message: string): string {
  if (!/^[1-9][0-9]{9,14}$/.test(phoneDigits)) throw new Error('Invalid WhatsApp number');
  return `https://wa.me/${phoneDigits}?text=${encodeURIComponent(message)}`;
}

/** Indian-format number without the currency sign (templates write "₹" themselves). */
export const amount = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
