-- ============================================================
-- 159 — The secretary may add and edit products
-- ============================================================
-- SwahziTech, 2026-12-14 (the user): "enable the secretaries to add and edit products".
-- A new permission, products.edit, given to the Secretary only; managers and admins keep
-- doing all of it through products.manage. products.edit covers what the product window saves:
--   * the product itself: add, details (name, category, size, unit, wastani, pcs/m², notes),
--     active / inactive, colours (stock moves for colours still need inventory.adjust);
--   * the branch's list: add / take off, reorder level, molds.
-- NOT included (stay with products.manage): prices, recipes, labour norms (bags a person —
-- pay follows them), the branch's own yield, merging products, approvals, categories, colours list.
-- ============================================================

INSERT INTO public.permissions (code, description, module) VALUES
  ('products.edit', 'Add and edit products (details, colours, branch list, reorder level, molds)', 'master_data')
ON CONFLICT (code) DO NOTHING;
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r JOIN public.permissions p ON p.code = 'products.edit'
WHERE r.is_system_role AND r.name = 'secretary'
ON CONFLICT DO NOTHING;

-- products: add and change
CREATE POLICY "products: product editors add" ON public.products FOR INSERT
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'));
CREATE POLICY "products: product editors change" ON public.products FOR UPDATE
  USING      (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'))
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'));

-- the branch's list (rows are never deleted — 031 trigger)
CREATE POLICY "branch_products: product editors add" ON public.branch_products FOR INSERT
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL));
CREATE POLICY "branch_products: product editors change" ON public.branch_products FOR UPDATE
  USING      (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL))
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL));

-- ...but the labour norm (bags a person, 057) stays with products.manage
CREATE FUNCTION public.check_branch_product_labour()
RETURNS trigger LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND (NEW.bags_per_person_min IS DISTINCT FROM CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.bags_per_person_min END
       OR NEW.bags_per_person_max IS DISTINCT FROM CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.bags_per_person_max END)
     AND NOT public.has_permission_at('products.manage', NEW.branch_id, NULL) THEN
    RAISE EXCEPTION 'Only a branch manager or an admin can change bags a person' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_branch_products_labour BEFORE INSERT OR UPDATE ON public.branch_products
  FOR EACH ROW EXECUTE FUNCTION public.check_branch_product_labour();

-- molds at the branch
CREATE POLICY "branch_product_capacity: product editors add" ON public.branch_product_capacity FOR INSERT
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL));
CREATE POLICY "branch_product_capacity: product editors change" ON public.branch_product_capacity FOR UPDATE
  USING      (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL))
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL));
CREATE POLICY "branch_product_capacity: product editors remove" ON public.branch_product_capacity FOR DELETE
  USING (organization_id = public.get_my_org_id() AND public.has_permission_at('products.edit', branch_id, NULL));

-- colours: the live set_product_colors (050), its one permission check widened
DO $$
DECLARE
  def text;
  old text := 'IF NOT public.has_permission_anywhere(''products.manage'') THEN';
  neu text := 'IF NOT (public.has_permission_anywhere(''products.manage'') OR public.has_permission_anywhere(''products.edit'')) THEN';
BEGIN
  def := pg_get_functiondef('public.set_product_colors(uuid, boolean, uuid[], text)'::regprocedure);
  IF position(old IN def) = 0 THEN
    RAISE EXCEPTION '159: set_product_colors check not found — function changed since 050';
  END IF;
  EXECUTE replace(def, old, neu);
END;
$$;
