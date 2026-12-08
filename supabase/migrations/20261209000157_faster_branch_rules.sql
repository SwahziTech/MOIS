-- ============================================================
-- 157 — the branch rules of 152/153, worked out once per request (2026-12-09, bug sweep)
--   The sweep found Overview, Colours and Sales hitting the database's statement timeout: 152/153's read rules asked
--   "may I see this branch?" for every row, each time looking up the person's grants. Now the branches a person may
--   see (or see money at) are worked out once per request as a list, and each row only checks its branch is in it.
--   Who sees what is unchanged.
-- ============================================================

-- the branches of my company where I hold a grant whose role has any of p_codes (NULL = any grant); a company-wide
-- grant gives every branch, a store grant gives that store's branch
CREATE OR REPLACE FUNCTION public.my_branches_for(p_codes text[] DEFAULT NULL)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH g AS (
    SELECT ur.branch_id, ur.warehouse_id
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.organization_id = public.get_my_org_id()
      AND (p_codes IS NULL OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id
                                      WHERE rp.role_id = ur.role_id AND p.code = ANY (p_codes)))
  )
  SELECT CASE WHEN EXISTS (SELECT 1 FROM g WHERE branch_id IS NULL AND warehouse_id IS NULL)
              THEN coalesce((SELECT array_agg(b.id) FROM public.branches b WHERE b.organization_id = public.get_my_org_id()), '{}')
              ELSE coalesce((SELECT array_agg(DISTINCT coalesce(g.branch_id, w.branch_id)) FROM g LEFT JOIN public.warehouses w ON w.id = g.warehouse_id), '{}') END
$$;
REVOKE ALL ON FUNCTION public.my_branches_for(text[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_branches_for(text[]) TO authenticated;

-- 152's records: any grant at the branch (company-wide = all); a record with no branch stays readable
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['production_batches', 'production_orders', 'production_plans', 'power_readings', 'power_tokens', 'pending_changes'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || ': read at branch', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (organization_id = public.get_my_org_id() AND (branch_id IS NULL OR branch_id = ANY ((SELECT public.my_branches_for(NULL))::uuid[])))',
                   t || ': read at branch', t);
  END LOOP;
END $$;

-- 153's money records: the branches where the person's work is money (and, for purchases / orders / requests, goods)
DROP POLICY IF EXISTS "expenses: read at branch" ON public.expenses;
CREATE POLICY "expenses: read at branch" ON public.expenses FOR SELECT
  USING (organization_id = public.get_my_org_id()
         AND branch_id = ANY ((SELECT public.my_branches_for(ARRAY['finance.view', 'procurement.view', 'cash.request', 'cash.branch_approve', 'cash.approve', 'production.create']))::uuid[]));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchases', 'purchase_orders', 'purchase_requests'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || ': read at branch', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (organization_id = public.get_my_org_id() AND branch_id = ANY ((SELECT public.my_branches_for(ARRAY[%L, %L, %L, %L, %L, %L, %L, %L]))::uuid[]))',
                   t || ': read at branch', t, 'finance.view', 'procurement.view', 'cash.request', 'cash.branch_approve', 'cash.approve', 'production.create', 'procurement.receive', 'procurement.request');
  END LOOP;
END $$;
