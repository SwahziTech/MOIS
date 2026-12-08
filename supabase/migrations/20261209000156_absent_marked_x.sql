-- ============================================================
-- 156 — absent days marked X (2026-12-09, the user)
--   An absent day is marked on Attendance (double-click, or hold on a phone) and kept as day_fraction 0, so every
--   sum of days stays right; "present" (who worked, for batches) skips it, and it never earns rest-day pay.
--   A past month's empty working days can be marked X at once (mark_month_absent): from the start of the month (or
--   the day the person started) to its end (or the day they left), Sundays and public holidays left out.
-- ============================================================

ALTER TABLE public.staff_attendance DROP CONSTRAINT IF EXISTS staff_attendance_day_fraction_check;
ALTER TABLE public.staff_attendance ADD CONSTRAINT staff_attendance_day_fraction_check CHECK (day_fraction IN (0, 0.5, 1));

CREATE OR REPLACE FUNCTION public.set_attendance(p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  st  public.staff;
  dt  date := nullif(p->>'work_date', '')::date;
  fr  numeric := coalesce(nullif(p->>'day_fraction', '')::numeric, 1);
  absent boolean := coalesce((p->>'absent')::boolean, false);   -- 156: X, absent (kept as 0)
BEGIN
  SELECT * INTO st FROM public.staff WHERE id = (p->>'staff_id')::uuid AND organization_id = public.get_my_org_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'Staff member not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('payroll.record', st.branch_id, NULL) THEN RAISE EXCEPTION 'You can''t mark attendance at this branch' USING ERRCODE = '42501'; END IF;
  IF dt IS NULL THEN RAISE EXCEPTION 'Choose the day' USING ERRCODE = '23514'; END IF;
  IF dt > public.org_today(st.organization_id) THEN RAISE EXCEPTION 'The date can''t be in the future' USING ERRCODE = '23514'; END IF;
  IF fr NOT IN (0, 0.5, 1) THEN RAISE EXCEPTION 'A day is worked in full or half' USING ERRCODE = '23514'; END IF;
  IF EXISTS (SELECT 1 FROM public.pay_sheets s
             WHERE s.branch_id = st.branch_id AND s.status IN ('approved', 'paid') AND dt BETWEEN s.period_start AND s.period_end
               AND (s.cycle = public.cycle_of_staff(st)
                    OR EXISTS (SELECT 1 FROM public.pay_sheet_lines l WHERE l.sheet_id = s.id AND l.staff_id = st.id))) THEN
    RAISE EXCEPTION 'That day''s pay sheet is approved — attendance can''t change' USING ERRCODE = '23514';
  END IF;
  IF absent THEN
    INSERT INTO public.staff_attendance (organization_id, branch_id, staff_id, work_date, day_fraction, recorded_by)
    VALUES (st.organization_id, st.branch_id, st.id, dt, 0, auth.uid())
    ON CONFLICT (staff_id, work_date) DO UPDATE SET day_fraction = 0, recorded_by = EXCLUDED.recorded_by;
  ELSIF fr = 0 THEN
    DELETE FROM public.staff_attendance WHERE staff_id = st.id AND work_date = dt;
  ELSE
    INSERT INTO public.staff_attendance (organization_id, branch_id, staff_id, work_date, day_fraction, recorded_by)
    VALUES (st.organization_id, st.branch_id, st.id, dt, fr, auth.uid())
    ON CONFLICT (staff_id, work_date) DO UPDATE SET day_fraction = EXCLUDED.day_fraction, recorded_by = EXCLUDED.recorded_by;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.attendance_rest_day()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  a    public.staff_attendance := coalesce(NEW, OLD);
  st   public.staff;
  rate numeric;
  pay  numeric;
BEGIN
  IF NOT public.is_rest_day(a.organization_id, a.work_date) THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN
    UPDATE public.staff_overtime SET status = 'void' WHERE staff_id = a.staff_id AND work_date = a.work_date AND kind = 'rest_day' AND status = 'recorded';
    RETURN NULL;
  END IF;
  -- 156: an X (absent) on a rest day earns nothing — no rest-day pay, and any earlier one goes
  IF a.day_fraction = 0 THEN
    UPDATE public.staff_overtime SET status = 'void' WHERE staff_id = a.staff_id AND work_date = a.work_date AND kind = 'rest_day' AND status = 'recorded';
    RETURN NULL;
  END IF;
  SELECT * INTO st FROM public.staff WHERE id = a.staff_id;
  rate := coalesce((SELECT rest_day_rate FROM public.payroll_settings WHERE organization_id = a.organization_id), 2);
  pay := round(a.day_fraction * rate * coalesce(st.pay_rate, 0)
               / CASE coalesce(st.pay_basis, CASE st.kind WHEN 'employed' THEN 'monthly' ELSE 'daily' END) WHEN 'daily' THEN 1 ELSE public.work_days_a_month(a.organization_id) END, 2);
  INSERT INTO public.staff_overtime (organization_id, branch_id, staff_id, work_date, kind, amount, created_by)
  VALUES (a.organization_id, a.branch_id, a.staff_id, a.work_date, 'rest_day', pay, a.recorded_by)
  ON CONFLICT (staff_id, work_date) WHERE kind = 'rest_day' AND status = 'recorded'
  DO UPDATE SET amount = CASE WHEN public.staff_overtime.edited THEN public.staff_overtime.amount ELSE EXCLUDED.amount END;
  RETURN NULL;
END;
$function$;

-- present means worked: an X is not presence
CREATE OR REPLACE VIEW public.production_presence AS
SELECT staff_id, branch_id, work_date, day_fraction FROM public.staff_attendance a
WHERE organization_id = public.get_my_org_id() AND day_fraction > 0;

-- a past month's empty working days → X, for one kind of staff at a branch; returns how many were marked
CREATE OR REPLACE FUNCTION public.mark_month_absent(p_branch uuid, p_month date, p_kind text DEFAULT 'employed')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  org uuid := public.get_my_org_id();
  m0  date := date_trunc('month', p_month)::date;
  m1  date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  n   integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch AND organization_id = org) THEN RAISE EXCEPTION 'Branch not found' USING ERRCODE = '23514'; END IF;
  IF NOT public.has_permission_at('payroll.record', p_branch, NULL) THEN RAISE EXCEPTION 'You can''t mark attendance at this branch' USING ERRCODE = '42501'; END IF;
  IF m1 >= public.org_today(org) THEN RAISE EXCEPTION 'Only a month that has ended' USING ERRCODE = '23514'; END IF;
  INSERT INTO public.staff_attendance (organization_id, branch_id, staff_id, work_date, day_fraction, recorded_by)
  SELECT org, p_branch, st.id, g.d::date, 0, auth.uid()
  FROM public.staff st
  CROSS JOIN generate_series(m0, m1, interval '1 day') g(d)
  WHERE st.organization_id = org AND st.branch_id = p_branch
    AND (CASE WHEN p_kind = 'employed' THEN st.kind = 'employed' ELSE st.kind IS DISTINCT FROM 'employed' END)
    AND (st.started_on IS NULL OR st.started_on <= g.d::date)
    AND (st.status = 'active' OR (st.left_on IS NOT NULL AND st.left_on >= g.d::date))
    AND NOT public.is_rest_day(org, g.d::date)
    AND NOT EXISTS (SELECT 1 FROM public.public_holidays h WHERE h.day = g.d::date)
    AND NOT EXISTS (SELECT 1 FROM public.staff_attendance a WHERE a.staff_id = st.id AND a.work_date = g.d::date)
    -- never into an approved or paid pay sheet
    AND NOT EXISTS (SELECT 1 FROM public.pay_sheets s WHERE s.branch_id = p_branch AND s.status IN ('approved', 'paid')
                    AND g.d::date BETWEEN s.period_start AND s.period_end AND s.cycle = public.cycle_of_staff(st))
  ON CONFLICT (staff_id, work_date) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_month_absent(uuid, date, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.mark_month_absent(uuid, date, text) TO authenticated;
