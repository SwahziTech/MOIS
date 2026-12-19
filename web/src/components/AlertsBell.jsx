import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bell } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBranch } from '../hooks/useBranch';
import { orgToday } from '../lib/inventory';
import { loadAlerts } from '../lib/alerts';
import { loadNeeds } from '../lib/directorBoard';
import { primaryRole } from '../lib/menu';
import { defaultTabsFor } from '../lib/dashboardTabs';
import { supabase } from '../lib/supabase';

// already in a director's "Needs you now", so not listed twice
const inNeeds = k => /^(cash-|approvals$|requests$|pay-pay$)/.test(k);
const SEEN_KEY = 'mois.alerts.seen';
const readSeen = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; } };
const writeSeen = v => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(v)); } catch { /* private window */ } };

/*
 * The alert bell (PRD 4.16, 2026-10-30), beside the theme switch: what needs
 * this person now, at the chosen branch (lib/alerts). The badge counts alerts
 * that are new or have grown since the bell was last opened; opening it marks
 * them seen. Refreshed every two minutes, on a branch change, and on a page change
 * when the last check is over a minute old — after the page's own data (2 s), so
 * the ~10 checks never slow a page down (2026-12-18).
 * Whoever has the Director view: the badge is the total of "Needs you now" and stays until
 * those are done — opening the bell doesn't clear it (2026-12-19, the user).
 */
export default function AlertsBell() {
  const { organization, can, session, userRoles } = useAuth();
  const { inBranch, branchId } = useBranch();
  const location = useLocation();
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState([]);
  const [needs, setNeeds] = useState([]);
  const role = primaryRole(userRoles);
  const director = useRef(null);   // { role, yes }: has the Director view (its layout, else the built-in tabs)
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeen);
  const box = useRef(null);
  const today = orgToday(organization?.timezone);
  const lastLoad = useRef({ at: 0, key: '' });

  useEffect(() => {
    if (!session) return undefined;
    let live = true;
    const checkNeeds = async () => {
      if (!role) return;
      if (director.current?.role !== role) {
        const { data } = await supabase.from('dashboard_layouts').select('tabs').eq('role_name', role).maybeSingle();
        director.current = { role, yes: (data?.tabs ?? defaultTabsFor(role)).includes('director') };
      }
      const n = director.current.yes ? await loadNeeds({ inBranch, today }) : [];
      if (live) setNeeds(n);
    };
    const load = () => { checkNeeds().catch(() => {}); lastLoad.current = { at: Date.now(), key: String(branchId) }; return loadAlerts({ can, inBranch, today }).then(a => { if (live) setAlerts(a); }); };
    const stale = lastLoad.current.key !== String(branchId) || Date.now() - lastLoad.current.at > 60000;
    const first = stale ? setTimeout(load, lastLoad.current.at ? 2000 : 1500) : null;
    const t = setInterval(load, 120000);
    // the Director view just counted them: same number at once
    const fromBoard = e => { if (e.detail) setNeeds(e.detail); };
    window.addEventListener('mois:needs', fromBoard);
    window.addEventListener('mois:approvals-changed', load);
    return () => { live = false; clearTimeout(first); clearInterval(t); window.removeEventListener('mois:approvals-changed', load); window.removeEventListener('mois:needs', fromBoard); };
  }, [session, branchId, location.pathname, role]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return undefined;
    const close = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const needTotal = needs.reduce((t, x) => t + x.count, 0);
  const others = needs.length ? alerts.filter(a => !inNeeds(a.key)) : alerts;
  const fresh = needTotal || alerts.filter(a => (seen[a.key] ?? 0) < a.count).length;
  function toggle() {
    if (!open) { const s = { ...seen }; for (const a of alerts) s[a.key] = a.count; setSeen(s); writeSeen(s); }
    setOpen(o => !o);
  }

  return (
    <div className="ab" ref={box}>
      <button type="button" className="ab-btn" aria-label={`Alerts${fresh ? ` (${fresh})` : ''}`} title="Alerts" onClick={toggle}>
        <Bell size={18} />
        {fresh > 0 && <span className="ab-badge">{fresh}</span>}
      </button>
      {open && (
        <div className="ab-panel" role="dialog" aria-label="Alerts">
          <div className="ab-head">{needTotal > 0 ? `Needs you now · ${needTotal}` : `Alerts${alerts.length ? ` · ${alerts.length}` : ''}`}</div>
          {needs.length + others.length === 0 ? <p className="ab-empty">Nothing needs you right now.</p> : (
            <ul>
              {needs.map(x => (
                <li key={`need-${x.key}`}>
                  <button type="button" className="ab-item is-warn" onClick={() => { setOpen(false); navigate(x.to); }}>
                    <span className="ab-dot" aria-hidden="true" />{x.count} {x.label}
                  </button>
                </li>
              ))}
              {others.map(a => (
                <li key={a.key}>
                  <button type="button" className={`ab-item${a.level === 'warn' ? ' is-warn' : ''}`} onClick={() => { setOpen(false); navigate(a.to); }}>
                    <span className="ab-dot" aria-hidden="true" />{a.text}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
