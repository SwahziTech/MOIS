import { useEffect, useState } from 'react';
import { Eye, Undo2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import { roleLabel } from '../lib/manageUsers';
import Modal from './Modal';
import AccessFields, { EMPTY_ACCESS } from './AccessFields';

/**
 * "View as" — the SwahziTech login works as a role (150, 2026-12-01, the user): the database applies that role's
 * rules, so it sees and does what that role does; what it saves still names the SwahziTech login.
 */
export function ViewAsModal({ onClose }) {
  const { viewAs } = useAuth();
  const [roles, setRoles] = useState([]);
  const [branches, setBranches] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [value, setValue] = useState(EMPTY_ACCESS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      supabase.from('roles').select('id, name').order('name'),
      supabase.from('branches').select('id, name').eq('status', 'active').order('name'),
      supabase.from('warehouses').select('id, name, branch_id').eq('status', 'active').order('name'),
    ]).then(([r, b, w]) => {
      if (r.error || b.error || w.error) setError("The roles couldn't be loaded. Try again.");
      setRoles((r.data || []).filter(x => x.name !== 'owner'));
      setBranches(b.data || []);
      setWarehouses(w.data || []);
    });
  }, []);

  async function go(e) {
    e.preventDefault();
    setError(''); setBusy(true);
    try { await viewAs(value.role_id, value.branch_id, value.warehouse_id); }
    catch (err) { setError(err.message || "Couldn't switch."); setBusy(false); }
  }

  return (
    <Modal
      title="View as"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button type="submit" form="viewas-form" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={!value.role_id || busy}>
            {!busy && <Eye size={14} />} View as
          </button>
        </>
      }
    >
      <form id="viewas-form" onSubmit={go} className="modal-form">
        <p className="text-muted text-sm">The app works as this role. What you save shows your SwahziTech login.</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <AccessFields idPrefix="viewas" roles={roles} branches={branches} warehouses={warehouses} value={value} onChange={setValue} />
      </form>
    </Modal>
  );
}

/** always on screen while viewing as a role: who you are working as, and the way back */
export function ViewAsBar() {
  const { viewingAs, endViewAs } = useAuth();
  const [names, setNames] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!viewingAs) return;
    const id = viewingAs.warehouse_id || viewingAs.branch_id;
    if (!id) { setNames('All branches'); return; }
    supabase.from(viewingAs.warehouse_id ? 'warehouses' : 'branches').select('name').eq('id', id).maybeSingle()
      .then(({ data }) => setNames(data?.name || ''));
  }, [viewingAs]);
  if (!viewingAs) return null;
  async function back() {
    setBusy(true);
    try { await endViewAs(); } catch { setBusy(false); }
  }
  return (
    <div className="viewas-bar" role="status">
      <Eye size={14} />
      <span>Viewing as <strong>{roleLabel(viewingAs.role?.name)}</strong>{names && ` · ${names}`}</span>
      <button type="button" className={`btn btn-sm viewas-back${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={back}>
        <Undo2 size={13} /> Back to Technical admin
      </button>
    </div>
  );
}
