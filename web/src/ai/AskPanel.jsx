/*
 * Ask MOIS panel (2026-12-18). Opened from the floating button (bottom right, every page).
 * Tabs: Ask (questions about your data), Report (the day's report written from MOIS, copy to WhatsApp),
 * Compare (paste the WhatsApp report → what differs from MOIS), Teach (notes it always reads — writers only).
 * Everything goes through src/ai.
 */
import { useEffect, useRef, useState } from 'react';
import { X, Send, Copy, Check } from 'lucide-react';
import { aiAsk, aiDailyReport } from './index';
import { useBranch } from '../hooks/useBranch';
import { useAuth } from '../hooks/useAuth';
import { orgToday } from '../lib/inventory';
import DateInput from '../components/DateInput';
import TeachTab from './TeachTab';

const TABS = [['ask', 'Ask'], ['report', 'Report'], ['compare', 'Compare'], ['teach', 'Teach']];

export default function AskPanel({ onClose, analysis, teach }) {
  const { branches, branchId } = useBranch();
  const { organization } = useAuth();
  const today = orgToday(organization?.timezone);
  const [tab, setTab] = useState('ask');
  // Ask
  const [q, setQ] = useState('');
  const [chat, setChat] = useState([]);           // [{ q, a, error }]
  const [busy, setBusy] = useState(false);
  // Report / Compare
  const [rBranch, setRBranch] = useState(branchId || branches[0]?.id || '');
  const [day, setDay] = useState(today);
  const [sent, setSent] = useState('');
  const [rep, setRep] = useState(null);           // { report, differences } | { error }
  const [copied, setCopied] = useState(false);
  const endRef = useRef(null);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [chat, busy]);
  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  async function ask(e) {
    e?.preventDefault();
    const question = q.trim(); if (!question || busy) return;
    setQ(''); setBusy(true);
    const history = chat.filter(c => c.a).map(c => ({ q: c.q, a: c.a }));
    setChat(c => [...c, { q: question }]);
    try { const a = await aiAsk(question, history); setChat(c => c.map((x, i) => (i === c.length - 1 ? { ...x, a } : x))); }
    catch (err) { setChat(c => c.map((x, i) => (i === c.length - 1 ? { ...x, error: err.message } : x))); }
    setBusy(false);
  }

  async function write() {
    if (busy || !rBranch) return;
    setBusy(true); setRep(null); setCopied(false);
    try { setRep(await aiDailyReport({ branch_id: rBranch, day, sent: tab === 'compare' ? sent : '' })); }
    catch (err) { setRep({ error: err.message }); }
    setBusy(false);
  }

  async function copy() {
    try { await navigator.clipboard.writeText(rep.report); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
  }

  const pickers = (
    <div className="ai-pick">
      <select className="form-input" aria-label="Branch" value={rBranch} onChange={e => { setRBranch(e.target.value); setRep(null); }}>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      <DateInput value={day} max={today} onChange={e => { setDay(e.target.value); setRep(null); }} />
    </div>
  );

  return (
    <>
      <button type="button" className="ai-backdrop" aria-label="Close Ask MOIS" onClick={onClose} />
      <aside className="ai-panel" role="dialog" aria-label="Ask MOIS">
        <header className="ai-head">
          <strong>Ask MOIS</strong>
          <button type="button" className="close-x" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </header>
        <div className="ai-tabs">
          {TABS.filter(([k]) => k !== 'teach' || teach).map(([k, l]) => (
            <button key={k} type="button" className={`filter-chip${tab === k ? ' is-on' : ''}`} onClick={() => { setTab(k); setRep(null); }}>{l}</button>
          ))}
        </div>

        {tab === 'ask' && (
          <>
            <div className="ai-body">
              {!chat.length && (
                <div className="ai-hint">
                  <p>Ask about your sales, production, stock, expenses or customers.</p>
                  {[
                    'How much did we sell this month?',
                    'Which customers still owe money?',
                    'Which products are low in stock?',
                    analysis ? 'Project next month\'s sales from the last 3 months' : 'What did we produce yesterday?',
                  ].map(s => <button key={s} type="button" className="ai-sample" onClick={() => setQ(s)}>{s}</button>)}
                </div>
              )}
              {chat.map((c, i) => (
                <div key={i} className="ai-turn">
                  <div className="ai-q">{c.q}</div>
                  {c.a && <div className="ai-a">{c.a}</div>}
                  {c.error && <div className="ai-a ai-err">{c.error}</div>}
                </div>
              ))}
              {busy && <div className="ai-a ai-wait">Looking…</div>}
              <div ref={endRef} />
            </div>
            <form className="ai-input" onSubmit={ask}>
              <textarea className="form-input" rows={2} value={q} placeholder="Type a question" data-no-caps
                onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) ask(e); }} />
              <button type="submit" className="btn btn-primary" disabled={busy || !q.trim()} aria-label="Ask"><Send size={16} /></button>
            </form>
          </>
        )}

        {tab === 'teach' && <TeachTab />}

        {(tab === 'report' || tab === 'compare') && (
          <div className="ai-body">
            {pickers}
            {tab === 'compare' && (
              <textarea className="form-input ai-sent" rows={7} value={sent} data-no-caps placeholder="Paste the report sent on WhatsApp"
                onChange={e => { setSent(e.target.value); setRep(null); }} />
            )}
            <button type="button" className="btn btn-primary" disabled={busy || !rBranch || (tab === 'compare' && !sent.trim())} onClick={write}>
              {busy ? 'Writing…' : tab === 'report' ? 'Write report' : 'Explain differences'}
            </button>
            {rep?.error && <div className="ai-a ai-err">{rep.error}</div>}
            {rep && !rep.error && tab === 'report' && (
              <div className="ai-report">
                <button type="button" className="btn btn-ghost btn-sm ai-copy" onClick={copy} title="Copy">{copied ? <Check size={15} /> : <Copy size={15} />}</button>
                <pre>{rep.report}</pre>
              </div>
            )}
            {rep && !rep.error && tab === 'compare' && (
              rep.differences?.length ? (
                <table className="ai-diff">
                  <thead><tr><th>Item</th><th>Report</th><th>MOIS</th><th>Why</th></tr></thead>
                  <tbody>{rep.differences.map((d, i) => <tr key={i}><td>{d.item}</td><td>{d.report}</td><td>{d.mois}</td><td>{d.reason}</td></tr>)}</tbody>
                </table>
              ) : <div className="ai-a">No differences — the report matches MOIS.</div>
            )}
          </div>
        )}
        <footer className="ai-foot">Answers come from your records; check figures before acting.</footer>
      </aside>
    </>
  );
}
