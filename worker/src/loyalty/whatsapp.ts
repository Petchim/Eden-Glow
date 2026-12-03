/* =====================================================================
   WHATSAPP CLOUD API (official Meta API only) — send + webhook checks.
   ---------------------------------------------------------------------
   The access token, app secret and verify token are Worker SECRETS;
   none of them is ever sent to the browser, logged or stored in
   Firestore. Outgoing messages are only ever sent from the outbox
   (loyaltyOutbox) after the admin switches WhatsApp on in the rewards
   settings, and only to customers who opted in.
   ===================================================================== */
import type { Fetch } from '../budget.js';
import type { Env } from '../env.js';

export const DEFAULT_GRAPH_VERSION = 'v23.0';

export interface OutMessage {
  to: string;
  kind: 'template' | 'text';
  template?: string;
  language?: string;
  params?: string[];
  text?: string;
}

export class WhatsAppError extends Error {
  constructor(
    message: string,
    /** Retrying later may succeed (network, rate limit, Meta 5xx). */
    readonly retryable: boolean,
    readonly code: string = '',
  ) {
    super(message);
    this.name = 'WhatsAppError';
  }
}

export const whatsappConfigured = (env: Env) => !!(env.WHATSAPP_ACCESS_TOKEN?.trim() && env.WHATSAPP_PHONE_NUMBER_ID?.trim());
export const webhookConfigured = (env: Env) => !!(env.WHATSAPP_APP_SECRET?.trim() && env.WHATSAPP_VERIFY_TOKEN?.trim());

export function messageBody(m: OutMessage): Record<string, unknown> {
  if (m.kind === 'text') return { messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to, type: 'text', text: { preview_url: false, body: String(m.text || '').slice(0, 4000) } };
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: m.to,
    type: 'template',
    template: {
      name: m.template,
      language: { code: m.language || 'en' },
      ...(m.params?.length ? { components: [{ type: 'body', parameters: m.params.map((text) => ({ type: 'text', text })) }] } : {}),
    },
  };
}

/** Sends one message; returns Meta's message id (wamid). */
export async function sendWhatsApp(env: Env, fetch: Fetch, m: OutMessage): Promise<string> {
  if (!whatsappConfigured(env)) throw new WhatsAppError('WhatsApp is not configured on the Worker.', false, 'not-configured');
  const version = /^v\d{1,3}\.\d$/.test(env.WHATSAPP_GRAPH_VERSION || '') ? env.WHATSAPP_GRAPH_VERSION : DEFAULT_GRAPH_VERSION;
  const phoneId = String(env.WHATSAPP_PHONE_NUMBER_ID).trim();
  if (!/^\d{5,20}$/.test(phoneId)) throw new WhatsAppError('WHATSAPP_PHONE_NUMBER_ID must be the numeric phone number ID.', false, 'not-configured');
  let res: Response;
  try {
    res = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${String(env.WHATSAPP_ACCESS_TOKEN).trim()}` },
      body: JSON.stringify(messageBody(m)),
    });
  } catch {
    throw new WhatsAppError('Could not reach WhatsApp.', true, 'network');
  }
  const b = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } };
  if (res.ok && b.messages?.[0]?.id) return b.messages[0].id;
  const code = String(b.error?.code ?? res.status);
  // 4 / 80007 / 130429 / 131048 / 131056 = rate limits; 5xx = Meta trouble: try again later
  const retryable = res.status >= 500 || res.status === 429 || ['4', '80007', '130429', '131048', '131056'].includes(code);
  // Meta's message only (never the request, token or phone number)
  throw new WhatsAppError(`WhatsApp refused the message (${code}): ${String(b.error?.message || res.statusText).slice(0, 160)}`, retryable, code);
}

/* ---------------- webhook ---------------- */
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Checks Meta's X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the app secret), in constant time. */
export async function validSignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !header.startsWith('sha256=') || !appSecret) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)));
  const given = header.slice(7).toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

export interface InboundMessage {
  id: string;
  from: string;
  /** Text, button text or list/button reply id. */
  text: string;
  timestamp: number;
}
export interface InboundStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  error: string | null;
}

/** Messages and delivery statuses in a webhook payload (anything else is ignored). */
export function parseWebhook(payload: unknown): { messages: InboundMessage[]; statuses: InboundStatus[] } {
  const messages: InboundMessage[] = [];
  const statuses: InboundStatus[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return { messages, statuses };
  for (const entry of entries.slice(0, 10)) {
    for (const change of ((entry as { changes?: unknown[] })?.changes || []).slice(0, 10)) {
      const value = (change as { value?: Record<string, unknown> })?.value || {};
      for (const m of ((value.messages as Record<string, any>[]) || []).slice(0, 10)) {
        const id = typeof m?.id === 'string' ? m.id : '';
        const from = typeof m?.from === 'string' ? m.from.replace(/\D/g, '') : '';
        if (!id || !from) continue;
        const text = m.text?.body ?? m.button?.payload ?? m.button?.text ?? m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? '';
        messages.push({ id: id.slice(0, 200), from: from.slice(0, 20), text: String(text).slice(0, 500), timestamp: Number(m.timestamp) || 0 });
      }
      for (const s of ((value.statuses as Record<string, any>[]) || []).slice(0, 20)) {
        if (typeof s?.id !== 'string' || !['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
        const err = Array.isArray(s.errors) && s.errors[0] ? `${s.errors[0].code ?? ''} ${s.errors[0].title ?? s.errors[0].message ?? ''}`.trim().slice(0, 200) : null;
        statuses.push({ id: s.id.slice(0, 200), status: s.status, error: err });
      }
    }
  }
  return { messages, statuses };
}
