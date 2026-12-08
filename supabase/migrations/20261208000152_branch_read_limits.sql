-- ============================================================
-- 152 — branch roles read only their own branch's records (2026-12-08, the user)
--   The final role check found that a Dodoma role could read another branch's expenses, purchases, orders,
--   requests, production, meter readings and LUKU tokens: those tables were limited by company only. Now:
--   someone with a company-wide grant (directors, the Technical admin) reads every branch; anyone else reads
--   the branches (or the stores in a branch) they have a grant at. WHICH roles may read them is unchanged —
--   only the branch limit is added (money per role is decided separately).
--   Detail rows (lines, payments, deliveries, batch outputs…) follow the record they belong to.
--   Setup shared across branches (machines, meters, stores, teams, prices, customers) is left as it is.
-- ============================================================

-- may I see this branch's records? company-wide grant, or any grant at that branch or one of its stores
CREATE OR REPLACE FUNCTION public.may_see_branch(p_branch uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_branch IS NULL OR EXISTS (
    SELECT 1 FROM public.user_roles ur
     WHERE ur.user_id = auth.uid()
       AND ur.organization_id = public.get_my_org_id()
       AND ((ur.branch_id IS NULL AND ur.warehouse_id IS NULL)
            OR ur.branch_id = p_branch
            OR ur.warehouse_id IN (SELECT w.id FROM public.warehouses w WHERE w.branch_id = p_branch)))
$$;
REVOKE ALL ON FUNCTION public.may_see_branch(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.may_see_branch(uuid) TO authenticated;

-- the records that belong to a branch
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expenses', 'purchases', 'purchase_orders', 'purchase_requests', 'production_batches',
                           'production_orders', 'production_plans', 'power_readings', 'power_tokens', 'pending_changes'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || ': read own org', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || ': read at branch', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (organization_id = public.get_my_org_id() AND public.may_see_branch(branch_id))',
                   t || ': read at branch', t);
  END LOOP;
END $$;

-- their detail rows: readable when the record they belong to is (its own read rule applies inside EXISTS)
DO $$
DECLARE d record;
BEGIN
  FOR d IN SELECT * FROM (VALUES
      ('production_batch_materials', 'batch_id',   'production_batches'),
      ('production_batch_outputs',   'batch_id',   'production_batches'),
      ('production_batch_rejects',   'batch_id',   'production_batches'),
      ('production_batch_waste',     'batch_id',   'production_batches'),
      ('production_order_lines',     'order_id',   'production_orders'),
      ('production_plan_lines',      'plan_id',    'production_plans'),
      ('purchase_order_lines',       'order_id',   'purchase_orders'),
      ('purchase_request_lines',     'request_id', 'purchase_requests'),
      ('purchase_deliveries',        'purchase_id','purchases'),
      ('purchase_items',             'purchase_id','purchases'),
      ('purchase_lines',             'purchase_id','purchases'),
      ('purchase_payments',          'purchase_id','purchases')) AS x(child, col, parent) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', d.child || ': read own org', d.child);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', d.child || ': read with its record', d.child);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (organization_id = public.get_my_org_id() AND EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I))',
                   d.child || ': read with its record', d.child, d.parent, d.child, d.col);
  END LOOP;
END $$;
