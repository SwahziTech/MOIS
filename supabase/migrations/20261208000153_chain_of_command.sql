-- ============================================================
-- 153 — chain of command: secretary → branch manager → director (2026-12-08, the user)
--   * Waiting approvals (back-dated production, back-dated purchases, stock movements, sale corrections) are decided
--     by the branch manager at their own branch, not only by directors. Prices and colour rules stay company-wide.
--   * The branch manager's (or a director's) own back-dated entries and sale corrections need no approval: they are
--     approved and recorded at once (request_change approves its own row; correct_sale applies directly).
--   * Same-day production, sales and purchases are recorded directly, as before.
--   * A secretary asks with a purchase request; the branch manager approves it; then it can be ordered and the
--     directors pay. An order with no request is the branch manager's only. A branch manager's own request is
--     posted approved. A secretary may now ask for a back-dated purchase (the branch manager approves it).
--   * Storekeeper: receives goods (procurement.receive), no money. Sales user: sales only — no purchases, expenses
--     or directors' payments.
-- ============================================================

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

CREATE OR REPLACE FUNCTION public.correct_sale(p_sale uuid, p_changes jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s   public.sales;
  rid uuid;
BEGIN
  SELECT * INTO s FROM public.sales WHERE id = p_sale AND organization_id = public.get_my_org_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found' USING ERRCODE = '23514'; END IF;
  IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Give the reason for the correction' USING ERRCODE = '23514'; END IF;
  -- 153: the branch manager's correction needs no approval (as the Technical admin's)
  IF public.has_permission('system.manage') OR public.has_permission_at('sales.discount', s.branch_id, NULL) THEN
    PERFORM public.apply_sale_correction(s.id, p_changes, p_reason, auth.uid());
    RETURN jsonb_build_object('applied', true);
  END IF;
  IF NOT public.has_permission_at('sales.discount', s.branch_id, NULL) THEN
    RAISE EXCEPTION 'Only a branch manager (through Approvals) or the Technical admin corrects a sale' USING ERRCODE = '42501';
  END IF;
  -- checked now as if applied, then undone — mistakes show at once, not at approval
  BEGIN
    PERFORM public.apply_sale_correction(s.id, p_changes, p_reason, auth.uid());
    RAISE EXCEPTION USING ERRCODE = 'P0068', MESSAGE = 'mois:sale-correction-checked';
  EXCEPTION WHEN SQLSTATE 'P0068' THEN NULL;
  END;
  INSERT INTO public.pending_changes (organization_id, branch_id, kind, summary, payload, requested_by)
  VALUES (s.organization_id, s.branch_id, 'sale_correction',
          format('Correct sale #%s: %s', s.sale_no, btrim(p_reason)),
          jsonb_build_object('sale_id', s.id, 'sale_no', s.sale_no, 'changes', p_changes, 'reason', btrim(p_reason)), auth.uid())
  RETURNING id INTO rid;
  RETURN jsonb_build_object('request_id', rid);
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_purchase_order(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org uuid := public.get_my_org_id();
  br  uuid := nullif(p->>'branch_id', '')::uuid;
  sup uuid := nullif(p->>'supplier_id', '')::uuid;
  new_sup text := nullif(btrim(p->>'new_supplier_name'), '');
  req public.purchase_requests;
  oid uuid;
  x   jsonb;
  n   int := 0;
  sq  numeric;
  k   text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = br AND organization_id = org) THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('procurement.order', br, NULL) THEN RAISE EXCEPTION 'You can''t make purchase orders at this branch' USING ERRCODE = '42501'; END IF;
  IF sup IS NULL AND new_sup IS NOT NULL THEN
    SELECT id INTO sup FROM public.suppliers WHERE organization_id = org AND public.normalize_name(name) = public.normalize_name(new_sup);
    IF sup IS NULL THEN INSERT INTO public.suppliers (organization_id, name) VALUES (org, new_sup) RETURNING id INTO sup; END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = sup AND organization_id = org) THEN RAISE EXCEPTION 'Choose the supplier' USING ERRCODE = '23514'; END IF;
  -- 153, chain of command (secretary → branch manager → director): an order without a request is the branch manager's
  IF nullif(p->>'request_id', '') IS NULL AND NOT public.has_permission_at('procurement.approve', br, NULL) THEN
    RAISE EXCEPTION 'Ask for it with a purchase request — the branch manager approves it, then it can be ordered' USING ERRCODE = '42501';
  END IF;
  IF nullif(p->>'request_id', '') IS NOT NULL THEN
    SELECT * INTO req FROM public.purchase_requests WHERE id = (p->>'request_id')::uuid AND organization_id = org FOR UPDATE;
    IF NOT FOUND OR req.branch_id <> br THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = '23514'; END IF;
    IF req.status NOT IN ('approved', 'ordered') THEN RAISE EXCEPTION 'Only an approved request can be ordered' USING ERRCODE = '23514'; END IF;
  END IF;
  IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') = 0 THEN RAISE EXCEPTION 'Add what is ordered' USING ERRCODE = '23514'; END IF;
  INSERT INTO public.purchase_orders (organization_id, branch_id, po_no, supplier_id, request_id, order_date, expected_on, notes, sent_to_supplier, created_by)
  VALUES (org, br, coalesce((SELECT max(po_no) FROM public.purchase_orders WHERE organization_id = org), 0) + 1, sup, req.id,
          public.org_today(org), nullif(p->>'expected_on', '')::date, nullif(btrim(p->>'notes'), ''), coalesce((p->>'sent_to_supplier')::boolean, false), auth.uid())
  RETURNING id INTO oid;
  FOR x IN SELECT * FROM jsonb_array_elements(p->'lines') LOOP
    n := n + 1;
    k := coalesce(nullif(x->>'kind', ''), 'material');
    IF k = 'material' THEN
      IF nullif(x->>'quantity', '')::numeric IS NULL OR (x->>'quantity')::numeric <= 0 THEN RAISE EXCEPTION 'Line %: enter the quantity', n USING ERRCODE = '23514'; END IF;
      sq := public.material_stock_qty((x->>'material_id')::uuid, (x->>'unit_id')::uuid, (x->>'quantity')::numeric);
      IF sq IS NULL THEN RAISE EXCEPTION 'Line %: that unit is not one this material is counted in', n USING ERRCODE = '23514'; END IF;
      INSERT INTO public.purchase_order_lines (organization_id, order_id, line_no, kind, material_id, quantity, unit_id, stock_quantity, unit_price)
      VALUES (org, oid, n, 'material', (x->>'material_id')::uuid, (x->>'quantity')::numeric, (x->>'unit_id')::uuid, sq, nullif(x->>'unit_price', '')::numeric);
    ELSE
      IF NOT EXISTS (SELECT 1 FROM public.expense_categories WHERE id = nullif(x->>'category_id', '')::uuid AND organization_id = org) THEN RAISE EXCEPTION 'Line %: choose what kind of expense', n USING ERRCODE = '23514'; END IF;
      IF nullif(btrim(x->>'description'), '') IS NULL THEN RAISE EXCEPTION 'Line %: say what it is', n USING ERRCODE = '23514'; END IF;
      IF nullif(x->>'meter_id', '') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.power_meters WHERE id = (x->>'meter_id')::uuid AND branch_id = br) THEN
        RAISE EXCEPTION 'Line %: that meter is not at this branch', n USING ERRCODE = '23514';
      END IF;
      INSERT INTO public.purchase_order_lines (organization_id, order_id, line_no, kind, category_id, meter_id, description, quantity, unit_text, amount, request_line_id)
      VALUES (org, oid, n, 'expense', (x->>'category_id')::uuid, nullif(x->>'meter_id', '')::uuid, btrim(x->>'description'), nullif(x->>'quantity', '')::numeric,
              nullif(btrim(x->>'unit_text'), ''), round(nullif(x->>'amount', '')::numeric, 2), nullif(x->>'request_line_id', '')::uuid);
    END IF;
  END LOOP;
  IF req.id IS NOT NULL THEN UPDATE public.purchase_requests SET status = 'ordered' WHERE id = req.id; END IF;
  RETURN oid;
END;
$function$;

CREATE OR REPLACE FUNCTION public.submit_purchase_request(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org uuid := public.get_my_org_id();
  br  uuid := nullif(p->>'branch_id', '')::uuid;
  rid uuid;
  x   jsonb;
  n   int := 0;
  k   text;
  sup uuid := nullif(p->>'supplier_id', '')::uuid;
  pr  numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = br AND organization_id = org) THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('procurement.request', br, NULL) THEN RAISE EXCEPTION 'You can''t ask for purchases at this branch' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') = 0 THEN RAISE EXCEPTION 'Add what is needed' USING ERRCODE = '23514'; END IF;
  -- 128: the supplier, picked or named, so the order and the purchase are filled from the request
  IF sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = sup AND organization_id = org) THEN
    RAISE EXCEPTION 'Supplier not found' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.purchase_requests (organization_id, branch_id, request_no, requested_on, needed_by, notes, requested_by, supplier_id, supplier_name)
  VALUES (org, br, coalesce((SELECT max(request_no) FROM public.purchase_requests WHERE organization_id = org), 0) + 1,
          public.org_today(org), nullif(p->>'needed_by', '')::date, nullif(btrim(p->>'notes'), ''), auth.uid(),
          sup, CASE WHEN sup IS NULL THEN nullif(btrim(p->>'supplier_name'), '') END)
  RETURNING id INTO rid;
  FOR x IN SELECT * FROM jsonb_array_elements(p->'lines') LOOP
    n := n + 1;
    k := coalesce(nullif(x->>'kind', ''), 'material');
    IF k = 'material' THEN
      IF nullif(x->>'quantity', '')::numeric IS NULL OR (x->>'quantity')::numeric <= 0 THEN RAISE EXCEPTION 'Line %: enter the quantity', n USING ERRCODE = '23514'; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.materials WHERE id = nullif(x->>'material_id', '')::uuid AND organization_id = org) THEN RAISE EXCEPTION 'Line %: choose the material', n USING ERRCODE = '23514'; END IF;
      pr := nullif(x->>'unit_price', '')::numeric;
      IF pr < 0 THEN RAISE EXCEPTION 'Line %: the price can''t be below zero', n USING ERRCODE = '23514'; END IF;
      INSERT INTO public.purchase_request_lines (organization_id, request_id, line_no, kind, material_id, quantity, unit_id, note, unit_price)
      VALUES (org, rid, n, 'material', (x->>'material_id')::uuid, (x->>'quantity')::numeric, (x->>'unit_id')::uuid, nullif(btrim(x->>'note'), ''), pr);
    ELSIF k = 'expense' THEN
      IF NOT EXISTS (SELECT 1 FROM public.expense_categories WHERE id = nullif(x->>'category_id', '')::uuid AND organization_id = org) THEN RAISE EXCEPTION 'Line %: choose what kind of expense', n USING ERRCODE = '23514'; END IF;
      IF nullif(btrim(x->>'description'), '') IS NULL THEN RAISE EXCEPTION 'Line %: say what it is', n USING ERRCODE = '23514'; END IF;
      IF nullif(x->>'quantity', '')::numeric IS NOT NULL AND (x->>'quantity')::numeric <= 0 THEN RAISE EXCEPTION 'Line %: the quantity must be above zero', n USING ERRCODE = '23514'; END IF;
      INSERT INTO public.purchase_request_lines (organization_id, request_id, line_no, kind, category_id, description, quantity, unit_text, amount, note)
      VALUES (org, rid, n, 'expense', (x->>'category_id')::uuid, btrim(x->>'description'), nullif(x->>'quantity', '')::numeric,
              nullif(btrim(x->>'unit_text'), ''), round(nullif(x->>'amount', '')::numeric, 2), nullif(btrim(x->>'note'), ''));
    ELSE
      RAISE EXCEPTION 'Line %: a material or an expense', n USING ERRCODE = '23514';
    END IF;
  END LOOP;
  -- 153: the branch manager's own request is posted approved; a secretary's waits for the branch manager
  IF public.has_permission_at('procurement.approve', br, NULL) THEN
    UPDATE public.purchase_requests SET status = 'approved', decided_by = auth.uid(), decided_at = now() WHERE id = rid AND status = 'waiting';
  END IF;
  RETURN rid;
END;
$function$;

-- storekeepers receive goods (every company's storekeeper role)
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r CROSS JOIN public.permissions p
 WHERE r.name = 'storekeeper' AND p.code = 'procurement.receive'
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id);

-- the directors' payments: no longer every seller
CREATE OR REPLACE FUNCTION public.can_see_director_payments(p_branch uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_permission_at('finance.pay', p_branch, NULL) OR public.has_permission_at('finance.view', p_branch, NULL)
      OR public.has_permission_at('cash.request', p_branch, NULL) OR public.has_permission_at('cash.branch_approve', p_branch, NULL)
      OR public.has_permission_at('cash.approve', p_branch, NULL)
$$;

-- money records at a branch: read by those whose work is money (finance, procurement, weekly cash) — and, for
-- purchases, orders and requests, by those who receive or ask for goods. Production users keep what they had.
CREATE OR REPLACE FUNCTION public.may_read_money(p_branch uuid, p_goods boolean DEFAULT false)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_permission_at('finance.view', p_branch, NULL) OR public.has_permission_at('procurement.view', p_branch, NULL)
      OR public.has_permission_at('cash.request', p_branch, NULL) OR public.has_permission_at('cash.branch_approve', p_branch, NULL)
      OR public.has_permission_at('cash.approve', p_branch, NULL) OR public.has_permission_at('production.create', p_branch, NULL)
      OR (p_goods AND (public.has_permission_at('procurement.receive', p_branch, NULL) OR public.has_permission_at('procurement.request', p_branch, NULL)))
$$;
REVOKE ALL ON FUNCTION public.may_read_money(uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.may_read_money(uuid, boolean) TO authenticated;

DROP POLICY IF EXISTS "expenses: read at branch" ON public.expenses;
CREATE POLICY "expenses: read at branch" ON public.expenses FOR SELECT
  USING (organization_id = public.get_my_org_id() AND public.may_see_branch(branch_id) AND public.may_read_money(branch_id));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchases', 'purchase_orders', 'purchase_requests'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || ': read at branch', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (organization_id = public.get_my_org_id() AND public.may_see_branch(branch_id) AND public.may_read_money(branch_id, true))',
                   t || ': read at branch', t);
  END LOOP;
END $$;
