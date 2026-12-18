/*
 * The Ask MOIS button: floating at the bottom right of every page, computer and phone (2026-12-18, the user:
 * "move the ai button to the floating bottom right corner" — it first sat beside the company name).
 * Shown only to roles the AI is open to (ai.use). The panel code loads on first click.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { aiStatus } from './index';
import './ai.css';

const AskPanel = lazy(() => import('./AskPanel'));

export default function AskButton() {
  const [st, setSt] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { let on = true; aiStatus().then(s => { if (on) setSt(s); }); return () => { on = false; }; }, []);
  if (!st?.allowed) return null;
  return (
    <>
      {!open && (
        <button type="button" className="ai-fab" onClick={() => setOpen(true)}
          title={st.ready ? 'Ask MOIS' : 'Ask MOIS — not set up yet'} aria-label="Ask MOIS">
          <Sparkles size={20} /><span>Ask</span>
        </button>
      )}
      {open && <Suspense fallback={null}><AskPanel analysis={st.analysis} teach={st.teach} onClose={() => setOpen(false)} /></Suspense>}
    </>
  );
}
