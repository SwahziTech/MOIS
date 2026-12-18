/*
 * Teach MOIS (166, 2026-12-18): notes the AI reads with every question and report — facts, words, rules.
 * Writers: Technical admin, Directors (company-wide or a branch), Branch managers (their branch). The database decides.
 */
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useBranch } from '../hooks/useBranch';
import { dateText } from '../lib/format';

const EXAMPLES = [
  'Wastani means the pieces one bag of cement makes.',
  'Chanja is the drying rack in the godown.',
  'Nguzo Fupi is made on order only.',
  'Answer in Swahili when the question is in Swahili.',
];

export default function TeachTab() {
  const { branches, branchId } = useBranch();
  const [notes, setNotes] = useState(null);
  const [text, setText] = useState('');
  const [scope, setScope] = useState(branchId || '');
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('ai_notes').select('id, note, branch_id, created_at').order('created_at', { ascending: false });
    if (error) { setMsg(error.message); setNotes([]); } else setNotes(data);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function add(e) {
    e.preventDefault();
    const note = text.trim(); if (note.length < 3 || saving) return;
    setSaving(true); setMsg('');
    const { error } = await supabase.from('ai_notes').insert({ note, branch_id: scope || null });
    setSaving(false);
    if (error) { setMsg(scope ? 'You can add notes only for your own branch.' : 'Only directors can add notes for all branches — pick your branch.'); return; }
    setText(''); load();
  }

  async function remove(id) {
    setMsg('');
    const { data, error } = await supabase.from('ai_notes').delete().eq('id', id).select('id');
    if (error || !data?.length) { setMsg('You can remove only notes for your own branch.'); return; }
    load();
  }

  const where = id => (id ? branches.find(b => b.id === id)?.name ?? 'Branch' : 'All branches');

  return (
    <div className="ai-body">
      <p className="ai-teach-intro">Facts, words and rules Ask MOIS should always know. It reads them with every question and report.</p>
      <form className="ai-teach-form" onSubmit={add}>
        <textarea className="form-input" rows={3} maxLength={500} value={text} data-no-caps placeholder={EXAMPLES[0]}
          onChange={e => setText(e.target.value)} />
        <div className="ai-pick">
          <select className="form-input" aria-label="For" value={scope} onChange={e => setScope(e.target.value)}>
            <option value="">All branches</option>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <button type="submit" className="btn btn-primary" disabled={saving || text.trim().length < 3}>{saving ? 'Saving…' : 'Add note'}</button>
        </div>
      </form>
      {msg && <div className="ai-a ai-err">{msg}</div>}
      {notes === null ? <span className="skeleton" /> : !notes.length ? (
        <div className="ai-hint"><p>No notes yet. For example:</p>{EXAMPLES.map(x => <div key={x} className="ai-sample" onClick={() => setText(x)}>{x}</div>)}</div>
      ) : (
        <ul className="ai-notes">
          {notes.map(n => (
            <li key={n.id}>
              <div className="ai-note-text">{n.note}</div>
              <div className="ai-note-meta">{where(n.branch_id)} · {dateText(n.created_at)}</div>
              <button type="button" className="btn btn-ghost btn-sm ai-note-del" title="Remove" aria-label="Remove note" onClick={() => remove(n.id)}><Trash2 size={14} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
