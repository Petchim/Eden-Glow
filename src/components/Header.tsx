import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import type { NavLink as NavItem } from '../types/content.ts';
import { NAV, MAIN_NAV, BOOK_PATH, SERVICES_PATH, SERVICE_PATHS } from '../data/content.ts';
import { BUSINESS } from '../config/business.ts';
import { useBodyLock, useScrolled } from '../hooks/useUi.ts';
import Brand from './Brand.tsx';
import Button from './ui/Button.tsx';
import Icon from './ui/Icon.tsx';
import Floral from './ui/Floral.tsx';

// Loaded on first use, so the search index stays out of the initial bundle.
const SearchDialog = lazy(() => import('./SearchDialog.tsx'));
// The services menu panel (and its Firestore read) loads the first time "Menu" is pressed.
const ServicesMenuPanel = lazy(() => import('./services-menu/ServicesMenuPanel.tsx'));

export default function Header() {
  const scrolled = useScrolled(24);
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuUsed, setMenuUsed] = useState(false); // stays mounted after the first open, so closing animates
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const [indicator, setIndicator] = useState<{ x: number; w: number } | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  useBodyLock(open);
  useBodyLock(menuOpen);
  const openServicesMenu = () => {
    setOpen(false);
    setMenuUsed(true);
    setMenuOpen(true);
  };
  const closeServicesMenu = useCallback(() => {
    setMenuOpen(false);
    menuBtnRef.current?.focus({ preventScroll: true });
  }, []);

  // The fine underline glides to whichever item is hovered, and settles back on the active page.
  const indicate = useCallback((el: Element | null | undefined) => {
    const list = listRef.current;
    if (!el || !list) {
      setIndicator(null);
      return;
    }
    const a = el.getBoundingClientRect();
    const b = list.getBoundingClientRect();
    setIndicator({ x: a.left - b.left, w: a.width });
  }, []);
  const settle = useCallback(() => {
    indicate(listRef.current?.querySelector(':scope > li > .nav-link.is-active'));
  }, [indicate]);

  useLayoutEffect(() => {
    settle();
    window.addEventListener('resize', settle);
    document.fonts?.ready.then(settle);
    return () => window.removeEventListener('resize', settle);
  }, [pathname, settle]);

  // Close the menu and search whenever the route changes.
  useEffect(() => {
    setOpen(false);
    setSearching(false);
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return undefined;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const close = (returnFocus = false) => {
    setOpen(false);
    if (returnFocus) toggleRef.current?.focus();
  };

  // "Services" stays highlighted on the services menu and on each service's own page.
  const onServicePage = SERVICE_PATHS.some((p) => pathname.startsWith(p));
  const linkClass = (to: string) => ({ isActive }: { isActive: boolean }) =>
    `nav-link ${to === SERVICES_PATH ? 'nav-link--services' : ''} ${isActive || (to === SERVICES_PATH && onServicePage) ? 'is-active' : ''}`;

  return (
    <>
      <header className={`site-header ${scrolled || open ? 'is-solid' : ''}`}>
        <div className="header-deco" aria-hidden="true">
          <Floral className="header-floral header-floral--l" />
          <Floral className="header-floral header-floral--r" flip />
        </div>
        <div className="wrap header-row">
          <Brand />
          <nav className="header-nav" aria-label="Main">
            <ul ref={listRef} onMouseLeave={settle}>
              {MAIN_NAV.filter((l): l is NavItem => 'to' in l).map((l) => (
                <li key={l.to}>
                  <NavLink
                    to={l.to}
                    end={l.to === '/'}
                    className={linkClass(l.to)}
                    onMouseEnter={(e) => indicate(e.currentTarget)}
                    onFocus={(e) => indicate(e.currentTarget)}
                    onBlur={settle}
                  >
                    {l.label}
                  </NavLink>
                </li>
              ))}
              <li
                className="nav-ind"
                aria-hidden="true"
                style={indicator ? { '--x': `${indicator.x}px`, '--w': `${indicator.w}px` } : { opacity: 0 }}
              />
            </ul>
          </nav>
          <span className="header-divider" aria-hidden="true" />
          <div className="header-actions">
            <button
              ref={menuBtnRef}
              type="button"
              className="header-menu-btn"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={openServicesMenu}
            >
              <Icon name="grid" size={18} stroke={1.5} />
              <span className="header-menu-label">Menu</span>
            </button>
            <Button to={BOOK_PATH} arrow className="header-cta" aria-label="Book Appointment">
              <span className="header-cta-full">Book Appointment</span>
              <span className="header-cta-short">Book</span>
            </Button>
            <button type="button" className="icon-btn" aria-label="Search the site" aria-haspopup="dialog" onClick={() => setSearching(true)}>
              <Icon name="search" size={21} stroke={1.4} />
            </button>
            <button
              ref={toggleRef}
              type="button"
              className="burger"
              aria-label="Open menu"
              aria-expanded={open}
              aria-controls="mobile-menu"
              onClick={() => setOpen(true)}
            >
              <Icon name="menu3" size={26} stroke={1.2} />
            </button>
          </div>
        </div>
      </header>

      {menuUsed && (
        <Suspense fallback={null}>
          <ServicesMenuPanel open={menuOpen} onClose={closeServicesMenu} />
        </Suspense>
      )}

      {searching && (
        <Suspense fallback={null}>
          <SearchDialog onClose={() => setSearching(false)} />
        </Suspense>
      )}

      <div
        id="mobile-menu"
        className={`mmenu ${open ? 'is-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Site menu"
        aria-hidden={!open}
        {...(!open ? { inert: '' } : {})}
      >
        <div className="wrap mmenu-top">
          <Brand onClick={() => close()} />
          <button ref={closeRef} type="button" className="burger burger--close" aria-label="Close menu" onClick={() => close(true)}>
            <Icon name="close" size={20} stroke={1.2} />
          </button>
        </div>
        <nav className="wrap mmenu-nav" aria-label="Mobile">
          <ul>
            {NAV.map((l, i) => (
              <li key={l.to} style={{ '--i': i }}>
                <NavLink to={l.to} end={l.to === '/'} onClick={() => close()} className={({ isActive }) => (isActive ? 'is-active' : undefined)}>
                  <span>{l.label}</span>
                  <i>{String(i + 1).padStart(2, '0')}</i>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="wrap mmenu-foot">
          <button type="button" className="btn btn--line mmenu-services" onClick={openServicesMenu}>
            <Icon name="grid" size={16} stroke={1.5} /> Services Menu &amp; Prices
          </button>
          <Button to={BOOK_PATH} arrow onClick={() => close()}>Book Appointment</Button>
          <p className="fine">{BUSINESS.tagline}</p>
        </div>
      </div>
    </>
  );
}
