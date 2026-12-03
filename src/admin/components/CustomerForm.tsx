import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Field, Modal, SearchInput } from './ui.tsx';
import { api, type FieldErrors } from '../api/index.ts';
import { loyaltyApi } from '../api/loyalty.ts';
import { asApiError, useAction, useApi, useDebounced } from '../hooks.ts';
import type { Customer } from '../../types/models.ts';

const EMPTY = { name: '', phone: '', email: '', area: '', notes: '', status: 'active' };
type CustomerForm = typeof EMPTY;

interface CustomerFormProps {
  open: boolean;
  /** The customer to edit; omit (or pass a record without an id) to add a new one. */
  customer?: Partial<Customer> | null;
  onClose: () => void;
  onSaved: (customer: Customer) => void;
}

/** Create or edit a customer. Only what the studio needs: name, phone, optional email/area/notes. */
export default function CustomerForm({ open, customer, onClose, onSaved }: CustomerFormProps) {
  const [form, setForm] = useState<CustomerForm>(EMPTY);
  const { busy, error, setError, run } = useAction();
  // Eden Glow Rewards (new customers only): WhatsApp consent and who referred them
  const rewards = loyaltyApi.available && !customer?.id;
  const [optIn, setOptIn] = useState(false);
  const [referrer, setReferrer] = useState<Customer | null>(null);
  const [refQ, setRefQ] = useState('');
  const dq = useDebounced(refQ);
  const refList = useApi(() => (rewards && dq.trim().length >= 2 ? api.customers.lookup(dq.trim()) : Promise.resolve([])), [dq, rewards]);
  const [created, setCreated] = useState<{ customer: Customer; warning: string } | null>(null);

  useEffect(() => {
    if (open) {
      setForm(customer ? { ...EMPTY, ...customer } : EMPTY);
      setError(null);
      setOptIn(false);
      setReferrer(null);
      setRefQ('');
      setCreated(null);
    }
  }, [open, customer, setError]);

  const set = (k: keyof CustomerForm) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });
  const fe: FieldErrors = error?.fields || {};

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (created) return onSaved(created.customer);
    const saved = await run(() => (customer?.id ? api.customers.update(customer.id, form) : api.customers.create(form)));
    if (!saved) return;
    if (rewards && (optIn || referrer)) {
      try {
        await loyaltyApi.members.enroll(saved.id, { whatsappOptIn: optIn || undefined, consentNote: optIn ? 'Agreed when registering' : '', referrerId: referrer?.id || null });
      } catch (err) {
        // the customer is saved; only the rewards details failed — say so instead of hiding it
        return setCreated({ customer: saved, warning: `Customer added, but the rewards details were not saved: ${asApiError(err).message} You can add them later in Eden Glow Rewards → Customer Coins.` });
      }
    }
    onSaved(saved);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={customer?.id ? 'Edit Customer' : 'New Customer'}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="ad-customer-form" className="ad-btn ad-btn--primary" disabled={busy}>
            {busy ? 'Saving…' : created ? 'Continue' : customer?.id ? 'Save Changes' : 'Add Customer'}
          </button>
        </>
      }
    >
      <form id="ad-customer-form" className="ad-form-grid" onSubmit={submit} noValidate>
        {error && !error.fields && <p className="ad-alert ad-alert--error ad-span-2">{error.message}</p>}
        {created && <p className="ad-alert ad-alert--info ad-span-2">{created.warning}</p>}
        <Field label="Full name" required error={fe.name} className="ad-span-2">
          {(p) => <input {...p} className="ad-input" value={form.name} onChange={set('name')} autoComplete="off" maxLength={80} />}
        </Field>
        <Field label="Phone number" required error={fe.phone}>
          {(p) => <input {...p} className="ad-input" type="tel" value={form.phone} onChange={set('phone')} placeholder="+91 XXXXX XXXXX" maxLength={16} />}
        </Field>
        <Field label="Email (optional)" error={fe.email}>
          {(p) => <input {...p} className="ad-input" type="email" value={form.email} onChange={set('email')} maxLength={120} />}
        </Field>
        <Field label="Area (optional)" hint="Neighbourhood only — no full address needed.">
          {(p) => <input {...p} className="ad-input" value={form.area} onChange={set('area')} maxLength={80} />}
        </Field>
        <Field label="Status">
          {(p) => (
            <select {...p} className="ad-select" value={form.status} onChange={set('status')}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          )}
        </Field>
        <Field label="Notes (optional)" hint="Preferences or care notes, e.g. sensitive skin." className="ad-span-2">
          {(p) => <textarea {...p} className="ad-textarea" value={form.notes} onChange={set('notes')} maxLength={1000} />}
        </Field>
        {rewards && (
          <>
            <label className="ad-switch-row ad-span-2">
              <input type="checkbox" className="ad-switch" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
              <span>The customer agrees to receive Eden Glow Rewards updates on WhatsApp</span>
            </label>
            <div className="ad-span-2">
              <span className="ad-label">Referred by (optional)</span>
              {referrer ? (
                <p>
                  <strong>{referrer.name}</strong> · {referrer.phone}{' '}
                  <button type="button" className="ad-link" onClick={() => setReferrer(null)}>
                    Change
                  </button>
                </p>
              ) : (
                <>
                  <SearchInput value={refQ} onChange={setRefQ} placeholder="Search the existing customer who referred them" />
                  <div className="ad-chips ad-mt-s">
                    {(refList.data || []).slice(0, 6).map((c) => (
                      <button key={c.id} type="button" className="ad-chip" onClick={() => setReferrer(c)}>
                        {c.name} · {c.phone}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
