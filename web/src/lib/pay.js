/*
 * An employee's month, as pay sheets work it out (154/155, 2026-12-09, the user):
 *   NSSF = rate % of the salary; PAYE = TRA monthly bands on (salary − NSSF) — the same as tra.go.tz/calculators/paye;
 *   take-home = salary − NSSF − PAYE; mid-month = 50% of the salary (no NSSF or PAYE); remaining = take-home − mid-month.
 *   Month end: remaining − missed days × take-home ÷ that month's working days − deductions + additions / overtime.
 */
export function payeMonthly(taxable, bands) {
  const bs = [...(bands || [])].map(b => ({ from: Number(b.from), rate: Number(b.rate) })).sort((a, b) => a.from - b.from);
  const t = Math.max(Number(taxable) || 0, 0);
  return bs.reduce((tax, b, i) => {
    const top = i + 1 < bs.length ? bs[i + 1].from : Infinity;
    return tax + Math.max(Math.min(t, top) - b.from, 0) * b.rate / 100;
  }, 0);
}

export function employeeMonth(salary, { nssfPct = 10, bands = [], firstPct = 50, statutory = true } = {}) {
  const s = Number(salary) || 0;
  const r2 = v => Math.round(v * 100) / 100;
  const nssf = statutory ? r2(s * nssfPct / 100) : 0;
  const paye = statutory ? r2(payeMonthly(s - nssf, bands)) : 0;
  const takeHome = r2(s - nssf - paye);
  const advance = r2(s * firstPct / 100);
  return { salary: s, nssf, paye, takeHome, advance, remaining: r2(takeHome - advance) };
}
