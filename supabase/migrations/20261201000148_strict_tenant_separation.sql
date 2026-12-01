-- ============================================================
-- 148 — strict company separation (2026-12-01, the user: "make tenant rules very strict")
--
-- MOIS serves several companies (tenants) from one database. Row rules (RLS) already keep each company's rows
-- to itself, but the ~200 functions that run with full rights (saving a sale, posting stock, paying…) must each
-- pick the right company themselves. Two layers make that hold whatever a single function does:
--
--   1. has_permission_at() — a company-wide grant used to pass for ANY branch or store id, even another
--      company's. It now passes only for a branch / store of the caller's own company.
--   2. tenant_guard — on every table with an organization_id: a signed-in person can never insert, change or
--      delete a row of another company, even from inside a full-rights function. The service (Edge Functions,
--      one-off scripts, migrations: no signed-in person) is not affected.
--
-- Also: is_rest_day reads only the caller's company; four internal cost helpers and add_production_person are no
-- longer callable from outside (they are only used inside other functions).
-- New tables with organization_id get the guard with: SELECT public.add_tenant_guard('table_name');
-- ============================================================

-- 1. the root permission check
CREATE OR REPLACE FUNCTION public.has_permission_at(code text, p_branch_id uuid, p_warehouse_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    -- the branch / store asked about must belong to the caller's company
        (p_branch_id IS NULL OR EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_branch_id AND b.organization_id = public.get_my_org_id()))
    AND (p_warehouse_id IS NULL OR EXISTS (SELECT 1 FROM public.warehouses w WHERE w.id = p_warehouse_id AND w.organization_id = public.get_my_org_id()))
    AND EXISTS (
      SELECT 1
      FROM public.user_roles ur
      JOIN public.roles r             ON r.id = ur.role_id
      JOIN public.role_permissions rp ON rp.role_id = r.id
      JOIN public.permissions p       ON p.id = rp.permission_id
      WHERE ur.user_id = auth.uid()
        AND ur.organization_id = public.get_my_org_id()
        AND r.organization_id = ur.organization_id
        AND p.code = has_permission_at.code
        AND (   (ur.branch_id IS NULL AND ur.warehouse_id IS NULL)            -- org-wide
             OR (ur.warehouse_id IS NULL AND ur.branch_id = p_branch_id)      -- this branch
             OR (ur.warehouse_id = p_warehouse_id))                           -- this warehouse
    )
$$;

-- 2. the write guard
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
REVOKE ALL ON FUNCTION public.tenant_guard() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.add_tenant_guard(p_table text)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- "zzz": runs after the table's other BEFORE triggers, so a company filled in by them is checked too
  EXECUTE format('DROP TRIGGER IF EXISTS zzz_tenant_guard ON public.%I', p_table);
  EXECUTE format('CREATE TRIGGER zzz_tenant_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.tenant_guard()', p_table);
END;
$$;
REVOKE ALL ON FUNCTION public.add_tenant_guard(text) FROM public, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_schema = 'public' AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'organization_id'
  LOOP
    PERFORM public.add_tenant_guard(t);
  END LOOP;
END;
$$;

-- 3. small reads pinned / closed
CREATE OR REPLACE FUNCTION public.is_rest_day(p_org uuid, p_day date)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT extract(dow FROM p_day)::int = coalesce((SELECT rest_day FROM public.payroll_settings WHERE organization_id = p_org AND public.may_read_org(p_org)), 0)
$$;

REVOKE EXECUTE ON FUNCTION public.batch_labour_cost(uuid)   FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.batch_overhead_cost(uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.batch_power_cost(uuid)    FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.material_stock_qty(uuid, uuid, numeric) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.add_production_person(uuid, text) FROM public, anon;
GRANT  EXECUTE ON FUNCTION public.add_production_person(uuid, text) TO authenticated;
