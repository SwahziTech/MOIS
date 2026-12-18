import { Outlet, Navigate, useLocation } from 'react-router-dom';
import { Building2, LogOut } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import Sidebar from './Sidebar';
import AuthBrand from './AuthBrand';
import CompanyPicker from './CompanyPicker';
import { ViewAsBar } from './ViewAs';
import { BranchProvider, useBranch } from '../hooks/useBranch';
import { Suspense } from 'react';
import PageLoader from './PageLoader';
import AskButton from '../ai/AskButton';

// Full-screen spinner shown during auth session resolution
// says what it is doing, and when the line is slow (2026-11-27)
function FullscreenLoader() {
  return <PageLoader full label="Signing you in…" />;
}

/**
 * Signed in, but not attached to an active organization. Every tenant table
 * is scoped by profiles.organization_id, so there is nothing to show yet.
 */
function NoOrganization({ inactive, deactivated }) {
  const { session, signOut } = useAuth();
  return (
    <div className="auth-page">
      <div className="auth-card">
        <AuthBrand />
        <div className="empty-state" style={{ padding: '8px 0 0' }}>
          <div className="empty-state-icon"><Building2 size={22} strokeWidth={1.5} /></div>
          <h1 className="auth-title">
            {deactivated ? 'Account deactivated' : inactive ? 'Organization unavailable' : 'No organization yet'}
          </h1>
          <p className="empty-state-desc">
            {deactivated
              ? 'Your account has been deactivated. Contact your company administrator if this is a mistake.'
              : inactive
              ? 'Your organization is not active. Contact your MOIS administrator.'
              : <>You are signed in as <strong>{session?.user?.email}</strong>, but your account
                  has not been added to an organization. Ask your company administrator to add you.</>}
          </p>
          <button type="button" className="btn btn-outline mt-8" onClick={() => signOut()}>
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

/** the page, once the branch list is known (first sign-in on a device only — after that it is kept) */
function BranchGate() {
  const { ready } = useBranch();
  return ready ? <Outlet /> : <PageLoader label="Loading branches…" />;
}

/** Wraps authenticated pages — redirects to /login if not authenticated */
export function ProtectedLayout() {
  const { isAuthenticated, loading, recovering, profile, organization, isPlatform, companyChosen } = useAuth();
  const location = useLocation();

  if (loading) return <FullscreenLoader />;
  if (!isAuthenticated) return <Navigate to="/login" state={{ from: location }} replace />;
  if (recovering) return <Navigate to="/reset-password" replace />;
  // the SwahziTech login chooses the company right after signing in (149)
  if (isPlatform && !companyChosen) return <CompanyPicker />;
  if (profile && profile.status !== 'active') return <NoOrganization deactivated />;
  if (!profile?.organization_id || !organization) return <NoOrganization />;
  if (organization.status !== 'active') return <NoOrganization inactive />;

  return (
    <BranchProvider>
      <Sidebar />
      <div className="main-wrapper">
        {/* the menu stays while a page's code arrives */}
        <Suspense fallback={<PageLoader />}>
          <BranchGate />
        </Suspense>
      </div>
      <ViewAsBar />
      {/* Ask MOIS: floating bottom right on every page, computer and phone (2026-12-18) */}
      <AskButton />
    </BranchProvider>
  );
}

/** Wraps auth pages — redirects to / if already authenticated */
export function AuthLayout() {
  const { isAuthenticated, loading, recovering } = useAuth();

  if (loading) return <FullscreenLoader />;
  if (isAuthenticated) return <Navigate to={recovering ? '/reset-password' : '/'} replace />;

  return <Outlet />;
}

