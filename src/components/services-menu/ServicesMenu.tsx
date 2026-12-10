import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { bookLink } from '../../data/content.ts';
import { usePublishedServices } from '../../hooks/usePublishedServices.ts';
import { buildMenu, formatPrice, searchMenu, MENU_CATEGORIES, type Menu, type MenuCategory } from '../../lib/serviceMenu.ts';
import Img from '../ui/Img.tsx';
import Reveal from '../ui/Reveal.tsx';
import Leaf from '../ui/Leaf.tsx';
import Icon from '../ui/Icon.tsx';
import Button from '../ui/Button.tsx';
import ServiceItemCard from './ServiceItemCard.tsx';
import '../../styles/services-menu.css';

const ALL = 'all';
const PARAM = 'menu';
/** Categories given the large editorial treatment below the explorer. */
const FEATURED = ['hair-colour', 'facial-skin', 'lash-brow'];

/* Home page services menu: introduction, the ten category cards, the service explorer
   (live prices from Firestore) and three featured treatments. */
export default function ServicesMenu({ page = false }: { page?: boolean }) {
  const state = usePublishedServices();
  const services = state.status === 'ready' ? state.services : null;
  const menu: Menu = useMemo(() => buildMenu(services ?? []), [services]);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const explorer = useRef<HTMLElement>(null);
  const nav = useRef<HTMLUListElement>(null);

  // Selected category: from the URL (?menu=hair-colour) so a shared link opens the same list.
  const fromUrl = params.get(PARAM) || '';
  const firstWithItems = menu.categories.find((c) => c.items.length)?.key;
  const selected = fromUrl === ALL || menu.categories.some((c) => c.key === fromUrl) ? fromUrl : firstWithItems || ALL;

  // On phones the categories are a sideways-scrolling row: keep the chosen one in view.
  useEffect(() => {
    const list = nav.current;
    const on = list?.querySelector<HTMLElement>('.is-on');
    if (!list || !on || list.scrollWidth <= list.clientWidth) return;
    list.scrollLeft = on.offsetLeft - (list.clientWidth - on.offsetWidth) / 2;
  }, [selected, state.status]);

  const choose = (key: string, scroll: boolean) => {
    setQuery('');
    const next = new URLSearchParams(params);
    next.set(PARAM, key);
    setParams(next, { replace: true, preventScrollReset: true });
    if (scroll) explorer.current?.scrollIntoView({ block: 'start' });
  };
  const exploreLink = (key: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    choose(key, true);
  };
  const href = (key: string) => `?${PARAM}=${encodeURIComponent(key)}#service-explorer`;

  const byKey = new Map(menu.categories.map((c) => [c.key, c]));
  const cards = MENU_CATEGORIES.map((c) => byKey.get(c.key)!);

  return (
    <>
      <section className={`section sm ${page ? 'sm--page' : ''}`} id="services" aria-labelledby="sm-title">
        <div className="wrap">
          {page && (
            <nav className="crumbs sm-crumbs" aria-label="Breadcrumb">
              <ol>
                <li><Link to="/">Home</Link></li>
                <li aria-current="page">Services</li>
              </ol>
            </nav>
          )}
          <header className="sm-intro">
            <Leaf className="sm-leaf" stroke={0.8} />
            <Reveal>
              <p className="eyebrow sm-eyebrow">Our services</p>
              <Title page={page} />
            </Reveal>
            <Reveal delay={120}>
              <p className="sm-sub">Thoughtfully curated treatments for your hair, skin, nails and overall well-being.</p>
              <a className="tlink sm-all" href={href(ALL)} onClick={exploreLink(ALL)}>
                <span>Explore All Services</span>
                <Icon name="arrow" />
              </a>
            </Reveal>
          </header>

          <ul className="smc-grid" aria-label="Service categories">
            {cards.map((c, i) => (
              <Reveal as="li" key={c.key} className="smc" delay={(i % 5) * 70}>
                <a className="smc-link" href={href(c.key)} onClick={exploreLink(c.key)}>
                  <span className="smc-img">
                    <Img {...c.image} sizes="(max-width: 640px) 50vw, (max-width: 1100px) 33vw, 20vw" />
                  </span>
                  <span className="smc-body">
                    <span className="smc-name">{c.title}</span>
                    <span className="smc-blurb">{c.blurb}</span>
                    {c.fromPrice !== null && (
                      <span className="smc-price">
                        From <b>{formatPrice(c.fromPrice)}</b>
                      </span>
                    )}
                    <span className="smc-go">
                      <span>Explore<span className="smc-go-more"> Services</span></span> <Icon name="arrow" size={14} />
                    </span>
                  </span>
                </a>
              </Reveal>
            ))}
          </ul>
        </div>
      </section>

      <section className="section section--alt sme" id="service-explorer" ref={explorer} aria-labelledby="sme-title">
        <div className="wrap">
          <div className="sme-head">
            <div>
              <p className="eyebrow">Menu &amp; prices</p>
              <h2 className="sm-title sm-title--sm" id="sme-title">
                Find your <em>treatment</em>
              </h2>
            </div>
            <div className="sme-search">
              <label htmlFor="sme-q" className="visually-hidden">Search services</label>
              <Icon name="search" size={18} />
              <input
                id="sme-q"
                type="search"
                placeholder="Search treatments — e.g. balayage, gel, facial"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
                enterKeyHint="search"
              />
              {query && (
                <button type="button" className="sme-clear" onClick={() => setQuery('')} aria-label="Clear search">
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>
          </div>

          <div className="sme-body">
            <nav className="sme-nav" aria-label="Service categories">
              <ul ref={nav}>
                {[{ key: ALL, title: 'All services', n: menu.count }, ...menu.categories.map((c) => ({ key: c.key, title: c.title, n: c.items.length }))].map((c) => (
                  <li key={c.key}>
                    <button
                      type="button"
                      className={`sme-cat ${!query && selected === c.key ? 'is-on' : ''} ${c.n ? '' : 'is-empty'}`}
                      aria-pressed={!query && selected === c.key}
                      onClick={() => choose(c.key, false)}
                    >
                      <span>{c.title}</span>
                      {state.status === 'ready' && <small aria-label={`${c.n} treatments`}>{c.n}</small>}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>

            <div className="sme-list" aria-live="polite" aria-busy={state.status === 'loading'}>
              <ExplorerContent state={state} menu={menu} selected={selected} query={query} />
            </div>
          </div>
        </div>
      </section>

      {/* Featured treatments only on the /services page, not on the home page. */}
      {page && <Featured cats={FEATURED.map((k) => byKey.get(k)!).filter(Boolean)} href={href} onExplore={exploreLink} />}
    </>
  );
}

/* The page's main heading on /services, a section heading on the home page. */
function Title({ page }: { page: boolean }) {
  const Tag = page ? 'h1' : 'h2';
  return (
    <Tag className={`sm-title ${page ? 'sm-title--page' : ''}`} id="sm-title">
      Discover Your Beauty <em>Ritual</em>
    </Tag>
  );
}

function ExplorerContent({ state, menu, selected, query }: { state: ReturnType<typeof usePublishedServices>; menu: Menu; selected: string; query: string }) {
  if (state.status === 'loading') {
    return (
      <div className="sme-skeleton" aria-label="Loading services">
        {[0, 1, 2, 3].map((i) => <span key={i} />)}
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="sme-empty" role="alert">
        <p><b>The menu could not be loaded just now.</b></p>
        <p className="fine">{state.reason === 'not-configured' ? 'Online prices are not set up on this site yet.' : 'Please check your connection and try again.'} You can still send an appointment enquiry and the studio will share prices.</p>
        <div className="sme-empty-actions">
          {state.reason === 'failed' && <button type="button" className="btn btn--line btn--sm" onClick={state.retry}>Try again</button>}
          <Button to={bookLink()} size="sm">Book an Appointment</Button>
        </div>
      </div>
    );
  }

  if (query.trim()) {
    const found = searchMenu(menu, query);
    return found.length ? (
      <>
        <p className="sme-count">{found.length} {found.length === 1 ? 'treatment' : 'treatments'} for “{query.trim()}”</p>
        <div className="sme-items">{found.map((it) => <ServiceItemCard key={it.key} item={it} showCategory />)}</div>
      </>
    ) : (
      <div className="sme-empty">
        <p><b>No treatments match “{query.trim()}”.</b></p>
        <p className="fine">Try another word, or send an enquiry and the studio will advise.</p>
        <div className="sme-empty-actions"><Button to={bookLink()} size="sm">Send an Enquiry</Button></div>
      </div>
    );
  }

  const groups: MenuCategory[] = selected === ALL ? menu.categories.filter((c) => c.items.length) : menu.categories.filter((c) => c.key === selected);
  if (!groups.length || groups.every((g) => !g.items.length)) {
    const cat = groups[0];
    return (
      <div className="sme-empty">
        <p><b>{cat ? `${cat.title}: prices coming soon` : 'Our online menu is being updated'}</b></p>
        <p className="fine">These treatments are available at the studio. Send an enquiry and we will share the options and prices with you.</p>
        <div className="sme-empty-actions"><Button to={bookLink(cat?.booking)} size="sm">Enquire &amp; Book</Button></div>
      </div>
    );
  }

  return (
    <>
      {groups.map((g) => (
        <div className="sme-group" key={g.key}>
          <div className="sme-group-head">
            <h3>{g.title}</h3>
            {g.blurb && <p className="fine">{g.blurb}</p>}
          </div>
          <div className="sme-items">{g.items.map((it) => <ServiceItemCard key={it.key} item={it} />)}</div>
        </div>
      ))}
    </>
  );
}

function Featured({ cats, href, onExplore }: { cats: MenuCategory[]; href: (k: string) => string; onExplore: (k: string) => (e: MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <section className="section smf" aria-labelledby="smf-title">
      <div className="wrap">
        <div className="smf-head">
          <p className="eyebrow">Featured treatments</p>
          <h2 className="sm-title sm-title--sm" id="smf-title">
            Signature <em>rituals</em>
          </h2>
        </div>
        <div className="smf-grid">
          {cats.map((c, i) => (
            <Reveal as="article" key={c.key} className="smf-card" delay={i * 110} variant="curtain">
              <span className="smf-img">
                <Img {...c.image} sizes="(max-width: 800px) 100vw, 33vw" />
              </span>
              <div className="smf-body">
                <h3>{c.title}</h3>
                <p>{c.blurb}</p>
                {c.fromPrice !== null && <p className="smf-price">From <b>{formatPrice(c.fromPrice)}</b></p>}
                <div className="smf-actions">
                  <a className="tlink" href={href(c.key)} onClick={onExplore(c.key)}>
                    <span>View treatments</span>
                    <Icon name="arrow" />
                  </a>
                  <Button to={bookLink(c.booking)} size="sm">Book</Button>
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
