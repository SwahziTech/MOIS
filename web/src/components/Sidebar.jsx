import {
  LayoutDashboard, Package, Layers, DollarSign,
  Building2, Users, Settings, LogOut, LayoutGrid, Flag, Boxes, ArrowLeftRight, ShoppingCart, Factory, BookOpen,
  Calculator, Receipt, Contact, Wallet, HardHat, FileText, BarChart3, Landmark, CalendarClock, CalendarCheck, Files, ScrollText, FolderOpen, Printer,
  ClipboardList, Banknote,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { dateText } from '../lib/format';
import { orgToday } from '../lib/inventory';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import { useBranch } from '../hooks/useBranch';
import { roleLabel as labelOf } from '../lib/manageUsers';
import ThemeToggle from './ThemeToggle';
import AlertsBell from './AlertsBell';
import { primaryRole, resolveMenu } from '../lib/menu';
import { ChevronLeft, ChevronRight, Menu, ChevronDown, PanelLeft, PanelTop, Eye, Undo2 } from 'lucide-react';
import { ViewAsModal } from './ViewAs';
import { PHONE_MQ } from '../lib/device';

/*
 * The sidebar, 2026-10-30: 9 sections of up to 3 pages (the agreed layout).
 * An entry with `group` stands for several pages shown as tabs under the
 * page heading (PageShell); an entry with `tabs` opens one page on those of
 * its tabs (?tab=); `perms` = shown to anyone holding one of them.
 */
export const NAV = [
  {
    section: 'Home',
    items: [
      { label: 'Dashboard',     to: '/',          icon: LayoutDashboard },
      // the day's report, written from MOIS or a written one checked against it (1f)
      { label: 'Daily report',  to: '/daily-report', icon: FileText, perm: 'production.view' },
      // changes waiting for an admin (033) and flags to review (yield band)
      { label: 'Review queue',  to: '/approvals', icon: Flag, badge: 'approvals', group: [
        { label: 'Approvals', to: '/approvals', perm: 'inventory.view' },
        { label: 'Reviews',   to: '/review',    perm: 'products.view' },
      ] },
    ],
  },
  // menus redesigned (2026-11-16, the user): Master Data = Products (Pricing inside) · Materials · Docs;
  // Inventory and Procurement each their own menu
  {
    section: 'Master Data',
    items: [
      { label: 'Products',      to: '/products',  icon: Package, group: [
        { label: 'Products',      to: '/products',   perm: 'products.view' },
        { label: 'Categories',    to: '/categories', perm: 'products.view' },
        { label: 'Colours',       to: '/colours',    perm: 'products.view' },
        { label: 'Recipe / BOM',  to: '/recipes',    perm: 'products.view' },
        { label: 'Pricing',       to: '/pricing',    perm: 'products.view' },
      ] },
      { label: 'Materials',     to: '/materials', icon: Layers,     perm: 'materials.view' },
      // everything the Document Center had: find and print documents, reports, A4 lists
      { label: 'Docs',          to: '/documents', icon: FolderOpen, group: [
        { label: 'Documents',   to: '/documents',   perms: ['sales.view', 'procurement.view', 'staff.view'] },
        { label: 'Reports',     to: '/reports',     perm: 'products.manage' },
        { label: 'Print lists', to: '/print-lists', perms: ['inventory.view', 'products.view', 'staff.view', 'procurement.view'] },
      ] },
    ],
  },
  {
    section: 'Inventory',
    items: [
      { label: 'Stock',         to: '/stock',     icon: Boxes,          perm: 'inventory.view' },
      { label: 'Movements',     to: '/movements', icon: ArrowLeftRight, perm: 'inventory.view' },
    ],
  },
  {
    section: 'Procurement',
    items: [
      // one Procurement page, tabs All · Purchases · Expenses · Suppliers; each entry opens its own tab
      { label: 'Purchases',     to: '/purchases', icon: ShoppingCart,  perm: 'procurement.view' },
      // electricity, salaries & wages, other
      { label: 'Expenses',      to: '/expenses',  icon: Banknote,      perm: 'procurement.view' },
      // only what is still to buy; bought ones move to Purchases / Expenses
      { label: 'Orders',        to: '/orders',    icon: ClipboardList, perm: 'procurement.view' },
    ],
  },
  {
    section: 'Production',
    items: [
      // batches, curing and quality release (migration 042)
      { label: 'Production',    to: '/production', icon: Factory,       perm: 'production.view' },
      // every confirmed production day, by period and stage (2026-10-21)
      { label: 'Job Costing',   to: '/production/ledger', icon: BookOpen, group: [
        { label: 'Production ledger', to: '/production/ledger',       perm: 'production.view' },
        { label: 'Material variance', to: '/production?tab=variance', perm: 'production.view' },
      ] },
      { label: 'Planner',       to: '/production?tab=planner', tabs: ['planner'], icon: CalendarClock, perm: 'production.view' },
    ],
  },
  {
    section: 'Sales',
    items: [
      // quotations → orders → invoices, payments; customers (1e, migration 064)
      { label: 'Sales',         to: '/sales', icon: Receipt, perm: 'sales.view' },
      { label: 'Customers',     to: '/customers', icon: Contact, perm: 'sales.view' },
      { label: 'Invoices',      to: '/sales?tab=list', tabs: ['list'], icon: Files, perm: 'sales.view' },
    ],
  },
  {
    section: 'Finance & Accounting',
    items: [
      // cost, price without VAT, margin, finished stock at cost (1e, migration 058) — managers
      { label: 'Costing',       to: '/costing', icon: Calculator, perm: 'products.manage' },
      // the branch's weekly cash (078); money in and out by week and month, by account (094)
      { label: 'Cash flow',     to: '/cash-flow', icon: Landmark, group: [
        { label: 'Weekly',    to: '/weekly-cash', perm: 'cash.request' },
        { label: 'Monthly',   to: '/cash-flow?tab=monthly', perm: 'finance.view' },
        { label: 'Cash flow', to: '/cash-flow',   perm: 'finance.view' },
      ] },
      // profit & loss, balance sheet, account statements, who owes whom (2026-10-30)
      { label: 'Statements',    to: '/statements', icon: ScrollText, perm: 'finance.view' },
    ],
  },
  {
    section: 'HR',
    items: [
      // employees and casual labourers, attendance, pay (Staff (HR), 071/086–091) — one page, three entries
      { label: 'Personnel',     to: '/staff', tabs: ['', 'employed', 'casual', 'teams'], icon: HardHat, perm: 'staff.view' },
      { label: 'Attendance',    to: '/staff?tab=attendance', tabs: ['attendance', 'attcasual'], icon: CalendarCheck, perm: 'staff.view' },
      { label: 'Payroll',       to: '/staff?tab=pay', tabs: ['pay', 'paycasual', 'advances', 'returns'], icon: Wallet, perm: 'staff.view' },
    ],
  },
  {
    section: 'Organization',
    items: [
      { label: 'Branches',      to: '/branches',  icon: Building2,  perm: 'branches.manage' },
      { label: 'Users',         to: '/users',     icon: Users,      perm: 'users.invite'    },
      { label: 'Settings',      to: '/settings',  icon: Settings },
    ],
  },
];

const NAV_ITEMS = NAV.flatMap(s => s.items);
const pathOf = to => to.split('?')[0];
const tabIn = to => new URLSearchParams(to.split('?')[1] || '').get('tab');
// the tabs of a page that belong to another entry (Planner, Invoices, Material variance, Attendance, Payroll)
const CLAIMS = NAV_ITEMS.flatMap(i => (i.group
  ? i.group.filter(g => tabIn(g.to)).map(g => ({ owner: g, path: pathOf(g.to), tabs: [tabIn(g.to)] }))
  : i.tabs ? [{ owner: i, path: pathOf(i.to), tabs: i.tabs }] : []));
const curTab = loc => new URLSearchParams(loc.search).get('tab') || '';
/** is `to` (an entry, or a page of a group) the page open now */
export function atEntry(entry, loc) {
  const path = pathOf(entry.to);
  if (loc.pathname !== path) return false;
  const cur = curTab(loc);
  const mine = CLAIMS.find(c => c.owner === entry);
  if (mine) return mine.tabs.includes(cur);
  return !CLAIMS.some(c => c.path === path && c.tabs.includes(cur));
}
/** may this person open the entry (any page of a group) */
// one entry: perm, or perms (any one of them) — group entries too (Docs, 2026-11-16)
export const mayOpen = (g, can) => (g.perms ? g.perms.some(p => can(p)) : !g.perm || can(g.perm));
export const canSee = (item, can) => (item.group ? item.group.some(g => mayOpen(g, can)) : mayOpen(item, can));
/** where the entry goes: a group's first page this person may open */
export const hrefOf = (item, can) => (item.group ? (item.group.find(g => mayOpen(g, can))?.to ?? item.to) : item.to);
/** is the entry the page open now (a group's pages; a page's tabs split between entries) */
export const navActive = (item, loc) => (item.group ? item.group.some(g => atEntry(g, loc)) : atEntry(item, loc));
/** the group the open page belongs to, for the tabs under its heading */
export const groupOf = loc => NAV_ITEMS.find(i => i.group?.some(g => atEntry(g, loc))) ?? null;

export default function Sidebar() {
  const { profile, session, organization, userRoles, can, signOut, isPlatform, viewingAs, endViewAs } = useAuth();
  // the SwahziTech login: work as a role (150)
  const [viewAsOpen, setViewAsOpen] = useState(false);
  const viewAsItem = cls => isPlatform && (viewingAs
    ? <button type="button" className={cls} onClick={() => endViewAs().catch(() => {})}><Undo2 size={15} /><span>Back to Technical admin</span></button>
    : <button type="button" className={cls} onClick={() => setViewAsOpen(true)}><Eye size={15} /><span>View as…</span></button>);
  const viewAsModal = viewAsOpen && <ViewAsModal onClose={() => setViewAsOpen(false)} />;
  const { branchId, setBranchId, branches, allowAll } = useBranch();
  const navigate = useNavigate();
  const location = useLocation();
  const pending = usePendingApprovals(branchId, location.pathname, !!session);
  // Hidden to icons until pointed at (2026-10-20); on touch screens the logo opens it, and it closes on navigating
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [location.pathname, location.search]);
  // on a phone the menu slides in from a top bar (2026-10-30)
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_MQ).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const on = e => setPhone(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  // a top menu bar (2026-11-10, the user — a test, Technical admin only, kept on this device): sections across the top,
  // their pages dropping down on hover; phones keep their menu
  // the top menu is everyone's standard on a computer (2026-11-10, the user: 'apply these view changes to all roles');
  // anyone can still switch to the side menu on their device
  const mayTop = true;
  const [mode, setModeRaw] = useState(() => { try { return localStorage.getItem('mois.menuMode') || 'top'; } catch { return 'top'; } });
  // switching to the top menu while scrolled down left no menu on screen (it hides on scroll) — start at the top, bar showing (2026-12-16 fix)
  const setMode = m => { setModeRaw(m); try { localStorage.setItem('mois.menuMode', m); } catch { /* storage off */ } if (m === 'top') { window.scrollTo(0, 0); setPeek(true); } };
  const top = mayTop && !phone && mode === 'top';
  useEffect(() => {
    document.body.classList.toggle('menu-top', top);
    window.dispatchEvent(new Event('mois:menu-mode'));
    return () => { document.body.classList.remove('menu-top'); window.dispatchEvent(new Event('mois:menu-mode')); };
  }, [top]);
  // the Organization pages live under the person's icon in the top menu (2026-11-10, the user)
  const isOrg = sec => sec.items.some(i => i.to === '/settings' || i.to === '/users' || i.to === '/branches');
  const ORG_ORDER = ['/branches', '/users', '/settings'];
  const orgRank = i => { const k = ORG_ORDER.indexOf(i.to); return k < 0 ? 99 : k; };
  const [hover, setHover] = useState(null);
  const [userOpen, setUserOpen] = useState(false);
  // the top menu hides once you scroll into the work (frozen tabs and headers move up to the screen top) and comes
  // back when the pointer touches the top edge or you scroll to the top (2026-11-10, the user — like the side menu)
  const [barHidden, setBarHidden] = useState(false);
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    if (!top) { document.body.classList.remove('menu-top-hidden'); return undefined; }
    // scrolling on hides it again, and so does the pointer leaving the menu (2026-11-11, the user: it stayed out)
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      setBarHidden(y > 60);
      if (y > lastY + 4) setPeek(false);
      lastY = y;
    };
    // a menu dropped from the bar keeps it out: the initials menu reaches far below 170 px (2026-12-17, the user: it vanished)
    const onMove = e => { if (e.clientY < 10) setPeek(true); else if (e.clientY > 170 && !document.querySelector('.tm-bar .tm-drop')) setPeek(false); };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('mousemove', onMove); };
  }, [top]);
  useEffect(() => { document.body.classList.toggle('menu-top-hidden', top && barHidden && !peek); }, [top, barHidden, peek]);
  useEffect(() => { setUserOpen(false); }, [location.pathname]);
  useEffect(() => { setHover(null); }, [location.pathname, location.search]);

  const fullName =
    [profile?.first_name, profile?.last_name].filter(Boolean).join(' ') ||
    session?.user?.email?.split('@')[0] ||
    'User';

  const initials = fullName
    .split(/\s+/)
    .map(w => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const roleLabel = [...new Set(userRoles.map(ur => ur.role?.name).filter(Boolean))]
    .map(labelOf)
    .join(', ');

  // the layout for this person's role (098), else the current sidebar; only the pages they may open
  const [layouts, setLayouts] = useState({});
  useEffect(() => {
    if (!session) return;
    supabase.from('menu_layouts').select('role_name, layout').then(({ data, error }) => {
      if (!error) setLayouts(Object.fromEntries((data || []).map(x => [x.role_name, x.layout])));
    });
    const reload = () => supabase.from('menu_layouts').select('role_name, layout').then(({ data, error }) => {
      if (!error) setLayouts(Object.fromEntries((data || []).map(x => [x.role_name, x.layout])));
    });
    window.addEventListener('mois:menu-changed', reload);
    return () => window.removeEventListener('mois:menu-changed', reload);
  }, [session]);
  const role = primaryRole(userRoles);
  const sections = resolveMenu(NAV, layouts[role])
    .map(section => ({ ...section, items: section.items.filter(item => canSee(item, can)) }))
    .filter(section => section.items.length > 0);
  const orgItems = sections.filter(isOrg).flatMap(sec => sec.items).sort((a, b) => orgRank(a) - orgRank(b));
  // a folded section opens on a click (and when one of its pages is open)
  const [unfolded, setUnfolded] = useState({});
  const isOpen = sec => !sec.folded || unfolded[sec.title] || sec.items.some(i => navActive(i, location));

  async function handleSignOut() {
    await signOut();
    navigate('/login');
  }

  // the installed app has no browser bar, so a small Back of its own (2026-12-19, the user) — computer only
  const backBtn = !phone && (
    <button type="button" className="tm-back" title="Back" aria-label="Back" disabled={!(window.history.state?.idx > 0)} onClick={() => navigate(-1)}><ChevronLeft size={16} /></button>
  );

  if (top) return (
    <header className="tm-bar" onMouseLeave={() => setPeek(false)}>
      <div className="tm-brand">
        {backBtn}
        <span className="sidebar-logo-mark" aria-hidden="true"><LayoutGrid size={15} strokeWidth={2.2} /></span>
        <span className="tm-org truncate" title={organization?.legal_name || organization?.name}>{organization?.name || 'Organization'}</span>
        {branches.length > 0 && (
          <select className="form-input tm-branch" aria-label="Branch" value={branchId} disabled={!allowAll && branches.length === 1} onChange={e => setBranchId(e.target.value)}>
            {allowAll && <option value="">All branches</option>}
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {/* where you are (the page puts its Back and breadcrumb here) */}
        <div id="tm-crumbs" className="tm-crumbs" />
        <span className="tm-right">
          <span className="tm-date">{dateText(orgToday(organization?.timezone))}</span>
          <AlertsBell /><ThemeToggle />
          <button type="button" className="icon-btn" title="Side menu" aria-label="Back to the side menu" onClick={() => setMode('side')}><PanelLeft size={16} /></button>
          <div className={`tm-item tm-user${hover === 'user' ? ' is-open' : ''}`} onMouseEnter={() => setHover('user')} onMouseLeave={() => setHover(h => (h === 'user' ? null : h))}>
            <button type="button" className="sidebar-avatar tm-avatar" aria-haspopup="true" aria-expanded={hover === 'user'} title={fullName} onClick={() => setHover(h => (h === 'user' ? null : 'user'))}>{initials}</button>
            {hover === 'user' && (
              <div className="tm-drop" role="menu">
                <div className="tm-who"><strong>{fullName}</strong>{roleLabel && <span className="pl-help">{roleLabel}</span>}</div>
                {viewAsItem('tm-link')}
                {orgItems.map(item => (
                  <Link key={item.to} role="menuitem" to={hrefOf(item, can)} className={`tm-link${navActive(item, location) ? ' active' : ''}`}>
                    <item.icon size={15} strokeWidth={1.8} /><span>{item.label}</span>
                  </Link>
                ))}
                <button type="button" className="tm-link tm-signout" onClick={handleSignOut}><LogOut size={15} /><span>Sign out</span></button>
              </div>
            )}
          </div>
        </span>
      </div>
      <nav className="tm-nav" aria-label="Main navigation">
        {sections.filter(sec => !isOrg(sec)).map((section, si) => {
          const Icon = section.items[0]?.icon;
          const name = section.title || section.items[0]?.label;
          const here = section.items.some(i => navActive(i, location));
          const k = `${section.title}|${si}`;
          return (
            <div key={k} className={`tm-item${here ? ' is-here' : ''}${hover === k ? ' is-open' : ''}`} onMouseEnter={() => setHover(k)} onMouseLeave={() => setHover(h => (h === k ? null : h))}>
              <button type="button" className="tm-btn" title={name} aria-haspopup="true" aria-expanded={hover === k} onClick={() => setHover(h => (h === k ? null : k))}>
                {Icon && <Icon size={20} strokeWidth={1.7} />}<span className="tm-lbl"><em>{name}</em>{section.items.length > 1 && <ChevronDown size={11} />}</span>
                {section.items.some(i => i.badge === 'approvals') && pending > 0 && <b className="sidebar-badge">{pending > 99 ? '99+' : pending}</b>}
              </button>
              {hover === k && (
                <div className="tm-drop" role="menu">
                  {section.items.map(item => (
                    <Link key={item.to} role="menuitem" to={hrefOf(item, can)} className={`tm-link${navActive(item, location) ? ' active' : ''}`}>
                      <item.icon size={15} strokeWidth={1.8} /><span>{item.label}</span>
                      {item.badge === 'approvals' && pending > 0 && <b className="sidebar-badge">{pending > 99 ? '99+' : pending}</b>}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
      {viewAsModal}
    </header>
  );

  return (
    <>
    {phone && (
      <header className="m-topbar">
        <button type="button" className="m-topbar-menu" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu size={20} />
          {pending > 0 && <b className="sidebar-badge">{pending > 99 ? '99+' : pending}</b>}
        </button>
        <span className="m-topbar-name truncate">{organization?.name || 'MOIS'}</span>
        <AlertsBell />
      </header>
    )}
    {phone && open && <button type="button" className="m-backdrop" aria-label="Close menu" onClick={() => setOpen(false)} />}
    <aside className={`sidebar${open ? ' is-open' : ''}`} onMouseLeave={() => { if (!phone) setOpen(false); }}>
      {/* Logo / Org header */}
      <div className="sidebar-logo">
        {backBtn}
        <button type="button" className="sidebar-logo-mark" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <LayoutGrid size={15} strokeWidth={2.2} />
        </button>
        <div className="sidebar-logo-text">
          <span className="sidebar-org-name" title={organization?.legal_name || organization?.name}>
            {organization?.name || 'Organization'}
          </span>
          <span className="sidebar-system-label">MOIS Platform</span>
        </div>
        {/* light / dark mode — every page used to carry it in a top bar */}
        <div className="sidebar-logo-toggle">{!phone && <AlertsBell />}<ThemeToggle /></div>
      </div>

      {/* Branch the screens are looking at */}
      {branches.length > 0 && (
        <div className="sidebar-branch">
          <label className="sidebar-section-label" htmlFor="sidebar-branch">Branch</label>
          <select id="sidebar-branch" className="form-input sidebar-branch-select" value={branchId}
            disabled={!allowAll && branches.length === 1} onChange={e => setBranchId(e.target.value)}>
            {allowAll && <option value="">All branches</option>}
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      )}

      {/* Navigation */}
      <nav className="sidebar-nav" aria-label="Main navigation">
        {/* Organization lives under the person (2026-11-10, the user) */}
        {sections.filter(sec => !isOrg(sec)).map((section, si) => (
          <div key={`${section.title}|${si}`} className="sidebar-section">
            {section.title && (section.folded
              ? <button type="button" className="sidebar-section-label sidebar-fold" aria-expanded={isOpen(section)} onClick={() => setUnfolded(u => ({ ...u, [section.title]: !isOpen(section) }))}>
                  <ChevronRight size={12} className={isOpen(section) ? 'is-open' : ''} />{section.title}</button>
              : <div className="sidebar-section-label">{section.title}</div>)}
            {isOpen(section) && section.items.map(item => (
              <Link
                key={item.to}
                id={`nav-${item.to === '/' ? 'dashboard' : item.to.slice(1).replace(/[^a-z0-9]+/gi, '-')}`}
                to={hrefOf(item, can)}
                title={item.label}
                aria-current={navActive(item, location) ? 'page' : undefined}
                className={`sidebar-item${navActive(item, location) ? ' active' : ''}`}
              >
                <item.icon size={16} strokeWidth={1.8} />
                <span>{item.label}</span>
                {item.badge === 'approvals' && pending > 0 && (
                  <b className="sidebar-badge" aria-label={`${pending} pending`}>{pending > 99 ? '99+' : pending}</b>
                )}
              </Link>
            ))}
          </div>
        ))}
      </nav>

      {/* User footer */}
      <div className="sidebar-footer">
        {/* everything under the person's icon (2026-12-01, the user): View as…, Branches, Users, Settings, Sign out —
            the footer stays one icon, so the menu above gets the room */}
        {userOpen && (
          <div className="sb-user-menu" role="menu">
            {viewAsItem('sidebar-item')}
            {orgItems.map(item => (
              <Link key={item.to} role="menuitem" to={hrefOf(item, can)} className={`sidebar-item${navActive(item, location) ? ' active' : ''}`}>
                <item.icon size={16} strokeWidth={1.8} /><span>{item.label}</span>
              </Link>
            ))}
            <button id="sidebar-signout" type="button" role="menuitem" className="sidebar-item" onClick={handleSignOut}>
              <LogOut size={16} strokeWidth={1.8} /><span>Sign out</span>
            </button>
          </div>
        )}
        <div className="sidebar-user" role="button" tabIndex={0} title="Organization" aria-expanded={userOpen} onClick={() => setUserOpen(o => !o)} onKeyDown={e => { if (e.key === 'Enter') setUserOpen(o => !o); }}>
          <div className="sidebar-avatar">{initials}</div>
          <div className="sidebar-user-info">
            <div className="sidebar-user-name truncate">{fullName}</div>
            {roleLabel && <div className="sidebar-user-role truncate">{roleLabel}</div>}
          </div>
        </div>
        {/* only once the menu is opened out */}
        {mayTop && !phone && <button type="button" className="sidebar-signout sidebar-topmenu" title="Use the menu across the top" onClick={() => setMode('top')}><PanelTop size={13} /><span>Top menu</span></button>}
      </div>
    </aside>
    {viewAsModal}
    </>
  );
}

/**
 * How many changes wait in the Approvals queue (033) for the branch picked
 * in the sidebar (all on "All branches"). Re-counted on every page change,
 * every minute, and when the Approvals page decides one.
 */
function usePendingApprovals(branchId, path, signedIn) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!signedIn) return undefined;
    let live = true;
    const load = async () => {
      let q = supabase.from('pending_changes').select('id', { count: 'exact', head: true }).eq('status', 'pending');
      if (branchId) q = q.eq('branch_id', branchId);
      // weekly cash submitted to the branch manager waits in the same queue (169)
      let c = supabase.from('cash_requests').select('id', { count: 'exact', head: true }).eq('status', 'submitted');
      if (branchId) c = c.eq('branch_id', branchId);
      const [{ count: n, error }, cash] = await Promise.all([q, c]);
      if (live && !error) setCount((n ?? 0) + (cash.error ? 0 : cash.count ?? 0));
    };
    load();
    const timer = setInterval(load, 60000);
    window.addEventListener('mois:approvals-changed', load);
    return () => { live = false; clearInterval(timer); window.removeEventListener('mois:approvals-changed', load); };
  }, [branchId, path, signedIn]);
  return count;
}
