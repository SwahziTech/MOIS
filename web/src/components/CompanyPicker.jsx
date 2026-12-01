import { useEffect, useState } from 'react';
import { Building2, LogOut } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import AuthBrand from './AuthBrand';

/**
 * The SwahziTech login (149), right after signing in: choose the company to open.
 * There is no switching inside the app — to open another company, sign out and choose again (2026-12-01, the user).
 */
export default function CompanyPicker() {
  const { session, openCompany, signOut } = useAuth();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    supabase.rpc('platform_companies').then(({ data, error: err }) => {
      if (err) setError("The companies couldn't be loaded. Reload the page.");
      setList(data || []);
    });
  }, []);

  async function open(org) {
    setError(''); setBusy(org.id);
    try { await openCompany(org.id); }
    catch (e) { setError(e.message || "That company couldn't be opened."); setBusy(null); }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <AuthBrand />
        <h1 className="auth-title">Open a company</h1>
        <p className="text-muted text-sm">Signed in as <strong>{session?.user?.email}</strong> (SwahziTech). To open another company later, sign out and choose again.</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="cp-list">
          {list === null ? <div className="spinner" style={{ width: 24, height: 24 }} />
            : list.length === 0 ? <p className="text-muted">No companies yet.</p>
            : list.map(o => (
              <button key={o.id} type="button" className={`cp-item${busy === o.id ? ' btn-loading' : ''}`} disabled={!!busy} onClick={() => open(o)}>
                {o.logo_url ? <img src={o.logo_url} alt="" className="cp-logo" /> : <Building2 size={20} />}
                <span className="cp-name">{o.name}</span>
                {o.status !== 'active' && <span className="badge badge-neutral">{o.status}</span>}
              </button>
            ))}
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={signOut}><LogOut size={14} /> Sign out</button>
      </div>
    </div>
  );
}
