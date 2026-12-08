import { useEffect, useId, useRef, type ElementType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import AIcon, { type AIconName } from './AIcon.tsx';
import { APPT_STATUS_LABEL, PAYMENT_STATUS_LABEL, initials } from '../lib/format.ts';
import { usePagedList, type PagerState } from '../hooks.ts';
import { PAGE_SIZES, pageCount, pageRange } from '../lib/paging.ts';

interface PageHeaderProps {
  crumbs?: { label: string; to?: string }[];
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  badge?: ReactNode;
}

export function PageHeader({ crumbs = [], title, sub, actions, badge }: PageHeaderProps) {
  return (
    <header className="ad-ph">
      <div className="ad-ph-main">
        {crumbs.length > 0 && (
          <nav className="ad-crumbs" aria-label="Breadcrumb">
            <Link to="/admin/dashboard" aria-label="Dashboard">
              <AIcon name="home" size={15} />
            </Link>
            {crumbs.map((c, i) => (
              <span key={c.label}>
                <span className="ad-crumb-sep" aria-hidden="true">{i === 0 ? '›' : '/'}</span>
                {c.to ? <Link to={c.to}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}
              </span>
            ))}
          </nav>
        )}
        <div className="ad-ph-title">
          <h1>{title}</h1>
          {badge}
        </div>
        {sub && <p className="ad-ph-sub">{sub}</p>}
      </div>
      {actions && <div className="ad-ph-actions">{actions}</div>}
    </header>
  );
}

interface CardProps {
  title?: ReactNode;
  icon?: AIconName;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** false = content runs to the card edges (tables). */
  pad?: boolean;
  as?: ElementType;
}

export function Card({ title, icon, actions, children, className = '', pad = true, as: Tag = 'section' }: CardProps) {
  return (
    <Tag className={`ad-card ${pad ? '' : 'ad-card--flush'} ${className}`}>
      {(title || actions) && (
        <div className="ad-card-head">
          {title && (
            <h2 className="ad-card-title">
              {icon && (
                <span className="ad-card-ico">
                  <AIcon name={icon} size={18} />
                </span>
              )}
              {title}
            </h2>
          )}
          {actions && <div className="ad-card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  );
}

export function ViewAll({ to, children = 'View All' }: { to: string; children?: ReactNode }) {
  return (
    <Link className="ad-viewall" to={to}>
      {children} <AIcon name="arrow" size={14} />
    </Link>
  );
}

/** Percentage change, green when it is good news (`invert` for costs). */
export function Trend({ value, invert = false }: { value: number | null | undefined; invert?: boolean }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const up = value >= 0;
  const good = invert ? !up : up;
  return (
    <span className={`ad-trend ${good ? 'is-good' : 'is-bad'}`}>
      <AIcon name={up ? 'arrowUp' : 'arrowDown'} size={12} stroke={2} />
      {up ? '+' : ''}
      {Math.round(value)}%
    </span>
  );
}

interface StatCardProps {
  icon: AIconName;
  label: string;
  value: string | number;
  foot?: ReactNode;
  trend?: ReactNode;
  to?: string;
  tone?: string;
  side?: ReactNode;
}

export function StatCard({ icon, label, value, foot, trend, to, tone = 'rose', side }: StatCardProps) {
  const body = (
    <>
      <span className={`ad-stat-ico ad-tone-${tone}`}>
        <AIcon name={icon} size={24} />
      </span>
      <span className="ad-stat-body">
        <span className="ad-stat-label">{label}</span>
        <span className="ad-stat-value">{value}</span>
        {(foot || trend) && (
          <span className="ad-stat-foot">
            {foot && <span>{foot}</span>}
            {trend}
          </span>
        )}
      </span>
      {side}
      {to && (
        <span className="ad-stat-go" aria-hidden="true">
          <AIcon name="chevronRight" size={14} stroke={2} />
        </span>
      )}
    </>
  );
  return to ? (
    <Link className="ad-stat" to={to} aria-label={`${label}: ${value}`}>
      {body}
    </Link>
  ) : (
    <div className="ad-stat">{body}</div>
  );
}

const BADGE_TONE: Record<string, string> = {
  paid: 'green',
  completed: 'green',
  active: 'green',
  Payment: 'green',
  partial: 'amber',
  in_progress: 'blue',
  upcoming: 'rose',
  unpaid: 'red',
  inactive: 'red',
  cancelled: 'grey',
  no_show: 'grey',
  draft: 'grey',
  Expense: 'red',
  // Eden Glow Rewards
  rw_REQUESTED: 'amber',
  rw_RESERVED: 'blue',
  rw_APPROVED: 'rose',
  rw_REDEEMED: 'green',
  rw_REJECTED: 'red',
  rw_CANCELLED: 'grey',
  rw_EXPIRED: 'grey',
  rw_PENDING: 'amber',
  rw_SENDING: 'blue',
  rw_SENT: 'blue',
  rw_DELIVERED: 'green',
  rw_READ: 'green',
  rw_FAILED: 'red',
  rw_SKIPPED: 'grey',
  rw_CREDITED: 'green',
  rw_OPEN: 'green',
  rw_DEPLETED: 'grey',
  rw_ACTIVE: 'green',
  rw_INACTIVE: 'grey',
};
const STATUS_LABEL: Record<string, string | undefined> = { ...PAYMENT_STATUS_LABEL, ...APPT_STATUS_LABEL };

export function Badge({ status, children }: { status: string; children?: ReactNode }) {
  const label = children || STATUS_LABEL[status] || status;
  return <span className={`ad-badge ad-badge--${BADGE_TONE[status] || 'grey'}`}>{label}</span>;
}

export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  // Initials instead of photos: the admin never shows invented portraits of customers.
  const hue = [...(name || '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 5, 0);
  return (
    <span className={`ad-avatar ad-avatar--${hue}`} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

interface ModalProps {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}

export function Modal({ open, title, onClose, children, footer, wide = false }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCloseRef.current?.();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    setTimeout(() => {
      const target =
        ref.current?.querySelector<HTMLElement>('.ad-modal-body input, .ad-modal-body select, .ad-modal-body textarea') ||
        ref.current?.querySelector<HTMLElement>('input, select, textarea, button');
      target?.focus();
    }, 30);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="ad-modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`ad-modal ${wide ? 'ad-modal--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="ad-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="ad-icon-btn" onClick={onClose} aria-label="Close">
            <AIcon name="close" size={18} />
          </button>
        </div>
        <div className="ad-modal-body">{children}</div>
        {footer && <div className="ad-modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

interface ConfirmProps {
  open: boolean;
  title: ReactNode;
  text: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  busy?: boolean;
}

export function Confirm({ open, title, text, confirmLabel = 'Confirm', danger, onConfirm, onClose, busy }: ConfirmProps) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={onClose}>
            Keep it
          </button>
          <button type="button" className={`ad-btn ${danger ? 'ad-btn--danger' : 'ad-btn--primary'}`} onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="ad-muted">{text}</p>
    </Modal>
  );
}

/** Props a Field hands to its control when `children` is a function. */
export interface FieldControlProps {
  id: string;
  'aria-invalid': boolean;
  'aria-describedby': string | undefined;
}

interface FieldProps {
  label?: ReactNode;
  error?: string;
  hint?: ReactNode;
  /** A control, or a function that receives the id/aria props to spread onto it. */
  children: ReactNode | ((props: FieldControlProps) => ReactNode);
  required?: boolean;
  className?: string;
}

export function Field({ label, error, hint, children, required, className = '' }: FieldProps) {
  const id = useId();
  const child = typeof children === 'function' ? children({ id, 'aria-invalid': !!error, 'aria-describedby': error || hint ? `${id}-d` : undefined }) : children;
  return (
    <div className={`ad-field ${error ? 'has-error' : ''} ${className}`}>
      {label && (
        <label htmlFor={id}>
          {label}
          {required && <span className="ad-req"> *</span>}
        </label>
      )}
      {child}
      {(error || hint) && (
        <span id={`${id}-d`} className={error ? 'ad-field-error' : 'ad-field-hint'}>
          {error || hint}
        </span>
      )}
    </div>
  );
}

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  label?: string;
  className?: string;
}

export function SearchInput({ value, onChange, placeholder, label = 'Search', className = '' }: SearchInputProps) {
  return (
    <label className={`ad-search ${className}`}>
      <AIcon name="search" size={18} />
      <span className="visually-hidden">{label}</span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </label>
  );
}

interface PaginationProps extends PagerState {
  noun?: string;
  /** For a small list inside a card: show nothing at all until there is a second page. */
  compact?: boolean;
}

/** The one pager for every grid: range and total, rows per page, First / Previous / Next / Last. */
export function Pagination({ page, pageSize, total, onPage, onPageSize, busy, noun = 'items', compact }: PaginationProps) {
  const pages = pageCount(total, pageSize);
  const { from, to } = pageRange(page, pageSize, total);
  const fits = total <= PAGE_SIZES[0]; // one page at every size: nothing to control
  if (!total || (compact && fits)) return null;
  const button = (label: string, icon: AIconName, target: number, off: boolean) => (
    <button type="button" onClick={() => onPage(target)} disabled={busy || off} aria-label={label} title={label}>
      <AIcon name={icon} size={16} />
    </button>
  );
  return (
    <div className="ad-pager">
      <span className="ad-muted" aria-live="polite">
        Showing {from}–{to} of {total} {noun}
      </span>
      {!fits && (
        <div className="ad-pager-controls">
          <label className="ad-pager-size">
            <span>Rows</span>
            <select className="ad-select ad-select--sm" value={pageSize} disabled={busy} onChange={(e) => onPageSize(Number(e.target.value))} aria-label="Rows per page">
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <nav className="ad-pager-nav" aria-label="Pages">
            {button('First page', 'chevronsLeft', 1, page <= 1)}
            {button('Previous page', 'chevronLeft', page - 1, page <= 1)}
            <span className="ad-pager-now" aria-current="page">
              Page {page} of {pages}
            </span>
            {button('Next page', 'chevronRight', page + 1, page >= pages)}
            {button('Last page', 'chevronsRight', pages, page >= pages)}
          </nav>
        </div>
      )}
    </div>
  );
}

/** A list already loaded, shown a page at a time (for lists where a hook of the screen's own would be in the way). */
export function Paged<T>({ items, resetKey, noun, compact = true, children }: { items: T[]; resetKey?: string; noun?: string; compact?: boolean; children: (rows: T[]) => ReactNode }) {
  const { rows, pager } = usePagedList(items, resetKey);
  return (
    <>
      {children(rows)}
      <Pagination {...pager} noun={noun} compact={compact} />
    </>
  );
}

export function Empty({ icon = 'spa', title, text, action }: { icon?: AIconName; title: ReactNode; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="ad-empty">
      <AIcon name={icon} size={28} />
      <strong>{title}</strong>
      {text && <span>{text}</span>}
      {action}
    </div>
  );
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="ad-skel" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

export function ErrorNote({ error, onRetry }: { error: { message?: string } | null | undefined; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="ad-alert ad-alert--error" role="alert">
      <AIcon name="info" size={18} />
      <span>{error.message || 'Something went wrong.'}</span>
      {onRetry && (
        <button type="button" className="ad-link" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export interface SegmentOption<V extends string> {
  value: V;
  label: ReactNode;
  icon?: AIconName;
}

interface SegmentedProps<V extends string> {
  options: SegmentOption<V>[];
  value: V;
  onChange: (value: V) => void;
  label: string;
  className?: string;
}

export function Segmented<V extends string>({ options, value, onChange, label, className = '' }: SegmentedProps<V>) {
  return (
    <div className={`ad-seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button type="button" role="radio" aria-checked={value === o.value} key={o.value} className={value === o.value ? 'is-active' : ''} onClick={() => onChange(o.value)}>
          {o.icon && <AIcon name={o.icon} size={16} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}
