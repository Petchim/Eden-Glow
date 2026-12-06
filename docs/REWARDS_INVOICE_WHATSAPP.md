# Eden Glow Rewards: customer invoice links, WhatsApp click-to-chat and service reward coins

This covers the features added after the first Rewards release:

- reward coins set on each service,
- a private invoice page for customers (no login),
- a two-click WhatsApp action for invoices, customers and appointments,
- editable message templates and a log of every WhatsApp opened.

It also lists the manual steps needed before these features work on the live site.

## 1. Why there is a Worker (the "rewards service is not set up yet" warning)

The warning means the site was built without the address of the **Rewards Worker**.

- **The variable it needs.** The app now reads only `VITE_WORKER_URL`. It no longer falls back to `VITE_INSTAGRAM_API_URL`, so Rewards never depends on the Instagram settings.
- **Why not Firebase alone.** Firebase on the free Spark plan has no Cloud Functions. Running Rewards in Firebase alone would mean the admin's browser writes coin balances, which is not allowed. Every coin amount is worked out and written by the Worker as the **Loyalty Bot**.
- **Same deployment as Instagram.** The Rewards code is a separate module (`worker/src/loyalty/*`) with its own settings (`LOYALTY_*`). It is deployed in the same Cloudflare Worker as the Instagram gallery, and `VITE_WORKER_URL` is normally that Worker's address. Rewards and Instagram don't read each other's settings.

## 2. Manual steps (each needs the owner's approval)

Follow these in order:

1. **Loyalty Bot user.**
   1. In Firebase Console → Authentication, add an email/password user, for example `loyalty-bot@<your domain>`, with a long random password.
   2. In Firestore, create the document `loyaltyBots/{that user's UID}` with any field, for example `note: "Rewards Worker"`.
2. **Worker secrets.** Run these from the `worker/` folder. Each command prompts for the value, so nothing goes into a file:
   ```
   npx wrangler login
   npx wrangler secret put LOYALTY_BOT_EMAIL
   npx wrangler secret put LOYALTY_BOT_PASSWORD
   ```
3. **Allowed websites.** `ADMIN_ORIGINS` in `worker/wrangler.toml` must include the live site, `https://eden-glow.pages.dev`, plus any custom domain. The customer invoice page uses the same list.
4. **Firestore rules.** Publish `firestore.rules`:
   ```
   firebase deploy --only firestore:rules
   ```
   No new indexes are needed for these features. `firestore.indexes.json` still holds the indexes from the first Rewards release, so publish it too if that has not been done:
   ```
   firebase deploy --only firestore:indexes
   ```
5. **Deploy the Worker.** From `worker/`, run `npx wrangler deploy`.
6. **Cloudflare Pages variable.** In the `eden-glow` project → Settings → Variables, add `VITE_WORKER_URL` = the Worker address, for example `https://<worker-name>.<subdomain>.workers.dev`, with no trailing slash. Then redeploy Pages so the build picks it up.
   - For local development, add the same line to `.env.local`.
7. **Check it works.**
   1. Open an issued invoice → **Customer Invoice Link** → **Create link**.
   2. Open the link in a private window. It should show the bill, PDF download, print, and the customer's coins.
   3. Revoke the link and reload the page. It should now say "not valid or has expired".

The WhatsApp click-to-chat feature needs no setup. It works as soon as the rules are published. The private link in the invoice message needs steps 1–6.

## 3. Firestore changes

| Collection | Who reads | Who writes | Purpose |
|---|---|---|---|
| `invoiceShares/{sha256(token)}` | owner, Loyalty Bot | Loyalty Bot only. Create, then revoke one way: never re-pointed, extended or deleted. | One private link: `invoiceId`, `customerId`, `createdAt`, `expiresAt`, `createdBy`, `revoked`, `revokedAt`, `revokedBy`, `revokeReason`. The token itself is never stored. |
| `notificationTemplates/{INVOICE\|APPOINTMENT_CONFIRMATION\|PAYMENT_REMINDER\|REWARDS}` | owner | owner. `body` is 1–2000 characters; `updatedBy` must be the owner; `updatedAt` is the server time. | Message wording. The built-in defaults apply until a template is edited. |
| `notificationLog/{auto}` | owner | owner, create only | Each time WhatsApp was opened. `status` must be `WHATSAPP_OPENED_NOT_CONFIRMED`, and `adminUid` must be the signed-in owner. Entries can't be edited or deleted. |
| `loyaltySettings/program.serviceCoins[serviceId]` | owner, bot | bot (via Worker) | Now also takes an optional `description`, up to 120 characters. |

**Changes to existing rules.** All are read-only additions for the Loyalty Bot:
- it can read `invoices`, `payments`, `customers` and `settings/studio`, so the Worker can show a customer their own bill;
- it still cannot write any of them;
- visitors and other signed-in users still cannot read them.

## 4. Rules for calculating coins

- **Calculation.** Coins for a bill are worked out separately for each service: that service's coins × quantity, but only if rewards are switched on for that service. The bill's total is the sum.
  - Example: Facial 50 × 2 + Hair Spa 75 + Bridal 250 = **425**.
  - A unit given free by a redeemed reward earns nothing.
- **Before payment.** The invoice, the PDF and the customer page show the coins as *expected*, using the current settings. Nothing is credited yet.
- **When credited.** Only when the invoice is issued and fully paid, and its appointment (if any) is completed. The ledger entry `earn_{invoiceId}` is written in one Firestore transaction. Repeat calls, double clicks and simultaneous requests all return "already credited".
- **Refunds and corrections.** These add a `REVERSAL` or adjustment entry. The admin must give a reason, and an audit record is kept. Past entries are never edited. Customers see the entry, not the admin's reason.

## 5. Customer invoice link

- **The link.** `https://<site>/bill#<token>`.
  - The token is 32 random bytes, generated with `crypto.getRandomValues` on the Worker.
  - It sits after `#`, so the browser never sends it to the website's server or in a Referer header. It goes only in the body of `POST /bill/view` to the Worker.
- **Choosing how long a link lasts.** The owner chooses 7, 30, 90 or 365 days; the WhatsApp invoice message uses 30 days. A link can be revoked at any time.
- **Where the token can be seen.** Only when the link is created, because only its hash is stored. Old links stay listed so they can be revoked.
- **What a link opens.** One issued invoice. A revoked, expired, unknown or malformed token always gets the same answer, so links can't be probed.
- **What the customer sees.** Name, a masked mobile number (`•••••• 1234`), the services with their duration, unit price, quantity and discount, the subtotal, discount, GST (from the existing GST setting), total, paid, balance due, payment method, payment status and reward coins. They also see their coin wallet: available, total earned, total redeemed, held, and the latest 25 history entries with invoice numbers and service names.
- **What the customer never sees.** Email, area, notes, internal notes or reward codes.
- **Search engines.** The page is marked `noindex`.

## 6. WhatsApp click-to-chat

1. **Click 1, "Send WhatsApp".** Opens a preview with the customer, their WhatsApp number, the message type and the full message. The admin can edit the message before sending.
2. **Click 2, "Open WhatsApp".** Opens a `https://wa.me/<number>?text=<URL-encoded message>` link. The admin presses Send in WhatsApp.

The log records "WhatsApp opened, not confirmed as sent"; the rules make it impossible to record "sent" or "delivered".

- **Where it appears:**
  - invoice page: invoice, payment reminder and rewards messages;
  - customer details: rewards message, and an appointment confirmation for the next upcoming appointment;
  - appointment rows: appointment confirmation.
- **Editing templates.** Settings → WhatsApp Messages. A line whose placeholder has no value is left out of the message, for example the link line when no link could be made.
- **Relation to the Cloud API.** The automatic WhatsApp Cloud API messages from the first release are separate and still switched off.
