-- 169: weekly cash goes secretary -> branch manager -> directors, each step visible.
-- 'submitted' = with the branch manager, who checks, edits and posts it. Before this a secretary's
-- Submit only saved a draft, so nobody was told.
ALTER TABLE public.cash_requests ADD COLUMN IF NOT EXISTS submitted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.cash_requests ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE public.cash_requests DROP CONSTRAINT IF EXISTS cash_requests_status_check;
ALTER TABLE public.cash_requests ADD CONSTRAINT cash_requests_status_check
  CHECK (status IN ('draft', 'submitted', 'with_directors', 'approved', 'rejected', 'paid', 'cancelled'));

CREATE OR REPLACE FUNCTION public.cash_request_step(p_id uuid, p_step text, p jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r public.cash_requests;
  x jsonb;
  amt numeric;
BEGIN
  SELECT * INTO r FROM public.cash_requests WHERE id = p_id AND organization_id = public.get_my_org_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = '23514'; END IF;
  IF p_step = 'submit' THEN   -- 169: the secretary hands it to the branch manager
    IF r.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft can be submitted' USING ERRCODE = '23514'; END IF;
    IF NOT public.has_permission_at('cash.request', r.branch_id, NULL) THEN RAISE EXCEPTION 'You can''t submit weekly cash at this branch' USING ERRCODE = '42501'; END IF;
    UPDATE public.cash_requests SET status = 'submitted', submitted_by = auth.uid(), submitted_at = now() WHERE id = r.id;
  ELSIF p_step = 'send' THEN
    IF r.status NOT IN ('draft', 'submitted') THEN RAISE EXCEPTION 'It has already been posted' USING ERRCODE = '23514'; END IF;
    IF NOT public.has_permission_at('cash.branch_approve', r.branch_id, NULL) THEN RAISE EXCEPTION 'The branch manager approves and sends it' USING ERRCODE = '42501'; END IF;
    UPDATE public.cash_requests SET status = 'with_directors', sent_by = auth.uid(), sent_at = now() WHERE id = r.id;
  ELSIF p_step = 'back_to_draft' THEN
    IF r.status NOT IN ('submitted', 'with_directors') THEN RAISE EXCEPTION 'Only a submitted or posted request can come back' USING ERRCODE = '23514'; END IF;
    -- 169: until the branch manager posts it, whoever prepares it may take it back too
    IF NOT ((r.status = 'submitted' AND public.has_permission_at('cash.request', r.branch_id, NULL)) OR public.has_permission_at('cash.branch_approve', r.branch_id, NULL) OR public.has_permission_at('cash.approve', r.branch_id, NULL)) THEN
      RAISE EXCEPTION 'You can''t take it back' USING ERRCODE = '42501';
    END IF;
    UPDATE public.cash_requests SET status = 'draft', decision_note = coalesce(nullif(btrim(p->>'note'), ''), decision_note) WHERE id = r.id;
  ELSIF p_step IN ('approve', 'reject') THEN
    IF r.status <> 'with_directors' THEN RAISE EXCEPTION 'It is not with the directors' USING ERRCODE = '23514'; END IF;
    IF NOT public.has_permission_at('cash.approve', r.branch_id, NULL) THEN RAISE EXCEPTION 'Only directors approve weekly cash' USING ERRCODE = '42501'; END IF;
    IF p_step = 'reject' AND nullif(btrim(p->>'note'), '') IS NULL THEN RAISE EXCEPTION 'Say why it is turned down' USING ERRCODE = '23514'; END IF;
    IF p_step = 'approve' AND jsonb_typeof(p->'lines') = 'array' THEN
      FOR x IN SELECT * FROM jsonb_array_elements(p->'lines') LOOP
        amt := nullif(x->>'approved_amount', '')::numeric;
        IF amt IS NOT NULL AND amt < 0 THEN RAISE EXCEPTION 'An approved amount can''t be negative' USING ERRCODE = '23514'; END IF;
        UPDATE public.cash_request_lines SET approved_amount = amt WHERE id = (x->>'id')::uuid AND request_id = r.id;
      END LOOP;
    END IF;
    UPDATE public.cash_requests SET status = CASE WHEN p_step = 'approve' THEN 'approved' ELSE 'rejected' END,
           decided_by = auth.uid(), decided_at = now(), decision_note = nullif(btrim(p->>'note'), '') WHERE id = r.id;
  ELSIF p_step = 'pay' THEN
    IF r.status <> 'approved' THEN RAISE EXCEPTION 'Approve it first' USING ERRCODE = '23514'; END IF;
    IF NOT public.has_permission_at('cash.approve', r.branch_id, NULL) THEN RAISE EXCEPTION 'Only directors record the payment' USING ERRCODE = '42501'; END IF;
    amt := round(nullif(p->>'amount', '')::numeric, 2);
    IF amt IS NULL OR amt <= 0 THEN RAISE EXCEPTION 'Enter the amount sent' USING ERRCODE = '23514'; END IF;
    IF nullif(p->>'paid_on', '')::date IS NULL OR (p->>'paid_on')::date > public.org_today(r.organization_id) THEN RAISE EXCEPTION 'Choose the date it was sent' USING ERRCODE = '23514'; END IF;
    UPDATE public.cash_requests SET status = 'paid', paid_on = (p->>'paid_on')::date, paid_amount = amt, paid_reference = nullif(btrim(p->>'reference'), ''),
           paid_by = auth.uid() WHERE id = r.id;
  ELSIF p_step = 'cancel' THEN
    IF r.status NOT IN ('draft', 'submitted', 'with_directors') THEN RAISE EXCEPTION 'It can''t be cancelled now' USING ERRCODE = '23514'; END IF;
    IF NOT public.has_permission_at('cash.request', r.branch_id, NULL) THEN RAISE EXCEPTION 'You can''t cancel it' USING ERRCODE = '42501'; END IF;
    UPDATE public.cash_requests SET status = 'cancelled' WHERE id = r.id;
  ELSE
    RAISE EXCEPTION 'Unknown step' USING ERRCODE = '23514';
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.casual_wages_to_cash_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  rq  public.cash_requests;
  tot numeric;
  cat uuid;
  ln  int;
BEGIN
  IF NEW.cycle <> 'weekly' OR NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
  IF NEW.status = 'approved' THEN
    SELECT * INTO rq FROM public.cash_requests
     WHERE branch_id = NEW.branch_id AND week_ending = NEW.period_end AND status NOT IN ('cancelled', 'rejected') FOR UPDATE;
    IF FOUND AND rq.status NOT IN ('draft', 'submitted') THEN
      RAISE EXCEPTION 'The weekly cash request for % has already been sent — the casual wages can''t be added to it', to_char(NEW.period_end, 'DD Mon YYYY') USING ERRCODE = '23514';
    END IF;
    IF NOT FOUND THEN
      INSERT INTO public.cash_requests (organization_id, branch_id, week_ending, prepared_by, notes)
      VALUES (NEW.organization_id, NEW.branch_id, NEW.period_end, auth.uid(), 'Started from the casuals'' pay sheet')
      RETURNING * INTO rq;
    END IF;
    SELECT coalesce(sum(amount), 0) INTO tot FROM public.pay_sheet_lines WHERE sheet_id = NEW.id;
    SELECT id INTO cat FROM public.expense_categories WHERE organization_id = NEW.organization_id AND name ILIKE 'wages' LIMIT 1;
    SELECT coalesce(min(line_no), 1) - 1 INTO ln FROM public.cash_request_lines WHERE request_id = rq.id;
    INSERT INTO public.cash_request_lines (organization_id, request_id, line_no, description, amount, category_id, pay_sheet_id)
    VALUES (NEW.organization_id, rq.id, ln, 'Casual wages · ' || to_char(NEW.period_start, 'DD Mon') || ' – ' || to_char(NEW.period_end, 'DD Mon YYYY'), round(tot, 2), cat, NEW.id)
    ON CONFLICT (pay_sheet_id) WHERE pay_sheet_id IS NOT NULL DO UPDATE SET amount = EXCLUDED.amount, request_id = EXCLUDED.request_id;
  ELSIF OLD.status = 'approved' AND NEW.status IN ('draft', 'void') THEN
    DELETE FROM public.cash_request_lines l USING public.cash_requests r
     WHERE l.pay_sheet_id = NEW.id AND r.id = l.request_id AND r.status IN ('draft', 'submitted');
  END IF;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.reopen_cash_request(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r public.cash_requests;
BEGIN
  SELECT * INTO r FROM public.cash_requests WHERE id = p_id AND organization_id = public.get_my_org_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('cash.request', r.branch_id, NULL) THEN
    RAISE EXCEPTION 'You can''t change weekly cash at this branch' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'cancelled' THEN RAISE EXCEPTION 'Only a cancelled request can be used again' USING ERRCODE = '23514'; END IF;
  IF EXISTS (SELECT 1 FROM public.cash_requests WHERE branch_id = r.branch_id AND week_ending = r.week_ending AND id <> r.id AND status NOT IN ('cancelled', 'rejected')) THEN
    RAISE EXCEPTION 'The week of % already has a request — delete or cancel that one first', to_char(r.week_ending, 'DD Mon YYYY') USING ERRCODE = '23505';
  END IF;
  UPDATE public.cash_requests SET status = 'draft', submitted_by = NULL, submitted_at = NULL, sent_by = NULL, sent_at = NULL, decided_by = NULL, decided_at = NULL, decision_note = NULL WHERE id = p_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.save_cash_request(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  org uuid := public.get_my_org_id();
  rid uuid := nullif(p->>'id', '')::uuid;
  r   public.cash_requests;
  br  uuid := nullif(p->>'branch_id', '')::uuid;
  wk  date := nullif(p->>'week_ending', '')::date;
  x   jsonb;
  n   int := 0;
BEGIN
  IF rid IS NOT NULL THEN
    SELECT * INTO r FROM public.cash_requests WHERE id = rid AND organization_id = org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Request not found' USING ERRCODE = '23514'; END IF;
    -- 169: a submitted request is the branch manager's to check and edit
    IF NOT (r.status = 'draft' OR (r.status = 'submitted' AND public.has_permission_at('cash.branch_approve', r.branch_id, NULL))) THEN
      RAISE EXCEPTION 'Only a draft can be changed — it has been sent' USING ERRCODE = '23514';
    END IF;
    br := r.branch_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = br AND organization_id = org) THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('cash.request', br, NULL) THEN RAISE EXCEPTION 'You can''t prepare cash requests at this branch' USING ERRCODE = '42501'; END IF;
  IF wk IS NULL OR extract(isodow FROM wk) <> 6 THEN RAISE EXCEPTION 'Choose the Saturday the week ends' USING ERRCODE = '23514'; END IF;
  IF (jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') = 0)
     AND NOT EXISTS (SELECT 1 FROM public.cash_request_lines WHERE request_id = rid AND pay_sheet_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Add what is needed' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cash_requests WHERE branch_id = br AND week_ending = wk AND status NOT IN ('cancelled', 'rejected') AND id IS DISTINCT FROM rid) THEN
    RAISE EXCEPTION 'There is already a request for the week ending %', wk USING ERRCODE = '23514';
  END IF;
  IF rid IS NULL THEN
    INSERT INTO public.cash_requests (organization_id, branch_id, week_ending, pay_bank, pay_account_no, pay_account_name, opening_balance, notes, source, prepared_by, last_week)
    VALUES (org, br, wk, nullif(btrim(p->>'pay_bank'), ''), nullif(btrim(p->>'pay_account_no'), ''), nullif(btrim(p->>'pay_account_name'), ''),
            nullif(p->>'opening_balance', '')::numeric, nullif(btrim(p->>'notes'), ''), coalesce(nullif(p->>'source', ''), 'app'), auth.uid(),
            CASE WHEN jsonb_typeof(p->'last_week') = 'object' THEN p->'last_week' END)
    RETURNING id INTO rid;
  ELSE
    UPDATE public.cash_requests SET week_ending = wk, pay_bank = nullif(btrim(p->>'pay_bank'), ''), pay_account_no = nullif(btrim(p->>'pay_account_no'), ''),
           pay_account_name = nullif(btrim(p->>'pay_account_name'), ''), opening_balance = nullif(p->>'opening_balance', '')::numeric,
           notes = nullif(btrim(p->>'notes'), ''),
           last_week = CASE WHEN p ? 'last_week' THEN CASE WHEN jsonb_typeof(p->'last_week') = 'object' THEN p->'last_week' END ELSE last_week END
     WHERE id = rid;
    DELETE FROM public.cash_request_lines WHERE request_id = rid AND pay_sheet_id IS NULL;   -- the casual wages line stays (115)
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) LOOP
    n := n + 1;
    IF nullif(btrim(x->>'description'), '') IS NULL THEN RAISE EXCEPTION 'Line %: say what it is for', n USING ERRCODE = '23514'; END IF;
    IF nullif(x->>'amount', '')::numeric IS NULL OR (x->>'amount')::numeric < 0 THEN RAISE EXCEPTION 'Line %: enter the amount', n USING ERRCODE = '23514'; END IF;
    INSERT INTO public.cash_request_lines (organization_id, request_id, line_no, description, quantity, unit, amount, category_id, note)
    VALUES (org, rid, n, btrim(x->>'description'), nullif(x->>'quantity', '')::numeric, nullif(btrim(x->>'unit'), ''), round((x->>'amount')::numeric, 2),
            nullif(x->>'category_id', '')::uuid, nullif(btrim(x->>'note'), ''));
  END LOOP;
  RETURN rid;
END;
$function$
;
