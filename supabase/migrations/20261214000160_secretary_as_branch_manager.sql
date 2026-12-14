-- ============================================================
-- 160 — The secretary does what the branch manager does, except approvals
-- ============================================================
-- SwahziTech, 2026-12-14 (the user): "also give the add and edit access for categories, colors, bom.
-- material also, why is it hidden from secretary? give the sec all access as bm, except for the approvals."
--
-- Given to the Secretary (branch-scoped, like the branch manager):
--   products.manage     — products, recipes (BOM), branch yield, labour norms, consumables, branch VAT,
--                         costing, price / colour-pricing PROPOSALS (directors still decide: decide_change
--                         needs products.manage company-wide, which a branch grant never gives)
--   materials.view, materials.manage — the Materials page, the branch's materials
--   inventory.count, inventory.issue, inventory.transfer — stock forms (back-dated ones still go for approval)
--   production.plan     — production orders
--   finance.view        — cash flow
--   products.edit (159) now also covers product categories and the colours list (secretary only:
--   those were company-admin only, branch managers included).
--
-- NOT given (approvals stay with the branch manager / directors):
--   inventory.adjust (approves waiting changes and records one's own at once — 153), procurement.approve,
--   payroll.approve, cash.branch_approve.
-- Left for the user to decide: sales.discount, users.invite.
-- ============================================================

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r JOIN public.permissions p
  ON p.code IN ('products.manage', 'materials.view', 'materials.manage', 'inventory.count', 'inventory.issue',
                'inventory.transfer', 'production.plan', 'finance.view')
WHERE r.is_system_role AND r.name = 'secretary'
ON CONFLICT DO NOTHING;

UPDATE public.permissions
   SET description = 'Add and edit products, product categories and the colours list'
 WHERE code = 'products.edit';

-- categories (and their colours) and the colours list: company admins as before, plus products.edit
CREATE POLICY "product_categories: product editors" ON public.product_categories FOR ALL
  USING      (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'))
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'));
CREATE POLICY "pcc: product editors" ON public.product_category_colors FOR ALL
  USING      (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'))
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'));
CREATE POLICY "color_palette: product editors" ON public.color_palette FOR ALL
  USING      (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'))
  WITH CHECK (organization_id = public.get_my_org_id() AND public.has_permission_anywhere('products.edit'));
