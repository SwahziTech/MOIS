import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../hooks/useAuth';
import { useBranch } from '../../hooks/useBranch';
import { dbErrorMessage } from '../../lib/masterData';
import NumberInput from '../NumberInput';

/*
 * How many days after its own date a purchase or expense may be corrected, or production entered, without approval (158,
 * 2026-12-09, the user) — per branch, 3 days unless the branch manager sets otherwise. After that, a secretary's
 * change waits for the branch manager in Approvals.
 */
export default function FreeEditDaysCard() {
  const { canAt } = useAuth();
  const { branchId, branches } = useBranch();
  const [days, setDays] = useState(null);       // { [branch id]: number }
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const shown = branchId ? branches.filter(b => b.id === branchId) : branches;

  async function load() {
    const { data, error: err } = await supabase.from('branches').select('id, free_edit_days');
    if (err) { setError(dbErrorMessage(err)); setDays({}); return; }
    setDays(Object.fromEntries((data || []).map(b => [b.id, b.free_edit_days ?? 3])));
  }
  useEffect(() => { load(); }, []);

  async function save(id) {
    setError(''); setSaved(''); setBusy(id);
    const { error: err } = await supabase.rpc('set_free_edit_days', { p_branch: id, p_days: Number(draft[id]) });
    setBusy('');
    if (err) { setError(dbErrorMessage(err)); return; }
    setDraft(d => { const n = { ...d }; delete n[id]; return n; });
    setSaved('Saved.'); load();
  }

  return (
    <section className="card">
      <div className="card-header"><h2 className="card-title">Corrections without approval</h2></div>
      <div className="card-body">
        <p className="pl-help" style={{ marginTop: 0, whiteSpace: 'normal' }}>For this many days after its date, a purchase or expense is corrected, and production is entered, without approval. Older than that, a secretary's change waits for the branch manager.</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {saved && <div className="alert alert-success" role="status">{saved}</div>}
        {days === null ? <span className="skeleton" /> : shown.map(b => {
          const may = canAt('procurement.approve', b.id, null);
          const v = draft[b.id] ?? String(days[b.id] ?? 3);
          const changed = draft[b.id] != null && Number(draft[b.id]) !== Number(days[b.id] ?? 3);
          return (
            <div key={b.id} className="flex items-center gap-8" style={{ marginBottom: 8 }}>
              <span style={{ minWidth: 120 }}>{b.name}</span>
              <NumberInput min="0" max="60" step="1" className="form-input" style={{ width: 90 }} disabled={!may} value={v}
                onChange={e => setDraft(d => ({ ...d, [b.id]: e.target.value }))} aria-label={`Days for ${b.name}`} />
              <span className="pl-help">days</span>
              {may && changed && <button type="button" className={`btn btn-primary btn-sm${busy === b.id ? ' btn-loading' : ''}`} disabled={!!busy || !(Number(v) >= 0 && Number(v) <= 60)} onClick={() => save(b.id)}>Save</button>}
              {!may && <span className="pl-help">set by the branch manager</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
