-- ============================================================
-- 161 — The first payment carries its own overtime and deductions
-- ============================================================
-- SwahziTech, 2026-12-14 (the user): the pay window splits the month in two — the first payment
-- (1st–15th: the advance, attendance, deductions, overtime) and the month end (16th–end: NSSF and
-- PAYE). Other deductions may be added on the first payment; overtime worked 1st–15th is paid with it.
--
--   * overtime 1st–15th goes on the first payment (it was all on the month end);
--   * the month end takes off only the SALARY paid with the first payment (its base), not what was
--     handed over — so a deduction taken on the 15th stays taken, and overtime paid then isn't taken
--     back; the month end's overtime is the month's less what the first payment already carried
--     (a month whose first payment was made before this change still pays its 1st–15th overtime at the end).
-- The live fill_pay_sheet_lines (155) with these pieces changed; fails if it changed since.
-- ============================================================
DO $$
DECLARE
  def text;
  pairs text[][] := ARRAY[
    ARRAY['LEFT JOIN LATERAL (SELECT sum(l.amount) AS paid FROM public.pay_sheet_lines l',
          'LEFT JOIN LATERAL (SELECT sum(l.base) AS paid, sum(l.overtime) AS ot FROM public.pay_sheet_lines l'],
    ARRAY['CASE WHEN pt.part = ''advance'' THEN 0 ELSE coalesce(ot.amount, 0) END AS ot',
          'CASE WHEN pt.part = ''balance'' THEN greatest(coalesce(ot.amount, 0) - coalesce(fp.ot, 0), 0) ELSE coalesce(ot.amount, 0) END AS ot'],
    ARRAY['OR (coalesce(ot.amount, 0) > 0 AND coalesce(pt.part, '''') <> ''advance'')',
          'OR coalesce(ot.amount, 0) > 0']];
  i int;
BEGIN
  def := pg_get_functiondef('public.fill_pay_sheet_lines(uuid)'::regprocedure);
  FOR i IN 1 .. array_length(pairs, 1) LOOP
    IF position(pairs[i][1] IN def) = 0 THEN
      RAISE EXCEPTION '161: piece % of fill_pay_sheet_lines not found — function changed since 155', i;
    END IF;
    def := replace(def, pairs[i][1], pairs[i][2]);
  END LOOP;
  EXECUTE def;
END;
$$;
