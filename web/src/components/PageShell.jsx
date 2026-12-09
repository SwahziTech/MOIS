import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useEmbedded } from '../lib/urlTab';
import { groupOf, atEntry, NAV, navActive, hrefOf, mayOpen } from './Sidebar';
import { useOpenTabs } from '../lib/crumbs';
import { dateText } from '../lib/format';
import { orgToday } from '../lib/inventory';
import { ArrowLeft, ChevronRight, Settings as SettingsIcon } from 'lucide-react';
import { isPhoneDevice } from '../lib/device';

/**
 * PageShell — the standard page frame (2026-10-17). No top bar: the page
 * opens with its breadcrumb ("Home › section"), then the <h1> and a
 * one-line description on the left and the page's main "+ New" action on
 * the right. The light/dark switch lives in the sidebar header.
 */
// onSettings: a small ⚙ beside the heading opens the page's own settings (2026-10-25)
// a page that shares a sidebar entry with others (Review queue, Products, Procurement, Cash flow) shows them as tabs under the heading (2026-10-30)
export default function PageShell({ title, subtitle, description, primaryAction, actions, onSettings, children }) {
  const loc = useLocation();
  const navigate = useNavigate();
  const embedded = useEmbedded();
  const { can, organization } = useAuth();
  const group = groupOf(loc);
  const siblings = (group?.group || []).filter(g => mayOpen(g, can));
  // the top menu (2026-11-10, the user): Back and "Home › section › this page" sit in its bar; each step can be clicked
  const [barEl, setBarEl] = useState(() => (document.body.classList.contains('menu-top') ? document.getElementById('tm-crumbs') : null));
  useEffect(() => {
    const check = () => setBarEl(document.body.classList.contains('menu-top') ? document.getElementById('tm-crumbs') : null);
    check();
    window.addEventListener('mois:menu-mode', check);
    return () => window.removeEventListener('mois:menu-mode', check);
  }, []);
  const section = NAV.find(sec => sec.items.some(i => navActive(i, loc)));
  const sectionItem = section?.items.find(i => (!i.perm || can(i.perm)));
  // the heading (2026-11-10, the user): the path from Home to where you are — section, page, open tab(s); each step but
  // the last can be clicked. No Back button: the browser's own back arrow goes back.
  const openTabs = useOpenTabs();
  const steps = [];
  const sec = section?.section && section.section !== 'Home' ? section.section : subtitle && subtitle !== 'Overview' ? subtitle : null;
  if (sec && sec !== title) steps.push({ label: sec, to: sectionItem ? hrefOf(sectionItem, can) : null, kind: 'section' });
  if (title && title !== 'Dashboard') steps.push({ label: title, to: loc.pathname, kind: 'page' });
  for (const t of openTabs) if (t && t !== steps[steps.length - 1]?.label) steps.push({ label: t, kind: steps.some(x => x.kind === 'page') ? 'tab' : 'page' });
  // the page's name is large; its tabs normal (2026-11-10, the user)
  const path = cls => (
    <nav className={cls} aria-label="You are here">
      <Link to="/">Home</Link>
      {steps.map((st, i) => (
        <span key={i} className="crumb-step"><ChevronRight size={14} />
          {st.kind === 'page' ? (i === steps.length - 1 || !st.to ? <strong className="crumb-page">{st.label}</strong> : <Link to={st.to} className="crumb-page">{st.label}</Link>)
            : st.to && i < steps.length - 1 ? <Link to={st.to}>{st.label}</Link> : <span className={i === steps.length - 1 ? 'crumb-here' : ''}>{st.label}</span>}
        </span>
      ))}
    </nav>
  );
  const crumbsInBar = barEl && createPortal(path('tm-crumb'), barEl);
  // the page's buttons sit on the same line as its tabs, on the right (2026-11-10, the user)
  const mainRef = useRef(null);
  useLayoutEffect(() => {
    const main = mainRef.current; if (!main) return undefined;
    let raf = 0;
    const align = () => {
      const hdr = main.querySelector(':scope > .page-header-row');
      const tabs = main.querySelector('.page-tabs.is-page, .page-group');
      if (!hdr || !tabs || hdr.contains(tabs) || getComputedStyle(hdr).display === 'none' || isPhoneDevice()) { main.classList.remove('hdr-on-tabs'); if (tabs) tabs.style.paddingRight = ''; return; }
      main.classList.add('hdr-on-tabs');
      // measured where the tabs normally sit — while they are frozen at the screen top (scrolled), their offset is the
      // frozen one, and the buttons were left floating mid-page (2026-12-09)
      const was = tabs.style.position; tabs.style.position = 'static';
      let top = 0; for (let el = tabs; el && el !== main; el = el.offsetParent) top += el.offsetTop;
      tabs.style.position = was;
      hdr.style.top = `${Math.max(0, top + (tabs.offsetHeight - hdr.offsetHeight) / 2)}px`;
      tabs.style.paddingRight = `${hdr.offsetWidth + 16}px`;
    };
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(align); };
    later();
    const mo = new MutationObserver(later); mo.observe(main, { childList: true, subtree: true });
    window.addEventListener('resize', later);
    return () => { mo.disconnect(); window.removeEventListener('resize', later); cancelAnimationFrame(raf); };
  }, [loc.pathname, loc.search]);
  // after every hook (lint 2026-11-21) — inside the secretary's dashboard (2026-11-03): no heading of its own — its buttons, then the page
  if (embedded) return (
    <div className="page-embedded">
      {(primaryAction || actions) && <div className="page-embedded-actions">{actions}{primaryAction}</div>}
      {children}
    </div>
  );
  return (
    <main ref={mainRef} className={`page-content animate-fadeIn${barEl ? ' has-top-crumbs' : ''}`}>
      {crumbsInBar}
      {/* the date at the top right of every page (2026-11-10, the user); in the top menu it is in the bar */}
      {!barEl && <div className="page-top">{path('page-path')}<span className="page-date">{dateText(orgToday(organization?.timezone))}</span></div>}
      <div className="page-header page-header-row">
        <div className="page-header-text">
          {/* the page's name is in the path above; the heading stays for screen readers (2026-11-10) */}
          <h1 className="sr-only">{title}</h1>
          {onSettings && <button type="button" className="page-settings" aria-label={`${title} settings`} title={`${title} settings`} onClick={onSettings}><SettingsIcon size={17} /> Settings</button>}
        </div>
        {(primaryAction || actions) && (
          <div className="page-primary-action">{actions}{primaryAction}</div>
        )}
      </div>
      {siblings.length > 1 && (
        <nav className="page-group" aria-label={group.label}>
          {siblings.map(g => (
            <Link key={g.to} to={g.to} className={`page-group-tab${atEntry(g, loc) ? ' is-on' : ''}`} aria-current={atEntry(g, loc) ? 'page' : undefined}>{g.label}</Link>
          ))}
        </nav>
      )}
      {children}
    </main>
  );
}
