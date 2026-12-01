-- ============================================================
-- 150 — "View as" for the SwahziTech login (2026-12-01, the user)
--   Inside the company it opened, the SwahziTech login can work AS a role (and branch / warehouse): its access is
--   swapped for exactly that one grant, so the database applies that role's rules — it sees and may do what that
--   role does. Records it saves still name the SwahziTech login. "Back to Technical admin" swaps the grant back;
--   opening a company after signing in always starts as Technical admin again.
--   Only the SwahziTech login (platform_admins) can call these; only its own grants, only in its open company.
-- ============================================================

-- 147's rule (nobody removes their own access) lets this one step through
CREATE OR REPLACE FUNCTION public.user_roles_no_self_remove()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND OLD.user_id = auth.uid()
     AND NOT (current_setting('mois.platform_open', true) = 'on' AND public.is_platform_admin()) THEN
    RAISE EXCEPTION 'You cannot remove your own access — ask another manager or director' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$;

-- the SwahziTech login's grants in its open company: replaced by one grant
CREATE OR REPLACE FUNCTION public.platform_set_own_grant(p_role uuid, p_branch uuid, p_warehouse uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  org uuid;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  SELECT organization_id INTO org FROM public.profiles WHERE id = auth.uid();
  IF org IS NULL THEN RAISE EXCEPTION 'Open a company first' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.roles WHERE id = p_role AND organization_id = org) THEN
    RAISE EXCEPTION 'That role is not in this company' USING ERRCODE = '23514';
  END IF;
  IF p_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch AND organization_id = org) THEN
    RAISE EXCEPTION 'That branch is not in this company' USING ERRCODE = '23514';
  END IF;
  IF p_warehouse IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = p_warehouse AND organization_id = org
                                             AND (p_branch IS NULL OR branch_id = p_branch)) THEN
    RAISE EXCEPTION 'That store is not in this company' USING ERRCODE = '23514';
  END IF;

  PERFORM set_config('mois.platform_open', 'on', true);
  DELETE FROM public.user_roles WHERE user_id = auth.uid() AND organization_id = org;
  INSERT INTO public.user_roles (user_id, organization_id, role_id, branch_id, warehouse_id)
    VALUES (auth.uid(), org, p_role, p_branch, p_warehouse);
  PERFORM set_config('mois.platform_open', 'off', true);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_set_own_grant(uuid, uuid, uuid) FROM public, anon;

CREATE OR REPLACE FUNCTION public.platform_view_as(p_role uuid, p_branch uuid DEFAULT NULL, p_warehouse uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.platform_set_own_grant(p_role, p_branch, p_warehouse);
END;
$$;
GRANT EXECUTE ON FUNCTION public.platform_view_as(uuid, uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_view_end()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  owner_role uuid;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  SELECT r.id INTO owner_role FROM public.roles r JOIN public.profiles p ON p.organization_id = r.organization_id
   WHERE p.id = auth.uid() AND r.name = 'owner';
  IF owner_role IS NULL THEN RAISE EXCEPTION 'That company has no Technical admin role' USING ERRCODE = '23514'; END IF;
  PERFORM public.platform_set_own_grant(owner_role, NULL, NULL);
END;
$$;
GRANT EXECUTE ON FUNCTION public.platform_view_end() TO authenticated;

-- opening a company (after each sign-in) always starts as its Technical admin, whatever was being viewed before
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

  PERFORM set_config('mois.platform_open', 'on', true);
  UPDATE public.profiles SET organization_id = p_org, status = 'active', is_platform = true WHERE id = auth.uid();
  PERFORM set_config('mois.platform_open', 'off', true);
  PERFORM public.platform_set_own_grant(owner_role, NULL, NULL);
END;
$$;
GRANT EXECUTE ON FUNCTION public.platform_open_company(uuid) TO authenticated;
