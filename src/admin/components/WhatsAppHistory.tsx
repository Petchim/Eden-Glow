/* Who opened WhatsApp with which message, and when. Never "sent": we cannot know that. */
import { notificationsApi } from '../api/notifications.ts';
import { useApi } from '../hooks.ts';
import { fmtDateTime } from '../lib/format.ts';
import { WA_TYPE_LABEL } from '../lib/whatsappLink.ts';

export default function WhatsAppHistory({ by, version = 0 }: { by: { relatedId: string } | { customerId: string }; version?: number }) {
  const key = 'relatedId' in by ? by.relatedId : by.customerId;
  const list = useApi(() => notificationsApi.history(by), [key, version]);
  if (list.error) return <p className="ad-muted">WhatsApp history unavailable: {list.error.message}</p>;
  if (!list.data?.length) return <p className="ad-muted">No WhatsApp messages opened yet.</p>;
  return (
    <ul className="ad-rw-list">
      {list.data.slice(0, 10).map((e) => (
        <li key={e.id}>
          <span>
            {WA_TYPE_LABEL[e.type] || e.type} · +{e.phone}
            <small className="ad-muted ad-block">WhatsApp opened · not confirmed as sent</small>
          </span>
          <span className="ad-muted ad-nowrap">{e.createdAt ? fmtDateTime(e.createdAt) : '—'}</span>
        </li>
      ))}
    </ul>
  );
}
