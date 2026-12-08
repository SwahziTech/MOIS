-- ============================================================
-- 155 — employees' pay from the take-home (2026-12-09, the user)
--   salary − NSSF (10%) − PAYE (TRA bands on salary − NSSF) = the month's take-home.
--   Mid-month: 50% of the salary, no NSSF or PAYE (unchanged). Month end: the take-home × days attended ÷ that
--   month's working days, less the mid-month payment, less deductions, plus additions and overtime (untaxed).
--   NSSF and PAYE are always on the full salary; missed days only reduce the take-home.
--   e.g. 400,000: NSSF 40,000, PAYE 7,200, take-home 352,800; 20 of 26 days → 271,385 − 200,000 = 71,385.
--   A month's working days: its days less the rest day (Sunday) and Tanzania's public holidays — the same list the
--   attendance page uses (lib/holidays.js), now also in the database.
--   Casual weekly pay is unchanged: days × the day's rate − deductions (makato) + additions. Drafts recalculate;
--   approved and paid sheets never change.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.public_holidays (
  day  date PRIMARY KEY,
  name text NOT NULL
);
ALTER TABLE public.public_holidays ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "public_holidays: read" ON public.public_holidays;
CREATE POLICY "public_holidays: read" ON public.public_holidays FOR SELECT USING (auth.uid() IS NOT NULL);
REVOKE ALL ON public.public_holidays FROM anon;
INSERT INTO public.public_holidays (day, name) VALUES
  ('2026-01-01', 'New Year''s Day'),
  ('2026-01-12', 'Zanzibar Revolution Day'),
  ('2026-04-07', 'Karume Day'),
  ('2026-04-26', 'Union Day'),
  ('2026-05-01', 'Workers'' Day'),
  ('2026-07-07', 'Saba Saba'),
  ('2026-08-08', 'Nane Nane'),
  ('2026-10-14', 'Nyerere Day'),
  ('2026-12-09', 'Independence Day'),
  ('2026-12-25', 'Christmas Day'),
  ('2026-12-26', 'Boxing Day'),
  ('2026-04-03', 'Good Friday'),
  ('2026-04-06', 'Easter Monday'),
  ('2026-03-20', 'Eid al-Fitr'),
  ('2026-05-27', 'Eid al-Adha'),
  ('2026-08-26', 'Maulid'),
  ('2027-01-01', 'New Year''s Day'),
  ('2027-01-12', 'Zanzibar Revolution Day'),
  ('2027-04-07', 'Karume Day'),
  ('2027-04-26', 'Union Day'),
  ('2027-05-01', 'Workers'' Day'),
  ('2027-07-07', 'Saba Saba'),
  ('2027-08-08', 'Nane Nane'),
  ('2027-10-14', 'Nyerere Day'),
  ('2027-12-09', 'Independence Day'),
  ('2027-12-25', 'Christmas Day'),
  ('2027-12-26', 'Boxing Day'),
  ('2027-03-26', 'Good Friday'),
  ('2027-03-29', 'Easter Monday'),
  ('2027-03-10', 'Eid al-Fitr'),
  ('2027-05-17', 'Eid al-Adha'),
  ('2027-08-15', 'Maulid'),
  ('2028-01-01', 'New Year''s Day'),
  ('2028-01-12', 'Zanzibar Revolution Day'),
  ('2028-04-07', 'Karume Day'),
  ('2028-04-26', 'Union Day'),
  ('2028-05-01', 'Workers'' Day'),
  ('2028-07-07', 'Saba Saba'),
  ('2028-08-08', 'Nane Nane'),
  ('2028-10-14', 'Nyerere Day'),
  ('2028-12-09', 'Independence Day'),
  ('2028-12-25', 'Christmas Day'),
  ('2028-12-26', 'Boxing Day'),
  ('2028-04-14', 'Good Friday'),
  ('2028-04-17', 'Easter Monday'),
  ('2028-02-27', 'Eid al-Fitr'),
  ('2028-05-05', 'Eid al-Adha'),
  ('2028-08-03', 'Maulid')
ON CONFLICT (day) DO UPDATE SET name = EXCLUDED.name;

-- the working days of the month that p_month falls in
CREATE OR REPLACE FUNCTION public.month_work_days(p_org uuid, p_month date)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT greatest(count(*), 1)::numeric
  FROM generate_series(date_trunc('month', p_month)::date, (date_trunc('month', p_month) + interval '1 month - 1 day')::date, interval '1 day') g(d)
  WHERE NOT public.is_rest_day(p_org, g.d::date)
    AND NOT EXISTS (SELECT 1 FROM public.public_holidays h WHERE h.day = g.d::date)
$$;
GRANT EXECUTE ON FUNCTION public.month_work_days(uuid, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.fill_pay_sheet_lines(p_sheet uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  ps     public.pay_sheets;
  cfg    public.payroll_settings;
  wd     numeric;
  mstart date;
  half   text;
  mwd    numeric;
BEGIN
  SELECT * INTO ps FROM public.pay_sheets WHERE id = p_sheet;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO cfg FROM public.payroll_settings WHERE organization_id = ps.organization_id;
  cfg.first_half_mode := coalesce(cfg.first_half_mode, 'advance');
  cfg.first_half_pct  := coalesce(cfg.first_half_pct, 50);
  cfg.month_pay_basis := coalesce(cfg.month_pay_basis, 'attendance');
  wd := public.work_days_a_month(ps.organization_id);
  mstart := date_trunc('month', ps.period_start)::date;
  mwd := public.month_work_days(ps.organization_id, mstart);   -- this month's working days (155)
  half := CASE WHEN ps.cycle <> 'fortnightly' THEN NULL
               WHEN ps.period_start = mstart AND ps.period_end < (mstart + interval '1 month')::date - 1 THEN 'first'
               WHEN ps.period_start > mstart AND date_trunc('month', ps.period_end)::date = mstart THEN 'second' END;

  INSERT INTO public.pay_sheet_lines (organization_id, sheet_id, staff_id, pay_basis, days, rate, base, amount, part, first_payment, overtime)
  SELECT ps.organization_id, ps.id, st.id, b.basis, d.days, st.pay_rate, x.base, x.base, pt.part, x.first, x.ot
  FROM public.staff st
  CROSS JOIN LATERAL (SELECT coalesce(st.pay_basis, CASE st.kind WHEN 'employed' THEN 'monthly' ELSE 'daily' END) AS basis,
                             coalesce(st.pay_cycle, CASE st.kind WHEN 'employed' THEN 'fortnightly' ELSE 'weekly' END) AS cycle) b
  LEFT JOIN LATERAL (SELECT sum(a.day_fraction) AS days FROM public.staff_attendance a
                     WHERE a.staff_id = st.id AND a.work_date BETWEEN ps.period_start AND ps.period_end AND NOT public.is_rest_day(ps.organization_id, a.work_date)) d ON true
  LEFT JOIN LATERAL (SELECT sum(a.day_fraction) AS days FROM public.staff_attendance a
                     WHERE a.staff_id = st.id AND a.work_date BETWEEN mstart AND ps.period_end AND NOT public.is_rest_day(ps.organization_id, a.work_date)) md ON true
  -- overtime: on the month's last payment for salaried staff paid twice a month (none on the advance), else in the period
  LEFT JOIN LATERAL (SELECT sum(o.amount) AS amount FROM public.staff_overtime o
                     WHERE o.staff_id = st.id AND o.status = 'recorded' AND o.paid_on IS NULL   -- paid directly: not on the sheet (114)
                       AND o.work_date BETWEEN CASE WHEN half = 'second' THEN mstart ELSE ps.period_start END AND ps.period_end) ot ON true
  LEFT JOIN LATERAL (SELECT sum(l.amount) AS paid FROM public.pay_sheet_lines l JOIN public.pay_sheets f ON f.id = l.sheet_id
                     WHERE l.staff_id = st.id AND l.part = 'advance' AND f.id <> ps.id AND f.branch_id = ps.branch_id AND f.cycle = 'fortnightly'
                       AND f.status <> 'void' AND f.period_start = mstart) fp ON true
  -- 155: the month's NSSF and PAYE on the full salary, so attendance only reduces the take-home
  LEFT JOIN LATERAL (SELECT
      (SELECT r.rate FROM public.statutory_rates r WHERE r.organization_id = ps.organization_id AND r.code = 'nssf_employee' AND r.status = 'active' AND r.effective_from <= ps.period_end ORDER BY r.effective_from DESC LIMIT 1) AS ne,
      (SELECT r.bands FROM public.statutory_rates r WHERE r.organization_id = ps.organization_id AND r.code = 'paye' AND r.status = 'active' AND r.effective_from <= ps.period_end ORDER BY r.effective_from DESC LIMIT 1) AS pb) sr ON true
  CROSS JOIN LATERAL (SELECT CASE WHEN st.kind = 'employed' AND coalesce(st.statutory, true) THEN round(coalesce(st.pay_rate, 0) * coalesce(sr.ne, 0) / 100, 2) ELSE 0 END AS nssf) n1
  CROSS JOIN LATERAL (SELECT CASE WHEN st.kind = 'employed' AND coalesce(st.statutory, true) AND sr.pb IS NOT NULL
                                  THEN round(public.paye_monthly(greatest(coalesce(st.pay_rate, 0) - n1.nssf, 0), sr.pb), 2) ELSE 0 END AS paye) p1
  CROSS JOIN LATERAL (SELECT CASE WHEN b.basis = 'monthly' AND half = 'first' THEN 'advance'
                                  WHEN b.basis = 'monthly' AND half = 'second' THEN 'balance' END AS part) pt
  CROSS JOIN LATERAL (SELECT
      round(coalesce(CASE
        WHEN b.basis = 'daily' THEN coalesce(d.days, 0) * st.pay_rate
        WHEN pt.part = 'advance' THEN cfg.first_half_pct / 100
             * CASE cfg.first_half_mode WHEN 'advance' THEN st.pay_rate ELSE coalesce(d.days, 0) * st.pay_rate / wd END
        WHEN pt.part = 'balance' OR ps.cycle = 'monthly' THEN
             CASE cfg.month_pay_basis WHEN 'salary' THEN st.pay_rate
                  -- 155: days attended × take-home ÷ this month's working days, NSSF and PAYE (on the full salary) on top
                  ELSE coalesce(CASE WHEN pt.part = 'balance' THEN md.days ELSE d.days END, 0) * (st.pay_rate - n1.nssf - p1.paye) / mwd + n1.nssf + p1.paye END
        ELSE coalesce(d.days, 0) * st.pay_rate / wd END, 0), 2) AS base,
      CASE WHEN pt.part = 'balance' THEN coalesce(fp.paid, 0) ELSE 0 END AS first,
      CASE WHEN pt.part = 'advance' THEN 0 ELSE coalesce(ot.amount, 0) END AS ot) x
  WHERE st.branch_id = ps.branch_id
    AND b.cycle = ps.cycle
    AND (st.started_on IS NULL OR st.started_on <= ps.period_end)
    AND (st.status = 'active' OR st.left_on >= ps.period_start OR d.days > 0)
    AND (coalesce(d.days, 0) > 0
         OR (coalesce(ot.amount, 0) > 0 AND coalesce(pt.part, '') <> 'advance')
         OR (pt.part = 'advance' AND cfg.first_half_mode = 'advance')
         OR (b.basis = 'monthly' AND (pt.part = 'balance' OR ps.cycle = 'monthly')
             AND (cfg.month_pay_basis = 'salary' OR coalesce(md.days, 0) > 0 OR coalesce(fp.paid, 0) > 0)));
  PERFORM public.compute_pay_sheet(p_sheet);
END;
$function$;

CREATE OR REPLACE FUNCTION public.compute_pay_sheet(p_sheet uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s       public.pay_sheets;
  per     numeric;
  r_paye  public.statutory_rates;
  r_ne    public.statutory_rates;
  r_nr    public.statutory_rates;
  r_wcf   public.statutory_rates;
  r_sdl   public.statutory_rates;
  heads   integer;
  sdl_on  boolean;
  unver   text[] := '{}';
  ln      public.pay_sheet_lines;
  adv     record;
  avail   numeric;
  took    numeric;
  t       numeric;
BEGIN
  SELECT * INTO s FROM public.pay_sheets WHERE id = p_sheet;
  IF NOT FOUND OR s.status <> 'draft' THEN RETURN; END IF;
  per := CASE s.cycle WHEN 'monthly' THEN 1 WHEN 'fortnightly' THEN 2 ELSE 4 END;   -- periods a month
  SELECT * INTO r_paye FROM public.statutory_rates WHERE organization_id = s.organization_id AND code = 'paye' AND status = 'active' AND effective_from <= s.period_end ORDER BY effective_from DESC LIMIT 1;
  SELECT * INTO r_ne FROM public.statutory_rates WHERE organization_id = s.organization_id AND code = 'nssf_employee' AND status = 'active' AND effective_from <= s.period_end ORDER BY effective_from DESC LIMIT 1;
  SELECT * INTO r_nr FROM public.statutory_rates WHERE organization_id = s.organization_id AND code = 'nssf_employer' AND status = 'active' AND effective_from <= s.period_end ORDER BY effective_from DESC LIMIT 1;
  SELECT * INTO r_wcf FROM public.statutory_rates WHERE organization_id = s.organization_id AND code = 'wcf' AND status = 'active' AND effective_from <= s.period_end ORDER BY effective_from DESC LIMIT 1;
  SELECT * INTO r_sdl FROM public.statutory_rates WHERE organization_id = s.organization_id AND code = 'sdl' AND status = 'active' AND effective_from <= s.period_end ORDER BY effective_from DESC LIMIT 1;

  -- the first payment of the month (an advance) carries no deductions (091)
  UPDATE public.pay_sheet_lines l SET statutory = (st.kind = 'employed' AND coalesce(st.statutory, true)) AND coalesce(l.part, '') <> 'advance', gross = l.base + l.additions + l.overtime
  FROM public.staff st WHERE st.id = l.staff_id AND l.sheet_id = s.id;

  -- SDL: the employer's staff over the period (all branches), casuals only when they count
  SELECT count(*) INTO heads FROM public.staff st
  WHERE st.organization_id = s.organization_id
    AND (st.started_on IS NULL OR st.started_on <= s.period_end)
    AND (st.status = 'active' OR st.left_on >= s.period_start)
    AND ((st.kind = 'employed' AND coalesce(st.statutory, true)) );
  sdl_on := r_sdl.id IS NOT NULL AND heads >= coalesce(r_sdl.min_employees, 0);

  UPDATE public.pay_sheet_lines l SET
    -- NSSF: on the monthly salary, whatever was earned (099); taken on the month's last payment
    nssf_employee = CASE WHEN l.statutory THEN round((CASE WHEN l.pay_basis = 'monthly' AND l.rate IS NOT NULL AND (l.part = 'balance' OR s.cycle = 'monthly') THEN l.rate ELSE l.gross END) * coalesce(r_ne.rate, 0) / 100, 2) ELSE 0 END,
    nssf_employer = CASE WHEN l.statutory THEN round((CASE WHEN l.pay_basis = 'monthly' AND l.rate IS NOT NULL AND (l.part = 'balance' OR s.cycle = 'monthly') THEN l.rate ELSE l.gross END) * coalesce(r_nr.rate, 0) / 100, 2) ELSE 0 END,
    wcf           = CASE WHEN l.statutory THEN round(l.gross * coalesce(r_wcf.rate, 0) / 100, 2) ELSE 0 END,
    sdl           = CASE WHEN sdl_on AND l.statutory THEN round(l.gross * r_sdl.rate / 100, 2) ELSE 0 END
  WHERE l.sheet_id = s.id;
  UPDATE public.pay_sheet_lines l SET
    -- the second payment's gross is the whole month: taxed as a month (091)
    paye = CASE WHEN l.statutory AND r_paye.id IS NOT NULL AND l.pay_basis = 'monthly' AND l.rate IS NOT NULL AND (l.part = 'balance' OR s.cycle = 'monthly')
                   THEN round(public.paye_monthly(greatest(l.rate - l.nssf_employee, 0), r_paye.bands), 2)   -- 155: on the full salary
                 WHEN l.statutory AND r_paye.id IS NOT NULL THEN round(public.paye_monthly(greatest(l.gross - l.nssf_employee, 0) * CASE WHEN l.part = 'balance' THEN 1 ELSE per END, r_paye.bands)
                                                                     / CASE WHEN l.part = 'balance' THEN 1 ELSE per END, 2) ELSE 0 END
  WHERE l.sheet_id = s.id;
  -- advances and loans (090): the oldest first, an instalment a sheet (or all that's left), never more than the pay left
  DELETE FROM public.pay_sheet_advance_recoveries WHERE sheet_id = s.id;
  FOR ln IN SELECT * FROM public.pay_sheet_lines WHERE sheet_id = s.id LOOP
    avail := greatest(ln.gross - ln.nssf_employee - ln.paye - ln.deductions - ln.first_payment, 0);
    took := 0;
    FOR adv IN SELECT a.id, a.installment,
                      a.amount - coalesce((SELECT sum(r.amount) FROM public.pay_sheet_advance_recoveries r JOIN public.pay_sheets ps ON ps.id = r.sheet_id
                                           WHERE r.advance_id = a.id AND ps.status <> 'void'), 0) AS left_amt
               FROM public.staff_advances a
               WHERE a.staff_id = ln.staff_id AND a.status = 'active' AND a.given_on <= s.period_end
               ORDER BY a.given_on, a.created_at LOOP
      EXIT WHEN avail - took <= 0;
      t := round(least(coalesce(adv.installment, adv.left_amt), adv.left_amt, avail - took), 2);
      IF t > 0 THEN
        INSERT INTO public.pay_sheet_advance_recoveries (organization_id, sheet_id, line_id, advance_id, amount)
        VALUES (s.organization_id, s.id, ln.id, adv.id, t);
        took := took + t;
      END IF;
    END LOOP;
    UPDATE public.pay_sheet_lines SET advance_deductions = took WHERE id = ln.id;
  END LOOP;
  UPDATE public.pay_sheet_lines l SET amount = greatest(l.gross - l.nssf_employee - l.paye - l.deductions - l.first_payment - l.advance_deductions, 0) WHERE l.sheet_id = s.id;

  -- the rates that touched this sheet and aren't confirmed
  IF EXISTS (SELECT 1 FROM public.pay_sheet_lines WHERE sheet_id = s.id AND statutory) THEN
    unver := array_remove(ARRAY[
      CASE WHEN r_paye.id IS NOT NULL AND r_paye.verified_at IS NULL THEN 'paye' END,
      CASE WHEN r_ne.id IS NOT NULL AND r_ne.verified_at IS NULL THEN 'nssf_employee' END,
      CASE WHEN r_nr.id IS NOT NULL AND r_nr.verified_at IS NULL THEN 'nssf_employer' END,
      CASE WHEN r_wcf.id IS NOT NULL AND r_wcf.verified_at IS NULL THEN 'wcf' END], NULL);
  END IF;
  IF EXISTS (SELECT 1 FROM public.pay_sheet_lines WHERE sheet_id = s.id AND sdl > 0) AND r_sdl.verified_at IS NULL THEN unver := unver || 'sdl'; END IF;

  UPDATE public.pay_sheets SET
    total = coalesce((SELECT sum(amount) FROM public.pay_sheet_lines WHERE sheet_id = s.id), 0),
    gross_total = coalesce((SELECT sum(gross) FROM public.pay_sheet_lines WHERE sheet_id = s.id), 0),
    employee_statutory = coalesce((SELECT sum(nssf_employee + paye) FROM public.pay_sheet_lines WHERE sheet_id = s.id), 0),
    employer_statutory = coalesce((SELECT sum(nssf_employer + wcf + sdl) FROM public.pay_sheet_lines WHERE sheet_id = s.id), 0),
    rates_unverified = unver
  WHERE id = s.id;
  -- a first half changed: the month's second half (a draft) takes the new first payment
  IF s.cycle = 'fortnightly' AND s.period_start = date_trunc('month', s.period_start)::date THEN
    PERFORM public.refill_pay_sheet(x.id) FROM public.pay_sheets x
    WHERE x.branch_id = s.branch_id AND x.cycle = 'fortnightly' AND x.status = 'draft' AND x.id <> s.id
      AND x.period_start > s.period_end AND date_trunc('month', x.period_start) = date_trunc('month', s.period_start);
  END IF;
END;
$function$;

-- recalculate the open (draft) sheets
DO $$ DECLARE x uuid; BEGIN
  FOR x IN SELECT id FROM public.pay_sheets WHERE status = 'draft' LOOP PERFORM public.refill_pay_sheet(x); END LOOP;
END $$;
