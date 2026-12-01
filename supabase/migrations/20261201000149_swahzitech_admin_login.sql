-- ============================================================
-- 149 — the SwahziTech admin login (2026-12-01, the user)
--   MOIS is SwahziTech's product; the Technical admin is SwahziTech's door into every company (fixing bugs,
--   settings, users). One login (Google, a SwahziTech email); right after signing in it CHOOSES which company to
--   open. No switching inside the app: to open another company, sign out and choose again.
--
--   * platform_admins — the SwahziTech logins; outside every company, no one reads it from the app
--   * profiles.is_platform — marks the account so companies don't list it among their users
--   * platform_companies() — the companies to choose from (SwahziTech admins only)
--   * platform_open_company(org) — opens that company: the account becomes a member with the Technical admin
--     (owner) role there; works inside one company at a time, so 148's strict separation still holds
--   * a company can't change or remove the SwahziTech account's access (user_roles rule below)
--   Who is a SwahziTech admin is set by SQL / the service only (never in the app, never in this file).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;   -- no policies: the app can't read or write it
REVOKE ALL ON public.platform_admins FROM anon, authenticated;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_platform boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = auth.uid())
$$;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated;

CREATE OR REPLACE FUNCTION public.is_platform_user(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = p_user)
$$;
GRANT EXECUTE ON FUNCTION public.is_platform_user(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_companies()
RETURNS TABLE (id uuid, name text, logo_url text, status text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT o.id, o.name::text, o.logo_url::text, o.status::text FROM public.organizations o ORDER BY o.name;
END;
$$;
GRANT EXECUTE ON FUNCTION public.platform_companies() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_open_company(p_org uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_role uuid;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org) THEN RAISE EXCEPTION 'Company not found' USING ERRCODE = '23514'; END IF;
  SELECT id INTO owner_role FROM public.roles WHERE organization_id = p_org AND name = 'owner';
  IF owner_role IS NULL THEN RAISE EXCEPTION 'That company has no Technical admin role' USING ERRCODE = '23514'; END IF;

  -- the two guards below let this one step through (set only here, for this transaction)
  PERFORM set_config('mois.platform_open', 'on', true);
  UPDATE public.profiles SET organization_id = p_org, status = 'active', is_platform = true WHERE id = auth.uid();
  -- now inside that company: its Technical admin, company-wide
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND organization_id = p_org AND role_id = owner_role
                 AND branch_id IS NULL AND warehouse_id IS NULL) THEN
    INSERT INTO public.user_roles (user_id, organization_id, role_id) VALUES (auth.uid(), p_org, owner_role);
  END IF;
  PERFORM set_config('mois.platform_open', 'off', true);
END;
$$;
GRANT EXECUTE ON FUNCTION public.platform_open_company(uuid) TO authenticated;

-- the profile guard: membership / status stay closed to everyone, except the step above
CREATE OR REPLACE FUNCTION public.protect_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role (seed / Edge Functions) and direct SQL (no JWT) are trusted
  IF auth.role() = 'service_role' OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  -- a SwahziTech admin opening a company (platform_open_company), its own profile only
  IF current_setting('mois.platform_open', true) = 'on' AND NEW.id = auth.uid() AND public.is_platform_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'Organization membership cannot be changed from the client' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Account status cannot be changed from the client' USING ERRCODE = '42501';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'Email is managed by authentication, not the profile' USING ERRCODE = '42501';
  END IF;
  IF NEW.is_platform IS DISTINCT FROM OLD.is_platform THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- 148's company guard: the same single exception (the admin's own profile, while opening a company)
CREATE OR REPLACE FUNCTION public.tenant_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  me uuid;
BEGIN
  IF auth.uid() IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;   -- the service, migrations, one-offs
  -- (nested, and the id read as text: this runs on every table, and not every table's id is a uuid)
  IF TG_TABLE_NAME = 'profiles' AND TG_OP = 'UPDATE' AND current_setting('mois.platform_open', true) = 'on' THEN
    IF to_jsonb(NEW) ->> 'id' = auth.uid()::text AND public.is_platform_admin() THEN
      RETURN NEW;
    END IF;
  END IF;
  me := public.get_my_org_id();
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.organization_id IS DISTINCT FROM me THEN
    RAISE EXCEPTION 'Not your company''s record' USING ERRCODE = '42501';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.organization_id IS DISTINCT FROM me THEN
    RAISE EXCEPTION 'Not your company''s record' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- a company never changes or removes the SwahziTech account's access
DROP POLICY IF EXISTS "user_roles: staffing with users.manage" ON public.user_roles;
CREATE POLICY "user_roles: staffing with users.manage" ON public.user_roles FOR ALL
  USING ((organization_id = get_my_org_id()) AND has_permission('users.manage') AND ((NOT is_technical_role(role_id)) OR has_permission('system.manage'))
         AND (NOT public.is_platform_user(user_id) OR public.is_platform_admin()))
  WITH CHECK ((organization_id = get_my_org_id()) AND has_permission('users.manage') AND ((NOT is_technical_role(role_id)) OR has_permission('system.manage'))
         AND (NOT public.is_platform_user(user_id) OR public.is_platform_admin()));
