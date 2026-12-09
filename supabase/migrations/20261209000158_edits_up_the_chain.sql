-- ============================================================
-- 158 — editing purchases and expenses up the chain (2026-12-09, the user)
--   Within a few days of its own date (branches.free_edit_days, 3 by default, set by the branch manager in Procurement ⚙),
--   a purchase or expense is corrected at once, and a production day is entered at once (2026-12-09, the user).
--   After that, a secretary's edit of a recorded purchase or expense (amounts and prices; date, supplier, category; what was
--   paid) waits for the branch manager in Approvals; the branch manager's (or a director's) edit applies at once.
--   edit_purchase / edit_expense do the right one and say which: { applied } or { queued }. update_purchase /
--   update_expense now apply only for the BM / directors, or when an edit is approved.
-- ============================================================

-- the branch's days a recorded purchase / expense may be corrected without approval
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS free_edit_days integer NOT NULL DEFAULT 3;
ALTER TABLE public.branches DROP CONSTRAINT IF EXISTS branches_free_edit_days_check;
ALTER TABLE public.branches ADD CONSTRAINT branches_free_edit_days_check CHECK (free_edit_days BETWEEN 0 AND 60);

-- a transaction dated recently enough, at this branch, to be entered or corrected without approval
CREATE OR REPLACE FUNCTION public.free_edit_ok(p_branch uuid, p_day date)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_day >= public.org_today((SELECT organization_id FROM public.branches WHERE id = p_branch))
                 - coalesce((SELECT free_edit_days FROM public.branches WHERE id = p_branch), 3)
$$;
GRANT EXECUTE ON FUNCTION public.free_edit_ok(uuid, date) TO authenticated;

-- the branch manager (or a director) sets it for their branch
CREATE OR REPLACE FUNCTION public.set_free_edit_days(p_branch uuid, p_days integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch AND organization_id = public.get_my_org_id()) THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('procurement.approve', p_branch, NULL) THEN RAISE EXCEPTION 'Only the branch manager or a director sets this' USING ERRCODE = '42501'; END IF;
  IF p_days IS NULL OR p_days < 0 OR p_days > 60 THEN RAISE EXCEPTION 'Between 0 and 60 days' USING ERRCODE = '23514'; END IF;
  UPDATE public.branches SET free_edit_days = p_days WHERE id = p_branch;
END;
$$;
REVOKE ALL ON FUNCTION public.set_free_edit_days(uuid, integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_free_edit_days(uuid, integer) TO authenticated;

ALTER TABLE public.pending_changes DROP CONSTRAINT IF EXISTS pending_changes_kind_check;
ALTER TABLE public.pending_changes ADD CONSTRAINT pending_changes_kind_check
  CHECK (kind IN ('price', 'color_rule', 'stock_movement', 'stock_reversal', 'stock_import', 'purchase', 'production_day', 'sale_correction',
                  'purchase_edit', 'expense_edit'));

CREATE OR REPLACE FUNCTION public.update_purchase(p_id uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org  uuid := public.get_my_org_id();
  pu   public.purchases;
  sup  uuid;
  x    jsonb;
  it   public.purchase_items;
BEGIN
  SELECT * INTO pu FROM public.purchases WHERE id = p_id AND organization_id = org FOR UPDATE;
  IF NOT FOUND OR pu.status <> 'recorded' THEN RAISE EXCEPTION 'Purchase not found' USING ERRCODE = '23514'; END IF;
  -- 158: a secretary's edit goes to the branch manager (edit_purchase); only the BM / directors, or an approved edit, change it here
  IF NOT (public.has_permission_at('procurement.approve', pu.branch_id, NULL) OR coalesce(current_setting('mois.approved_change', true), '') = 'on'
          OR (public.free_edit_ok(pu.branch_id, pu.purchase_date) AND public.has_permission_at('procurement.receive', pu.branch_id, pu.warehouse_id))) THEN
    RAISE EXCEPTION 'Your change goes to the branch manager for approval' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_permission_at('procurement.receive', pu.branch_id, pu.warehouse_id) AND coalesce(current_setting('mois.approved_change', true), '') <> 'on' THEN
    RAISE EXCEPTION 'You can''t change purchases at this store' USING ERRCODE = '42501';
  END IF;
  sup := coalesce(nullif(p->>'supplier_id', '')::uuid, pu.supplier_id);
  IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = sup AND organization_id = org) THEN
    RAISE EXCEPTION 'Choose the supplier' USING ERRCODE = '23514';
  END IF;
  UPDATE public.purchases SET
    supplier_id        = sup,
    invoice_reference  = CASE WHEN p ? 'invoice_reference' THEN nullif(btrim(p->>'invoice_reference'), '') ELSE invoice_reference END,
    transport_charge   = CASE WHEN p ? 'transport_charge' THEN coalesce(nullif(p->>'transport_charge', '')::numeric, 0) ELSE transport_charge END,
    vat_amount         = CASE WHEN p ? 'vat_amount' THEN nullif(p->>'vat_amount', '')::numeric ELSE vat_amount END,
    prices_include_vat = CASE WHEN p ? 'prices_include_vat' THEN coalesce((p->>'prices_include_vat')::boolean, false) ELSE prices_include_vat END,
    amount_paid        = CASE WHEN p ? 'amount_paid' THEN coalesce(nullif(p->>'amount_paid', '')::numeric, 0) ELSE amount_paid END,
    payment_method     = CASE WHEN p ? 'payment_method' THEN nullif(btrim(p->>'payment_method'), '') ELSE payment_method END,
    paid_on            = CASE WHEN p ? 'paid_on' THEN nullif(p->>'paid_on', '')::date ELSE paid_on END,
    notes              = CASE WHEN p ? 'notes' THEN nullif(btrim(p->>'notes'), '') ELSE notes END
  WHERE id = pu.id;
  IF EXISTS (SELECT 1 FROM public.purchase_items WHERE purchase_id = pu.id) THEN
    IF jsonb_typeof(p->'items') = 'array' THEN
      FOR x IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
        SELECT * INTO it FROM public.purchase_items WHERE id = nullif(x->>'id', '')::uuid AND purchase_id = pu.id;
        IF NOT FOUND THEN RAISE EXCEPTION 'That line isn''t on this purchase' USING ERRCODE = '23514'; END IF;
        IF nullif(x->>'unit_price', '') IS NULL OR (x->>'unit_price')::numeric < 0 THEN RAISE EXCEPTION 'Enter a price of zero or more for each material' USING ERRCODE = '23514'; END IF;
        UPDATE public.purchase_items SET unit_price = (x->>'unit_price')::numeric, line_amount = round((x->>'unit_price')::numeric * quantity, 2) WHERE id = it.id;
        UPDATE public.purchase_lines pl SET unit_price = (x->>'unit_price')::numeric,
               line_amount = round((x->>'unit_price')::numeric * t.entered_quantity, 2)
          FROM public.inventory_transactions t WHERE pl.item_id = it.id AND t.id = pl.transaction_id;
      END LOOP;
    END IF;
  ELSIF p ? 'lines' THEN
    PERFORM public.write_purchase_lines(pu.id, pu.movement_id, p->'lines');
  END IF;
  PERFORM public.check_purchase_figures(pu.id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_expense(p_id uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  ex public.expenses;
  f  record;
BEGIN
  SELECT * INTO ex FROM public.expenses WHERE id = p_id AND organization_id = public.get_my_org_id() FOR UPDATE;
  IF NOT FOUND OR ex.status <> 'recorded' THEN RAISE EXCEPTION 'Expense not found' USING ERRCODE = '23514'; END IF;
  -- 158: a secretary's edit goes to the branch manager (edit_expense); only the BM / directors, or an approved edit, change it here
  IF NOT (public.has_permission_at('procurement.approve', ex.branch_id, NULL) OR coalesce(current_setting('mois.approved_change', true), '') = 'on'
          OR (public.free_edit_ok(ex.branch_id, ex.expense_date) AND public.has_permission_at('procurement.receive', ex.branch_id, NULL))) THEN
    RAISE EXCEPTION 'Your change goes to the branch manager for approval' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO f FROM public.expense_fields(p, ex.branch_id);
  UPDATE public.expenses SET expense_date = (p->>'expense_date')::date, category_id = f.cat, description = btrim(p->>'description'),
         quantity = nullif(p->>'quantity', '')::numeric, unit_price = nullif(p->>'unit_price', '')::numeric, amount = f.amt,
         supplier_id = f.sup, vat_amount = nullif(p->>'vat_amount', '')::numeric,
         amount_paid = coalesce(nullif(p->>'amount_paid', '')::numeric, 0), payment_method = nullif(btrim(p->>'payment_method'), ''),
         paid_on = nullif(p->>'paid_on', '')::date, notes = nullif(btrim(p->>'notes'), '')
  WHERE id = ex.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.decide_change(p_id uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org     uuid := public.get_my_org_id();
  c       public.pending_changes;
  r       jsonb;
  res     jsonb;
  ids     uuid[];
  who     text;
  pid     uuid;
  cid     uuid;
  msg     text;
  rid     uuid;
BEGIN
  SELECT * INTO c FROM public.pending_changes WHERE id = p_id AND organization_id = org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = '23514'; END IF;
  IF c.status <> 'pending' THEN RAISE EXCEPTION 'This request was already settled' USING ERRCODE = '23514'; END IF;
  -- 153: prices and colour rules stay with company-wide admins; everything else the branch manager decides at their branch
  IF NOT (CASE WHEN c.kind IN ('price', 'color_rule') THEN public.has_permission('products.manage')
               ELSE public.has_permission_at('inventory.adjust', c.branch_id, NULL) END) THEN
    RAISE EXCEPTION 'Only the branch manager or a director can approve this' USING ERRCODE = '42501';
  END IF;

  IF NOT p_approve THEN
    UPDATE public.pending_changes SET status = 'rejected', decided_by = auth.uid(), decided_at = now(),
           decision_note = nullif(btrim(p_note), '')
    WHERE id = c.id;
    RETURN jsonb_build_object('status', 'rejected');
  END IF;

  who := coalesce((SELECT nullif(btrim(concat_ws(' ', first_name, last_name)), '') FROM public.profiles WHERE id = c.requested_by),
                  (SELECT email FROM public.profiles WHERE id = c.requested_by), 'a branch manager');

  BEGIN   -- applied all or nothing; a failure leaves the request pending
    PERFORM set_config('mois.approved_change', 'on', true);

    IF c.kind = 'price' THEN
      FOR r IN SELECT value FROM jsonb_array_elements(c.payload->'rows') LOOP
        pid := (r->>'product_id')::uuid;
        cid := nullif(r->>'color_id', '')::uuid;
        INSERT INTO public.product_branch_pricing
          (organization_id, product_id, branch_id, color_id, price_per_unit_exclusive, vat_per_unit, price_per_unit_inclusive,
           price_per_sqm_inclusive, pcs_per_sqm_at_pricing, is_available, raw_notes, vat_rate)
        VALUES (org, pid, c.branch_id, cid,
                (r->>'price_per_unit_exclusive')::numeric, (r->>'vat_per_unit')::numeric, (r->>'price_per_unit_inclusive')::numeric,
                (r->>'price_per_sqm_inclusive')::numeric, (r->>'pcs_per_sqm_at_pricing')::numeric,
                coalesce((r->>'is_available')::boolean, true), nullif(r->>'raw_notes', ''), nullif(r->>'vat_rate', '')::numeric)
        ON CONFLICT ON CONSTRAINT product_branch_pricing_unique DO UPDATE SET
          price_per_unit_exclusive = EXCLUDED.price_per_unit_exclusive,
          vat_per_unit             = EXCLUDED.vat_per_unit,
          price_per_unit_inclusive = EXCLUDED.price_per_unit_inclusive,
          price_per_sqm_inclusive  = EXCLUDED.price_per_sqm_inclusive,
          pcs_per_sqm_at_pricing   = EXCLUDED.pcs_per_sqm_at_pricing,
          is_available             = EXCLUDED.is_available,
          raw_notes                = EXCLUDED.raw_notes,
          vat_rate                 = EXCLUDED.vat_rate;
      END LOOP;
      res := jsonb_build_object('price_rows', jsonb_array_length(c.payload->'rows'));

    ELSIF c.kind = 'stock_movement' THEN
      res := jsonb_build_object('movement_id', public.post_inventory_movement(
        c.payload || jsonb_build_object('notes', concat_ws(' — ', nullif(c.payload->>'notes', ''),
                                                    'Requested by ' || who || ', approved by an admin'))));

    ELSIF c.kind = 'stock_reversal' THEN
      res := jsonb_build_object('movement_id', public.reverse_inventory_movement(
        (c.payload->>'movement_id')::uuid, (c.payload->>'reason') || ' (requested by ' || who || ', approved by an admin)'));

    ELSIF c.kind = 'color_rule' THEN
      -- the rule as proposed: base colour, pricing type, and exactly these colour amounts
      INSERT INTO public.category_color_pricing_rules (organization_id, category_id, branch_id, base_color_id, pricing_type)
      VALUES (org, (c.payload->>'category_id')::uuid, c.branch_id, (c.payload->>'base_color_id')::uuid, c.payload->>'pricing_type')
      ON CONFLICT (category_id, branch_id) DO UPDATE SET base_color_id = EXCLUDED.base_color_id, pricing_type = EXCLUDED.pricing_type
      RETURNING id INTO rid;
      DELETE FROM public.category_color_price_items i
      WHERE i.rule_id = rid AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(coalesce(c.payload->'items', '[]'::jsonb)) x
        WHERE (x->>'color_id')::uuid = i.color_id AND (x->>'color_id')::uuid <> (c.payload->>'base_color_id')::uuid);
      INSERT INTO public.category_color_price_items (organization_id, rule_id, color_id, amount)
      SELECT org, rid, (x->>'color_id')::uuid, (x->>'amount')::numeric
      FROM jsonb_array_elements(coalesce(c.payload->'items', '[]'::jsonb)) x
      WHERE (x->>'color_id')::uuid <> (c.payload->>'base_color_id')::uuid
      ON CONFLICT (rule_id, color_id) DO UPDATE SET amount = EXCLUDED.amount;
      res := jsonb_build_object('rule_id', rid);

    ELSIF c.kind = 'production_day' THEN
      res := jsonb_build_object('batch_ids', to_jsonb(public.record_production_batches(jsonb_build_object('batches',
        (SELECT jsonb_agg(b || jsonb_build_object('notes', concat_ws(' — ', nullif(b->>'notes', ''),
                                                  'Requested by ' || who || ', approved by an admin')))
         FROM jsonb_array_elements(c.payload->'batches') b)))));

    ELSIF c.kind = 'sale_correction' THEN   -- 068: a manager's correction of a sale, now approved
      res := public.apply_sale_correction((c.payload->>'sale_id')::uuid, c.payload->'changes', c.payload->>'reason', c.requested_by);
    ELSIF c.kind = 'purchase_edit' THEN   -- 158: a secretary's edit of a purchase, approved
      PERFORM public.update_purchase((c.payload->>'id')::uuid, c.payload->'p');
      res := jsonb_build_object('purchase_id', c.payload->>'id');
    ELSIF c.kind = 'expense_edit' THEN    -- 158: a secretary's edit of an expense, approved
      PERFORM public.update_expense((c.payload->>'id')::uuid, c.payload->'p');
      res := jsonb_build_object('expense_id', c.payload->>'id');
    ELSIF c.kind = 'purchase' THEN
      res := jsonb_build_object('purchase_id', public.record_purchase(
        c.payload || jsonb_build_object('notes', concat_ws(' — ', nullif(c.payload->>'notes', ''),
                                                    'Requested by ' || who || ', approved by an admin'))));

    ELSE   -- stock_import
      ids := public.post_inventory_batch(c.payload->'batch');
      res := jsonb_build_object('movement_ids', to_jsonb(ids));
      IF nullif(c.payload->>'draft_id', '') IS NOT NULL THEN
        UPDATE public.stock_import_drafts SET status = 'posted', posted_movement_ids = ids
        WHERE id = (c.payload->>'draft_id')::uuid AND organization_id = org;
      END IF;
    END IF;

    PERFORM set_config('mois.approved_change', '', true);
  EXCEPTION WHEN OTHERS THEN
    msg := SQLERRM;
    PERFORM set_config('mois.approved_change', '', true);
    UPDATE public.pending_changes SET last_error = msg WHERE id = c.id;
    RETURN jsonb_build_object('status', 'pending', 'error', msg);
  END;

  UPDATE public.pending_changes SET status = 'approved', decided_by = auth.uid(), decided_at = now(),
         decision_note = nullif(btrim(p_note), ''), last_error = NULL, result = res
  WHERE id = c.id;
  RETURN jsonb_build_object('status', 'approved', 'result', res);
END;
$function$;

-- the way the app saves an edit: applied for the BM / directors, otherwise sent to the branch manager
CREATE OR REPLACE FUNCTION public.edit_purchase(p_id uuid, p jsonb, p_summary text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE pu public.purchases; rid uuid;
BEGIN
  SELECT * INTO pu FROM public.purchases WHERE id = p_id AND organization_id = public.get_my_org_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase not found' USING ERRCODE = '23514'; END IF;
  -- the BM / directors, or anyone who records purchases dated within the branch's days: at once
  IF public.has_permission_at('procurement.approve', pu.branch_id, NULL)
     OR (public.free_edit_ok(pu.branch_id, pu.purchase_date) AND public.has_permission_at('procurement.receive', pu.branch_id, pu.warehouse_id)) THEN
    PERFORM public.update_purchase(p_id, p);
    RETURN jsonb_build_object('applied', true);
  END IF;
  IF NOT public.has_permission_at('procurement.receive', pu.branch_id, pu.warehouse_id) THEN
    RAISE EXCEPTION 'You can''t change purchases at this branch' USING ERRCODE = '42501';
  END IF;
  -- checked now as if applied, then undone — a mistake shows at once, not at approval
  BEGIN
    PERFORM set_config('mois.approved_change', 'on', true);
    PERFORM public.update_purchase(p_id, p);
    RAISE EXCEPTION USING ERRCODE = 'P0158', MESSAGE = 'mois:edit-checked';
  EXCEPTION WHEN SQLSTATE 'P0158' THEN NULL;
  END;
  PERFORM set_config('mois.approved_change', '', true);
  INSERT INTO public.pending_changes (organization_id, branch_id, kind, summary, payload, requested_by)
  VALUES (pu.organization_id, pu.branch_id, 'purchase_edit', coalesce(nullif(btrim(p_summary), ''), 'Change a purchase'),
          jsonb_build_object('id', p_id, 'p', p), auth.uid())
  RETURNING id INTO rid;
  RETURN jsonb_build_object('queued', true, 'request_id', rid);
END;
$$;
REVOKE ALL ON FUNCTION public.edit_purchase(uuid, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.edit_purchase(uuid, jsonb, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.edit_expense(p_id uuid, p jsonb, p_summary text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE ex public.expenses; rid uuid;
BEGIN
  SELECT * INTO ex FROM public.expenses WHERE id = p_id AND organization_id = public.get_my_org_id() AND status = 'recorded';
  IF NOT FOUND THEN RAISE EXCEPTION 'Expense not found' USING ERRCODE = '23514'; END IF;
  -- the BM / directors, or anyone who records expenses dated within the branch's days: at once
  IF public.has_permission_at('procurement.approve', ex.branch_id, NULL)
     OR (public.free_edit_ok(ex.branch_id, ex.expense_date) AND public.has_permission_at('procurement.receive', ex.branch_id, NULL)) THEN
    PERFORM public.update_expense(p_id, p);
    RETURN jsonb_build_object('applied', true);
  END IF;
  IF NOT public.has_permission_at('procurement.receive', ex.branch_id, NULL) THEN
    RAISE EXCEPTION 'You can''t change expenses at this branch' USING ERRCODE = '42501';
  END IF;
  BEGIN
    PERFORM set_config('mois.approved_change', 'on', true);
    PERFORM public.update_expense(p_id, p);
    RAISE EXCEPTION USING ERRCODE = 'P0158', MESSAGE = 'mois:edit-checked';
  EXCEPTION WHEN SQLSTATE 'P0158' THEN NULL;
  END;
  PERFORM set_config('mois.approved_change', '', true);
  INSERT INTO public.pending_changes (organization_id, branch_id, kind, summary, payload, requested_by)
  VALUES (ex.organization_id, ex.branch_id, 'expense_edit', coalesce(nullif(btrim(p_summary), ''), 'Change an expense: ' || ex.description),
          jsonb_build_object('id', p_id, 'p', p), auth.uid())
  RETURNING id INTO rid;
  RETURN jsonb_build_object('queued', true, 'request_id', rid);
END;
$$;
REVOKE ALL ON FUNCTION public.edit_expense(uuid, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.edit_expense(uuid, jsonb, text) TO authenticated;

-- 158: production for a recent date (within the branch's days) is recorded at once — request_change as in 153, plus that
CREATE OR REPLACE FUNCTION public.request_change(p_kind text, p_branch_id uuid, p_payload jsonb, p_summary text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  done   jsonb;
  org    uuid := public.get_my_org_id();
  br     uuid;
  wh     uuid;
  new_id uuid;
BEGIN
  IF org IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not signed in to an organization' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(p_summary), '') IS NULL THEN
    RAISE EXCEPTION 'Describe the change' USING ERRCODE = '23514';
  END IF;

  IF p_kind = 'price' THEN
    br := p_branch_id;
    IF jsonb_typeof(p_payload->'rows') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'rows') = 0 THEN
      RAISE EXCEPTION 'No price to change' USING ERRCODE = '23514';
    END IF;
    IF NOT public.has_permission_at('products.manage', br, NULL) THEN
      RAISE EXCEPTION 'You can''t change prices at this branch' USING ERRCODE = '42501';
    END IF;
  ELSIF p_kind = 'color_rule' THEN
    -- a category's colour pricing at one branch, proposed by that branch (039)
    br := p_branch_id;
    IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = br AND organization_id = org) THEN
      RAISE EXCEPTION 'Branch not found' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.product_category_colors pcc JOIN public.product_categories c ON c.id = pcc.category_id
                   WHERE pcc.category_id = nullif(p_payload->>'category_id', '')::uuid AND c.organization_id = org) THEN
      RAISE EXCEPTION 'Choose a category that has colours' USING ERRCODE = '23514';
    END IF;
    IF coalesce(p_payload->>'pricing_type', '') NOT IN ('delta_over_base_color', 'absolute_price_per_sqmt')
       OR nullif(p_payload->>'base_color_id', '') IS NULL THEN
      RAISE EXCEPTION 'Choose the base colour and how other colours are priced' USING ERRCODE = '23514';
    END IF;
    IF NOT public.has_permission_at('products.manage', br, NULL) THEN
      RAISE EXCEPTION 'You can''t change colour pricing at this branch' USING ERRCODE = '42501';
    END IF;
  ELSIF p_kind = 'production_day' THEN
    -- a day's batches dated earlier (044): the branch's recorder sends them; nothing is
    -- recorded until an admin approves. Checked now, as if approved, then undone, so
    -- mistakes (short stock, no recipe…) show at once instead of at approval
    SELECT w.branch_id INTO br FROM public.warehouses w
    WHERE w.id = nullif(p_payload->'batches'->0->>'raw_warehouse_id', '')::uuid AND w.organization_id = org;
    IF br IS NULL THEN RAISE EXCEPTION 'Store not found' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_payload->'batches') b
               JOIN public.warehouses w ON w.id = nullif(b->>'raw_warehouse_id', '')::uuid
               WHERE w.branch_id <> br) THEN
      RAISE EXCEPTION 'All batches of a day belong to one branch' USING ERRCODE = '23514';
    END IF;
    IF NOT public.has_permission_at('production.create', br, NULL) THEN
      RAISE EXCEPTION 'You can''t record production at this branch' USING ERRCODE = '42501';
    END IF;
    BEGIN
      PERFORM set_config('mois.approved_change', 'on', true);
      PERFORM public.record_production_batches(p_payload);
      RAISE EXCEPTION USING ERRCODE = 'P0042', MESSAGE = 'mois:production-day-checked';
    EXCEPTION WHEN SQLSTATE 'P0042' THEN
      PERFORM set_config('mois.approved_change', '', true);
    END;
  ELSIF p_kind = 'purchase' THEN
    -- goods + purchase in one, dated earlier: whoever may record purchases
    -- AND correct stock at that store (an earlier date is a correction)
    wh := nullif(p_payload->'receipt'->>'warehouse_id', '')::uuid;
    SELECT branch_id INTO br FROM public.warehouses WHERE id = wh AND organization_id = org;
    IF br IS NULL THEN RAISE EXCEPTION 'Store not found' USING ERRCODE = '23514'; END IF;
    IF coalesce(p_payload->'receipt'->>'type', '') <> 'receipt' THEN
      RAISE EXCEPTION 'A purchase records a receipt' USING ERRCODE = '23514';
    END IF;
    IF NOT public.has_permission_at('procurement.receive', br, wh) THEN
      RAISE EXCEPTION 'You can''t record purchases at this store' USING ERRCODE = '42501';
    END IF;
    -- 153: whoever records purchases may ask; the branch manager approves (no longer needs stock rights to ask)
  ELSIF p_kind IN ('stock_movement', 'stock_reversal', 'stock_import') THEN
    -- the store decides the branch; never trust the caller's branch
    wh := CASE p_kind
            WHEN 'stock_movement' THEN nullif(p_payload->>'warehouse_id', '')::uuid
            WHEN 'stock_reversal' THEN (SELECT warehouse_id FROM public.inventory_movements
                                        WHERE id = nullif(p_payload->>'movement_id', '')::uuid AND organization_id = org)
            ELSE nullif(p_payload->'batch'->'movements'->0->>'warehouse_id', '')::uuid END;
    SELECT branch_id INTO br FROM public.warehouses WHERE id = wh AND organization_id = org;
    IF br IS NULL THEN RAISE EXCEPTION 'Store not found' USING ERRCODE = '23514'; END IF;
    IF p_kind = 'stock_import' AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_payload->'batch'->'movements') m
         WHERE (SELECT branch_id FROM public.warehouses WHERE id = nullif(m->>'warehouse_id', '')::uuid) IS DISTINCT FROM br) THEN
      RAISE EXCEPTION 'One import goes to one branch' USING ERRCODE = '23514';
    END IF;
    IF p_kind = 'stock_movement' AND p_payload->>'type' = 'count' THEN
      IF NOT public.has_permission_at('inventory.count', br, wh) THEN
        RAISE EXCEPTION 'You can''t count stock at this store' USING ERRCODE = '42501';
      END IF;
    ELSIF NOT public.has_permission_at('inventory.adjust', br, wh) THEN
      RAISE EXCEPTION 'You can''t correct stock at this store' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown kind of change' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.pending_changes (organization_id, branch_id, kind, summary, payload, requested_by)
  VALUES (org, br, p_kind, btrim(p_summary), p_payload, auth.uid())
  RETURNING id INTO new_id;
  -- 158 (2026-12-09, the user): a production day dated within the branch's days (free_edit_days, 3 by default) is
  -- recorded at once by whoever may record production — no approval
  IF p_kind = 'production_day'
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_payload->'batches') x WHERE NOT public.free_edit_ok(br, (x->>'batch_date')::date)) THEN
    PERFORM set_config('mois.approved_change', 'on', true);
    PERFORM public.record_production_batches(p_payload);
    PERFORM set_config('mois.approved_change', '', true);
    UPDATE public.pending_changes SET status = 'approved', decided_by = auth.uid(), decided_at = now(),
           decision_note = 'Within the days a recent date is entered without approval' WHERE id = new_id;
    RETURN new_id;
  END IF;
  -- 153: the branch manager's (or a director's) own entry needs no approval — it is approved and recorded at once
  IF p_kind NOT IN ('price', 'color_rule') AND public.has_permission_at('inventory.adjust', br, NULL) THEN
    done := public.decide_change(new_id, true, NULL);
    IF coalesce(done->>'status', '') <> 'approved' THEN
      RAISE EXCEPTION '%', coalesce(done->>'error', 'It could not be recorded') USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN new_id;
END;
$function$;
