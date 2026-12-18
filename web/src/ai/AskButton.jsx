/*
 * The Ask MOIS button beside the company name (2026-12-18, the user: "top left where tenants name are displayed").
 * Shown only to roles the AI is open to (ai.use). The panel code loads on first click.
 * `phone` = the phone header style; otherwise the computer top bar style.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { aiStatus } from './index';
import './ai.css';

const AskPanel = lazy(() => import('./AskPanel'));

export default function AskButton({ phone = false }) {
  const [st, setSt] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { let on = true; aiStatus().then(s => { if (on) setSt(s); }); return () => { on = false; }; }, []);
  if (!st?.allowed) return null;
  return (
    <>
      <button type="button" className={phone ? 'ai-btn ai-btn-phone' : 'ai-btn'} onClick={() => setOpen(true)}
        title={st.ready ? 'Ask MOIS' : 'Ask MOIS — not set up yet'} aria-label="Ask MOIS">
        <Sparkles size={phone ? 18 : 15} />{!phone && <span>Ask</span>}
      </button>
      {open && <Suspense fallback={null}><AskPanel analysis={st.analysis} onClose={() => setOpen(false)} /></Suspense>}
    </>
  );
}
