import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BUSINESS, hasPhone, hasWhatsApp, telLink, waLink } from '../../config/business.ts';
import { BOOK_PATH, bookLink } from '../../data/content.ts';
import { usePublishedServices } from '../../hooks/usePublishedServices.ts';
import {
  AUDIENCES, audienceFilters, audiencesOf, bookItemLink, buildMenu, formatDuration, priceLabel,
  type Audience, type MenuCategory, type MenuItem,
} from '../../lib/serviceMenu.ts';
import { CARD_IMAGES } from '../../data/images.ts';
import Brand from '../Brand.tsx';
import ServiceThumb from './ServiceThumb.tsx';
import Img from '../ui/Img.tsx';
import Leaf from '../ui/Leaf.tsx';
import Icon from '../ui/Icon.tsx';
import '../../styles/services-panel.css';

/* =====================================================================
   SERVICES MENU PANEL — opened from the "Menu" button in the header
   ---------------------------------------------------------------------
   A large panel over the right of the page (the page stays visible on
   the left; a phone gets the whole screen). Categories on the left,
   the chosen category's treatments on the right, all from the services
   published in the admin. Public: no sign-in of any kind.
   ===================================================================== */

/* Fine line icons for the studio categories (24×24, stroke). */
const CAT_ICONS: Record<string, ReactNode> = {
  'haircuts-styling': (
    <>
      <circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" />
      <path d="M8.6 7.6L20 18M8.6 16.4L20 6M13 12h.01" />
    </>
  ),
  'hair-colour': (
    <>
      <path d="M14.5 3.5l6 6-8.8 8.8a2 2 0 0 1-1.4.6H7l-2.5 2.5L3 19.9l2.5-2.5v-3.3a2 2 0 0 1 .6-1.4z" />
      <path d="M11 7l6 6" />
    </>
  ),
  'hair-treatments': (
    <>
      <path d="M9 2.5h6M10 2.5v3h4v-3M8.5 8.5A2.5 2.5 0 0 1 11 6h2a2.5 2.5 0 0 1 2.5 2.5V20a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 8.5 20z" />
      <path d="M8.5 12h7M8.5 16h7" />
    </>
  ),
  'hair-spa': (
    <>
      <path d="M12 21c-4.5 0-8-3-8-7 2.5 0 5 1 8 4 3-3 5.5-4 8-4 0 4-3.5 7-8 7z" />
      <path d="M12 18c-1.8-1.9-2.5-4.2-2.5-6.2 0-2.3 1-4.5 2.5-6.3 1.5 1.8 2.5 4 2.5 6.3 0 2-.7 4.3-2.5 6.2z" />
    </>
  ),
  'facial-skin': (
    <>
      <path d="M12 2.5c4.2 0 7.5 3.6 7.5 8.3 0 5.5-3.6 10.7-7.5 10.7S4.5 16.3 4.5 10.8c0-4.7 3.3-8.3 7.5-8.3z" />
      <path d="M8.8 10.5h1.4M13.8 10.5h1.4M10 15.5c1.2 1 2.8 1 4 0" />
    </>
  ),
  detan: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
    </>
  ),
  waxing: (
    <>
      <path d="M13.5 3.5l7 7-6.5 6.5H8.5V11.5z" />
      <path d="M8.5 17L3.5 21.5M11 9l4 4" />
    </>
  ),
  'lash-brow': (
    <>
      <path d="M2.5 12.5S6 7 12 7s9.5 5.5 9.5 5.5S18 18 12 18s-9.5-5.5-9.5-5.5z" />
      <circle cx="12" cy="12.5" r="2.6" />
      <path d="M5 8.3L3.6 6.6M8.4 6.3L7.7 4.3M12 5.8V3.7M15.6 6.3l.7-2M19 8.3l1.4-1.7" />
    </>
  ),
  'nail-extensions': (
    <>
      <path d="M8 21.5V9a4 4 0 0 1 8 0v12.5" />
      <path d="M9.8 9.4c0-1.4 1-2.4 2.2-2.4s2.2 1 2.2 2.4V13H9.8z" />
    </>
  ),
  'pedicure-manicure': (
    <>
      <path d="M7 21.5c-1.8 0-3-1.3-3-3.1 0-1.4.6-2.6.9-4.1L6.5 6a2.4 2.4 0 0 1 4.7 1L10 13.5c2.6 0 5.5 0 7.6.8 1.7.6 2.4 1.9 2.4 3.3 0 2.3-2 3.9-4.5 3.9z" />
      <circle cx="15" cy="9" r="1.2" /><circle cx="18" cy="10.5" r="1" />
    </>
  ),
};
const FALLBACK_ICON = (
  <>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />
  </>
);

function CatIcon({ k }: { k: string }) {
  return (
    <svg className="smp-cat-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {CAT_ICONS[k] ?? FALLBACK_ICON}
    </svg>
  );
}


export default function ServicesMenuPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const state = usePublishedServices();
  const services = state.status === 'ready' ? state.services : null;
  const menu = useMemo(() => buildMenu(services ?? []), [services]);
  const [picked, setPicked] = useState('');
  const [audience, setAudience] = useState<Audience | 'all'>('all');
  const [shown, setShown] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  // Slide in on the frame after mounting (so the very first open animates too).
  useEffect(() => {
    if (!open) {
      setShown(false);
      return undefined;
    }
    const f = requestAnimationFrame(() => setShown(true));
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(f);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  // Open on the first category that has treatments (the first studio category while none do).
  const firstWithItems = menu.categories.find((c) => c.items.length)?.key;
  const selected = menu.categories.find((c) => c.key === picked) ?? menu.categories.find((c) => c.key === firstWithItems) ?? menu.categories[0];

  // On phones the categories are a sideways row: keep the chosen one in view.
  const catsRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = catsRef.current;
    const on = list?.querySelector<HTMLElement>('.is-on');
    if (!list || !on || list.scrollWidth <= list.clientWidth) return;
    list.scrollTo({ left: on.offsetLeft - (list.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
  }, [selected?.key, shown]);

  const choose = (key: string) => {
    setPicked(key);
    setAudience('all');
    bodyRef.current?.scrollTo({ top: 0 });
  };

  // Book Now: close the panel, then open the booking form with the treatment chosen.
  const book = (to: string) => {
    onClose();
    navigate(to);
  };

  return (
    <div className={`smp ${shown ? 'is-open' : ''}`} aria-hidden={!open} {...(!open ? { inert: '' } : {})}>
      <div className="smp-scrim" onClick={onClose} aria-hidden="true" />
      <div className="smp-panel" role="dialog" aria-modal="true" aria-labelledby="smp-title">
        <div className="smp-top">
          <Brand onClick={onClose} />
          <div className="smp-contact">
            {hasPhone() && (
              <a className="smp-phone" href={telLink()}>
                <span className="smp-phone-ico"><Icon name="phone" size={17} stroke={1.4} /></span>
                <span>{BUSINESS.phoneDisplay || BUSINESS.phone}</span>
              </a>
            )}
            {hasWhatsApp() && (
              <a className="smp-wa" href={waLink('Hello Eden Glow Studio, I would like to know more about your services.')} target="_blank" rel="noopener noreferrer" aria-label="Chat on WhatsApp">
                <Icon name="whatsapp" size={20} stroke={1.4} />
              </a>
            )}
            <button ref={closeRef} type="button" className="smp-close" aria-label="Close services menu" onClick={onClose}>
              <Icon name="close" size={18} stroke={1.6} />
            </button>
          </div>
        </div>

        <div className="smp-scroll" ref={bodyRef}>
          <div className="smp-head">
            <h2 className="smp-title" id="smp-title">Our Services <em>Menu</em></h2>
            <p className="smp-sub">Explore our complete range of premium beauty services.</p>
          </div>

          <div className="smp-body">
            <aside className="smp-side">
              <nav className="smp-cats" aria-label="Service categories">
                <ul ref={catsRef}>
                  {menu.categories.map((c) => (
                    <li key={c.key}>
                      <button type="button" className={`smp-cat ${c.key === selected?.key ? 'is-on' : ''}`} aria-pressed={c.key === selected?.key} onClick={() => choose(c.key)}>
                        <CatIcon k={c.key} />
                        <span className="smp-cat-name">{c.title}</span>
                        <svg className="smp-cat-go" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
              <div className="smp-promo">
                <span className="smp-promo-img"><Img {...CARD_IMAGES.makeup} sizes="220px" /></span>
                <p className="smp-promo-title">Book Your<br />Appointment Today</p>
                <button type="button" className="smp-btn smp-btn--pill" onClick={() => book(BOOK_PATH)}>
                  Book Now <Icon name="arrow" size={14} />
                </button>
              </div>
            </aside>

            <section className="smp-main" aria-live="polite" aria-busy={state.status === 'loading'}>
              {selected && <Banner cat={selected} />}
              <Treatments state={state} cat={selected} audience={audience} setAudience={setAudience} book={book} />
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function Banner({ cat }: { cat: MenuCategory }) {
  return (
    <div className="smp-banner">
      <Leaf className="smp-banner-leaf" stroke={0.9} />
      <div className="smp-banner-text">
        <h3>{cat.title}</h3>
        {cat.blurb && <p>{cat.blurb}</p>}
      </div>
      <span className="smp-banner-img"><Img {...cat.image} sizes="(max-width: 760px) 40vw, 260px" /></span>
    </div>
  );
}

function Treatments({ state, cat, audience, setAudience, book }: {
  state: ReturnType<typeof usePublishedServices>;
  cat: MenuCategory | undefined;
  audience: Audience | 'all';
  setAudience: (a: Audience | 'all') => void;
  book: (to: string) => void;
}) {
  if (state.status === 'loading') {
    return <div className="smp-skeleton" aria-label="Loading services">{[0, 1, 2, 3].map((i) => <span key={i} />)}</div>;
  }
  if (state.status === 'error') {
    return (
      <div className="smp-empty" role="alert">
        <p><b>The menu could not be loaded just now.</b></p>
        <p>{state.reason === 'not-configured' ? 'Online prices are not set up on this site yet.' : 'Please check your connection and try again.'} You can still send an appointment enquiry and the studio will share prices.</p>
        <div className="smp-empty-actions">
          {state.reason === 'failed' && <button type="button" className="smp-btn smp-btn--line" onClick={state.retry}>Try again</button>}
          <button type="button" className="smp-btn" onClick={() => book(bookLink())}>Book an Appointment</button>
        </div>
      </div>
    );
  }
  if (!cat || !cat.items.length) {
    return (
      <div className="smp-empty">
        <p><b>Prices coming soon</b></p>
        <p>{cat ? `${cat.title} treatments are available at the studio.` : 'Our online menu is being updated.'} Send an enquiry and we will share the options and prices with you.</p>
        <div className="smp-empty-actions">
          <button type="button" className="smp-btn" onClick={() => book(bookLink(cat?.booking))}>Enquire &amp; Book</button>
        </div>
      </div>
    );
  }

  const filters = audienceFilters(cat.items);
  const active = filters.includes(audience as Audience) ? audience : 'all';
  const items = active === 'all' ? cat.items : cat.items.filter((it) => audiencesOf(it).includes(active as Audience));

  return (
    <>
      {filters.length > 0 && (
        <div className="smp-filters" role="group" aria-label="Show treatments for">
          {[{ key: 'all' as const, label: 'All Services' }, ...AUDIENCES.filter((a) => filters.includes(a.key))].map((f) => (
            <button key={f.key} type="button" className={`smp-chip ${active === f.key ? 'is-on' : ''}`} aria-pressed={active === f.key} onClick={() => setAudience(f.key)}>
              {f.label}
            </button>
          ))}
        </div>
      )}
      <ul className="smp-list">
        {items.map((it) => (
          <li key={it.key}><Row item={it} book={book} /></li>
        ))}
      </ul>
    </>
  );
}

/* One treatment: photo, name, options, duration, price and Book Now (horizontal card). */
function Row({ item, book }: { item: MenuItem; book: (to: string) => void }) {
  const [chosenId, setChosenId] = useState(item.variants[0].id);
  const chosen = item.variants.find((v) => v.id === chosenId) ?? item.variants[0];
  const many = item.variants.length > 1;
  const group = useId();
  const duration = formatDuration(chosen.durationMin);

  return (
    <article className="smp-row" aria-labelledby={`${group}-n`}>
      <span className="smp-thumb">
        <ServiceThumb src={item.image} fallback={item.categoryImage} sizes="104px" />
      </span>
      <div className="smp-info">
        <h4 className="smp-name" id={`${group}-n`}>{item.name}</h4>
        {many ? (
          <div className="smp-opts" role="radiogroup" aria-label={`Options for ${item.name}`}>
            {item.variants.map((v) => (
              <button key={v.id} type="button" role="radio" aria-checked={v.id === chosen.id} className={`smp-opt ${v.id === chosen.id ? 'is-on' : ''}`} onClick={() => setChosenId(v.id)}>
                {v.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <span className="smp-dur">
        {duration && (
          <>
            <Icon name="clock" size={15} stroke={1.4} />
            {duration}
          </>
        )}
      </span>
      <span className="smp-price">{chosen.price === null ? <small>On consultation</small> : priceLabel(chosen.price, chosen.priceFrom)}</span>
      <Link
        className="smp-btn smp-book"
        to={bookItemLink(item.categoryTitle, chosen.id)}
        aria-label={`Book ${chosen.name}`}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          book(bookItemLink(item.categoryTitle, chosen.id));
        }}
      >
        Book Now
      </Link>
    </article>
  );
}
