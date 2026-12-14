import { useEffect, useMemo, useState } from 'react';
import { StepBar } from '../PeriodBar';
import { Printer } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { formatAmount, formatMoneyShort, dateText } from '../../lib/format';
import { dbErrorMessage } from '../../lib/masterData';
import { ListToolbar } from '../ListControls';
import ErrorState from '../ErrorState';
import Modal from '../Modal';
import NumberInput from '../NumberInput';

const monthName = m => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const prevMonth = m => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
const monthEnd = m => { const x = new Date(`${m}-01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return x.toISOString().slice(0, 10); };
const n = v => Number(v || 0);
const amt = v => formatAmount(Math.round(n(v)));
const cell = v => (n(v) ? amt(v) : '');
/** PAYE on a month's taxable pay, as paye_monthly() (088): bands [{ from, rate }] */
const payeMonthly = (taxable, bands) => {
  const b = [...(bands || [])].map(x => ({ from: n(x.from), rate: n(x.rate) })).sort((x, y) => x.from - y.from);
  return b.reduce((t, x, i) => t + Math.max(Math.min(Math.max(taxable, 0), b[i + 1]?.from ?? Infinity) - x.from, 0) * x.rate / 100, 0);
};
/*
 * The month in full (2026-12-14, the user): the whole salary as if every remaining day is attended,
 * less the compulsory deductions (NSSF, PAYE) and the other ones (absence so far, typed deductions,
 * loans taken back) = take-home pay; less the salary advance paid = the balance at the month end.
 * add2/ded1/ded2: the allowance and deductions as typed, so the window works it out live.
 */
const r_lastDone = (last, byId) => !!last && byId[last.sheet_id]?.status !== 'draft';
function monthPay(r, add2 = r.additions, ded1 = r.other1, ded2 = r.other2) {
  const left1 = Math.max(r.firstBase + r.ot1 + r.add1 - ded1 - r.loans1, 0);   // the salary advance handed over
  const gross = n(r.salary) + r.add1 + add2 + r.ot1 + r.ot2;
  const compulsory = r.nssf + r.paye;
  const others = r.absence + ded1 + ded2 + r.loans1 + r.loans2;
  const takeHome = gross - compulsory - others;
  return { left1, gross, compulsory, others, total: compulsory + others, takeHome, raw: takeHome - left1 };
}
const SHEET_STATUS = { draft: 'Draft', approved: 'Approved', paid: 'Paid' };

/** where a payment stands: paid, approved, or due (by its date or already) */
function standing(sheet, dueOn, today) {
  if (sheet?.status === 'paid') return { text: `Paid ${dateText(sheet.paid_on) ?? ''}`.trim(), cls: 'text-success' };
  if (sheet?.status === 'approved') return { text: 'Approved — to pay', cls: 'text-warning' };
  return today >= dueOn ? { text: 'Due', cls: 'text-warning' } : { text: `Due ${dateText(dueOn)}`, cls: 'text-muted' };
}

/*
 * Payroll › Employees (2026-10-30): one month, one person a row — the monthly
 * salary, days attended and earned as of today, the first payment (a share of
 * the salary, 50% by default) and whether it is paid or due, NSSF (a fixed
 * share of the salary, 099, on the end-of-month payment), PAYE, other
 * deductions and the balance at the end of the month. A row opens the person
 * in full: allowance and other deductions are filled there, with their slips.
 */
export default function PayrollMonth({ staff, today, money, currency, canRecord, inBranch, SheetModal, canApprove, workDays }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState(null);
  const [personId, setPersonId] = useState(null);
  const [sortBy, setSortBy] = useState('salary_desc');   // highest salary first by default (2026-12-14)
  const from = `${month}-01`; const to = monthEnd(month);

  async function load() {
    setError('');
    const [sh, at, cfg, ra, pa, ho] = await Promise.all([
      supabase.from('pay_sheets').select('*').neq('status', 'void').neq('cycle', 'weekly').gte('period_start', from).lte('period_start', to).order('period_start'),
      supabase.from('staff_attendance').select('staff_id, day_fraction, work_date').gte('work_date', from).lte('work_date', to),
      supabase.from('payroll_settings').select('*').maybeSingle(),
      supabase.from('statutory_rates').select('rate, effective_from').eq('code', 'nssf_employee').eq('status', 'active').lte('effective_from', to).order('effective_from', { ascending: false }).limit(1),
      supabase.from('statutory_rates').select('bands, effective_from').eq('code', 'paye').eq('status', 'active').lte('effective_from', to).order('effective_from', { ascending: false }).limit(1),
      supabase.from('public_holidays').select('day').gte('day', from).lte('day', to),
    ]);
    if (sh.error || at.error) { console.error(sh.error || at.error); setError("We couldn't load payroll."); setD({ sheets: [], lines: [], days: {}, days1: {}, overtime: {}, overtime1: {}, pct: 50, nssf: 0 }); return; }
    const ot = await supabase.from('staff_overtime').select('staff_id, amount, work_date').eq('status', 'recorded').gte('work_date', from).lte('work_date', to);
    const overtime = {}; const overtime1 = {};   // the month's, and the 1st–15th's (paid with the first payment, 161)
    for (const o of ot.error ? [] : ot.data || []) {
      overtime[o.staff_id] = (overtime[o.staff_id] || 0) + n(o.amount);
      if (o.work_date <= `${month}-15`) overtime1[o.staff_id] = (overtime1[o.staff_id] || 0) + n(o.amount);
    }
    const restDay = n(cfg.data?.rest_day);   // a day worked then is overtime, not a normal day (102)
    const ids = (sh.data || []).map(s => s.id);
    const li = ids.length ? await supabase.from('pay_sheet_lines').select('*').in('sheet_id', ids) : { data: [] };
    const days = {}; const days1 = {};
    for (const a of at.data || []) if (new Date(`${a.work_date}T00:00:00Z`).getUTCDay() !== restDay) {
      days[a.staff_id] = (days[a.staff_id] || 0) + n(a.day_fraction);
      if (a.work_date <= `${month}-15`) days1[a.staff_id] = (days1[a.staff_id] || 0) + n(a.day_fraction);
    }
    // this month's working days (no rest day, no public holiday — as month_work_days, 155), and how many have passed:
    // today counts once anyone's attendance for today is in
    const hol = new Set((ho.data || []).map(h => h.day));
    const markedToday = (at.data || []).some(a => a.work_date === today);
    let mwd = 0; let elapsed = 0; let mwd1 = 0; let elapsed1 = 0;   // …1: the 1st–15th
    for (let x = new Date(`${from}T00:00:00Z`); x.toISOString().slice(0, 10) <= to; x.setUTCDate(x.getUTCDate() + 1)) {
      const ds = x.toISOString().slice(0, 10);
      if (x.getUTCDay() === restDay || hol.has(ds)) continue;
      const gone = ds < today || (ds === today && markedToday);
      mwd += 1; if (gone) elapsed += 1;
      if (ds <= `${month}-15`) { mwd1 += 1; if (gone) elapsed1 += 1; }
    }
    setD({ sheets: sh.data || [], lines: li.data || [], days, days1, overtime, overtime1, mwd: Math.max(mwd, 1), elapsed, mwd1, elapsed1, pct: n(cfg.data?.first_half_pct ?? 50), nssf: n(ra.data?.[0]?.rate),
      payeBands: pa.data?.[0]?.bands ?? null, byDays: (cfg.data?.month_pay_basis ?? 'attendance') !== 'salary' });
  }
  useEffect(() => { setD(null); load(); }, [month]); // eslint-disable-line react-hooks/exhaustive-deps

  const months = Array.from({ length: 24 }, (_, i) => { let m = today.slice(0, 7); for (let k = 0; k < i; k++) m = prevMonth(m); return m; });
  const firstDue = `${month}-15`;
  const sheetsHere = useMemo(() => (d?.sheets || []).filter(s => inBranch(s.branch_id)), [d, inBranch]);
  const rows = useMemo(() => {
    if (!d) return [];
    const byId = Object.fromEntries(d.sheets.map(s => [s.id, s]));
    const q = search.trim().toLowerCase();
    return staff.filter(s => s.kind === 'employed' && inBranch(s.branch_id)).map(s => {
      const own = d.lines.filter(l => l.staff_id === s.id && byId[l.sheet_id]);
      const first = own.find(l => l.part === 'advance');
      const last = own.find(l => l.part === 'balance' || byId[l.sheet_id].cycle === 'monthly');
      if (s.status !== 'active' && !own.length) return null;
      const salary = last?.rate ?? first?.rate ?? s.pay_rate;
      const days = d.days[s.id] || 0; const days1 = d.days1[s.id] || 0;
      // the first payment (1st–15th): the salary part, its overtime, its deductions (161)
      const planned = !first && today <= firstDue && salary != null;   // not on a sheet yet, still to come
      const firstBase = first ? n(first.base) : planned ? n(salary) * d.pct / 100 : 0;
      const ot1 = first ? n(first.overtime) : planned ? d.overtime1[s.id] || 0 : 0;
      const other1 = n(first?.deductions); const loans1 = n(first?.advance_deductions);
      const firstAmt = first ? n(first.amount) : firstBase + ot1;
      // the month end (16th–end): NSSF and PAYE come off here
      const statutory = s.statutory ?? true;
      const nssf = last ? n(last.nssf_employee) : statutory && salary != null ? n(salary) * d.nssf / 100 : 0;
      // PAYE on the full salary less NSSF (155) — worked out here until the month-end sheet is made
      const paye = last ? n(last.paye) : statutory && salary != null && d.payeBands ? Math.round(payeMonthly(n(salary) - nssf, d.payeBands)) : 0;
      // earned so far as the month end works it out (155): days × take-home ÷ working days, NSSF and PAYE on top
      const perDay = salary == null ? 0 : (n(salary) - nssf - paye) / d.mwd;
      const earned = last ? n(last.base) : salary == null ? 0 : !d.byDays ? n(salary) : days * perDay + nssf + paye;
      // absence: working days gone by and not attended (the whole month once it is over), at the day's take-home
      const monthOver = month < today.slice(0, 7);
      const counts = !d.byDays || salary == null ? 0 : 1;
      const absent1 = counts * Math.max((monthOver ? d.mwd1 : d.elapsed1) - days1, 0);
      const absent2 = counts * Math.max((monthOver ? d.mwd - d.mwd1 : d.elapsed - d.elapsed1) - (days - days1), 0);
      const absentDays = absent1 + absent2;
      const absence = absentDays * perDay;
      const add1 = n(first?.additions);
      const additions = n(last?.additions); const other2 = n(last?.deductions); const loans2 = n(last?.advance_deductions);
      const ot2 = last ? n(last.overtime) : Math.max((d.overtime[s.id] || 0) - ot1, 0);
      const advanced = last ? n(last.first_payment) : firstBase;   // the salary already paid on the 15th
      const base = { salary, firstBase, ot1, ot2, add1, additions, nssf, paye, absence, other1, other2, loans1, loans2 };
      const mp = monthPay(base);
      const done = monthOver || (!!r_lastDone(last, byId));   // final: the month is over, or the month end approved / paid
      return { s, ...base, days, days1, days2: days - days1, earned, absentDays, absent1, absent2, perDay, mwd: d.mwd, mwd1: d.mwd1, gross: mp.gross, takeHome: mp.takeHome, overtime: ot1 + ot2, ot1, ot2, nssf, paye,
        other: other1 + other2, other1, other2, loans: loans1 + loans2, loans1, loans2, advanced, firstBase, first, last,
        firstSheet: first && byId[first.sheet_id], lastSheet: last && byId[last.sheet_id], firstAmt,
        // until then the balance is what is expected if every remaining day is attended
        final: done,
        balance: last && byId[last.sheet_id].status !== 'draft' ? n(last.amount) : Math.max(mp.raw, 0), overpaid: done && mp.raw < 0 ? -mp.raw : 0 };
    }).filter(Boolean).filter(r => !q || `${r.s.full_name} ${r.s.job_title ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => {
        const byName = a.s.full_name.localeCompare(b.s.full_name);
        const [k, dir] = sortBy.split('_');
        if (k === 'name') return dir === 'asc' ? byName : -byName;
        const v = r => (k === 'salary' ? r.salary ?? -1 : k === 'days' ? r.days : r.balance);
        return (dir === 'asc' ? v(a) - v(b) : v(b) - v(a)) || byName;
      });
  }, [d, staff, search, inBranch, workDays, today, firstDue, sortBy, month]);
  const tot = k => rows.reduce((t, r) => t + n(r[k]), 0);
  const short = v => formatMoneyShort(v, currency);
  const firstPaid = rows.filter(r => r.firstSheet?.status === 'paid').reduce((t, r) => t + r.firstAmt, 0);
  const person = rows.find(r => r.s.id === personId);
  const isNow = month === today.slice(0, 7);
  const lastDue = to;

  if (error) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  return (
    <>
      <div className="mm-stats">
        <div className="mm-stat"><span className="pl-label">Monthly salaries</span><strong>{short(tot('salary'))}</strong><span className="pl-help">{rows.length} employees</span></div>
        <div className="mm-stat"><span className="pl-label">{isNow ? 'Earned as of today' : 'Earned'}</span><strong>{short(tot('earned'))}</strong><span className="pl-help">by days attended</span></div>
        <div className="mm-stat"><span className="pl-label">Salary advance ({d?.pct ?? 50}%)</span><strong>{short(tot('firstAmt'))}</strong><span className="pl-help">{short(firstPaid)} paid · {short(tot('firstAmt') - firstPaid)} due</span></div>
        <div className="mm-stat"><span className="pl-label">Balance at month end</span><strong>{short(tot('balance'))}</strong><span className="pl-help">after NSSF {short(tot('nssf'))}</span></div>
      </div>
      <ListToolbar id="payroll-search" search={search} onSearch={setSearch} placeholder="Search name…"
        sort={{ value: sortBy, onChange: setSortBy, options: [
          { value: 'salary_desc', label: 'Salary: highest → lowest (default)' }, { value: 'salary_asc', label: 'Salary: lowest → highest' },
          { value: 'name_asc', label: 'Name: A → Z' }, { value: 'name_desc', label: 'Name: Z → A' },
          { value: 'days_desc', label: 'Days: most → fewest' }, { value: 'balance_desc', label: 'Balance: highest → lowest' }] }} />
      <StepBar options={months.map((m, i) => ({ value: m, label: i === 0 ? 'This month' : i === 1 ? 'Last month' : monthName(m), note: i < 2 ? monthName(m).slice(0, 3) : '' }))} value={month} onChange={setMonth} >
          {sheetsHere.map(s => (
            <button key={s.id} type="button" className="btn btn-outline btn-sm" title="Approve, pay or void this payment" onClick={() => setOpenId(s.id)}>
              {s.period_start.endsWith('-01') && s.cycle === 'fortnightly' ? 'Salary advance' : 'End of month'} · {SHEET_STATUS[s.status]}{s.status === 'draft' && s.rates_unverified?.length ? ' · rates to verify' : ''}
            </button>
          ))}
        </StepBar>
      <div className="card"><div className="table-container">
        <table className="ps-table">
          <thead><tr><th>Name</th><th className="num">Days</th><th className="num">Salary (TZS)</th><th className="num">Earned (TZS)</th><th className="num">Allowance (TZS)</th><th className="num">Overtime (TZS)</th><th className="num">Salary advance (TZS)</th>
            <th className="num">NSSF (TZS)</th><th className="num">PAYE (TZS)</th><th className="num">Other deductions (TZS)</th><th className="num">Loans (TZS)</th><th className="num">Balance (TZS)</th></tr></thead>
          <tbody>
            {d === null ? <tr><td colSpan={12}><span className="skeleton" /></td></tr>
            : rows.length === 0 ? <tr><td colSpan={12} className="text-muted">{search ? 'Nobody matches.' : 'No employees here.'}</td></tr>
            : rows.map(r => {
              const f = r.first || r.firstAmt ? standing(r.firstSheet, firstDue, today) : { text: 'None recorded', cls: 'text-muted' };
              const b = standing(r.lastSheet, lastDue, today);
              return (
                <tr key={r.s.id} className="clickable-row" title="Open in full" onClick={() => setPersonId(r.s.id)}>
                  <td><strong>{r.s.full_name}</strong>{r.s.job_title && <div className="pl-help">{r.s.job_title}</div>}</td>
                  <td className="num">{r.days || ''}</td>
                  <td className="num">{r.salary == null ? <span className="text-warning">not set</span> : amt(r.salary)}</td>
                  <td className="num">{amt(r.earned)}</td>
                  <td className="num">{cell(r.additions)}</td>
                  <td className="num">{cell(r.overtime)}</td>
                  <td className="num">{cell(r.firstAmt)}<div className={`pl-help ${f.cls}`}>{f.text}</div></td>
                  <td className="num">{cell(r.nssf)}</td>
                  <td className="num">{cell(r.paye)}</td>
                  <td className="num">{cell(r.other)}</td>
                  <td className="num">{cell(r.loans)}</td>
                  <td className="num"><strong>{amt(r.balance)}</strong><div className={`pl-help ${r.overpaid ? 'text-warning' : b.cls}`}>{r.overpaid ? `Overpaid ${amt(r.overpaid)}` : b.text}</div></td>
                </tr>
              );
            })}
          </tbody>
          {rows.length > 0 && <tfoot><tr><td><strong>Total</strong></td><td className="num">{tot('days') || ''}</td>
            {['salary', 'earned', 'additions', 'overtime', 'firstAmt', 'nssf', 'paye', 'other', 'loans'].map(k => <td key={k} className="num"><strong>{amt(tot(k))}</strong></td>)}
            <td className="num"><strong>{money(Math.round(tot('balance')))}</strong></td></tr></tfoot>}
        </table>
      </div></div>
      {openId && <SheetModal id={openId} staff={staff} money={money} today={today} canRecord={canRecord} canApprove={canApprove} onClose={() => { setOpenId(null); load(); }} onChanged={load} />}
      {person && <PersonMonth r={person} month={month} today={today} money={money} pct={d.pct} nssfPct={d.nssf} workDays={workDays} firstDue={firstDue} lastDue={lastDue} canRecord={canRecord} onClose={() => setPersonId(null)} onSaved={load} />}
    </>
  );
}

/*
 * One employee's month in full (2026-12-14, the user): two cards of the same height, each with its own
 * half — left the salary advance (1st–15th), right the month end (16th–end) — and one card across both
 * for the month's totals. Amounts are typed in their half while that payment is a draft; the totals
 * work themselves out as they are typed.
 */
function PersonMonth({ r, month, today, money, pct, nssfPct, firstDue, lastDue, canRecord, onClose, onSaved }) {
  const edit1 = canRecord && r.firstSheet?.status === 'draft';
  const edit2 = canRecord && r.lastSheet?.status === 'draft';
  const start1 = { deductions: r.other1 ? String(r.other1) : '', note: r.first?.note ?? '' };
  const start2 = { additions: r.additions ? String(r.additions) : '', deductions: r.other2 ? String(r.other2) : '', note: r.last?.note ?? '' };
  const [f1, setF1] = useState(start1);
  const [f2, setF2] = useState(start2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty1 = edit1 && (n(f1.deductions) !== r.other1 || f1.note !== start1.note);
  const dirty2 = edit2 && (n(f2.additions) !== r.additions || n(f2.deductions) !== r.other2 || f2.note !== start2.note);
  async function save() {
    setBusy(true); setError('');
    for (const [dirty, line, p] of [[dirty1, r.first, { deductions: f1.deductions || '0', note: f1.note }],
                                     [dirty2, r.last, { additions: f2.additions || '0', deductions: f2.deductions || '0', note: f2.note }]]) {
      if (!dirty) continue;
      const { error: err } = await supabase.rpc('update_pay_sheet_line', { p_line: line.id, p });
      if (err) { setBusy(false); setError(dbErrorMessage(err)); return; }
    }
    setBusy(false);
    onSaved();
  }
  // the calculator: everything worked out again as amounts are typed
  const ded1 = edit1 ? n(f1.deductions) : r.other1;
  const add2 = edit2 ? n(f2.additions) : r.additions;
  const ded2 = edit2 ? n(f2.deductions) : r.other2;
  const mp = monthPay(r, add2, ded1, ded2);
  const s1 = r.first || r.firstBase ? standing(r.firstSheet, firstDue, today) : { text: 'None recorded', cls: 'text-muted' };
  const s2 = !r.final ? { text: 'Expected if every remaining day is attended', cls: 'text-muted' }
    : mp.raw < 0 ? { text: `Overpaid ${amt(-mp.raw)}`, cls: 'text-warning' } : standing(r.lastSheet, lastDue, today);
  const mon = monthName(month).split(' ')[0].slice(0, 3);
  const endDay = Number(lastDue.slice(8, 10));
  const daysWord = x => `${+x.toFixed(2)} day${x === 1 ? '' : 's'}`;
  const line = (label, v, { always = false, minus = false, help, strong = false } = {}) => (always || n(v)
    ? <tr key={label} className={strong ? 'pp-sub' : undefined}><td title={help}>{strong ? <strong>{label}</strong> : label}</td>
        <td className="num">{(t => (strong ? <strong>{t}</strong> : t))(n(v) ? `${minus ? '− ' : ''}${amt(v)}` : '—')}</td></tr> : null);
  const input = (form, set, key, label, minus) => (
    <tr key={label}><td>{label}</td><td className="num">
      <span className="pp-amt-wrap">{minus && '− '}<NumberInput step="any" min="0" className="form-input pp-amt" placeholder="0" aria-label={label} value={form[key]} onChange={e => set({ ...form, [key]: e.target.value })} /></span>
    </td></tr>);
  const noteRow = (form, set) => (
    <tr key="note"><td colSpan={2}><input className="form-input pp-note" placeholder="Note — what the deduction is for" value={form.note} onChange={e => set({ ...form, note: e.target.value })} /></td></tr>);
  const title = (name, st) => (
    <thead><tr><th colSpan={2} className="pp-half-title"><span>{name}</span><span className={st.cls}>{st.text}</span></th></tr></thead>);
  const absenceRow = (days, help) => line(`Absence${days ? ` (${daysWord(days)})` : ''}`, days * r.perDay, { always: true, minus: true, help });
  const shut = sh => (sh && sh.status !== 'draft' ? `This payment is ${sh.status}, so it no longer changes.` : '');
  return (
    <Modal title={`${r.s.full_name} — ${monthName(month)}`} onClose={onClose} size="lg"
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        {(dirty1 || dirty2) && <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>Save</button>}
        {r.first && <a className="btn btn-outline" href={`/print/payslips/${r.first.sheet_id}?line=${r.first.id}`} target="_blank" rel="noreferrer"><Printer size={14} /> Salary advance slip</a>}
        {r.last && <a className="btn btn-outline" href={`/print/payslips/${r.last.sheet_id}?line=${r.last.id}`} target="_blank" rel="noreferrer"><Printer size={14} /> Salary slip</a>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Close</button></>}>
      <div className="modal-form pp-month">
        <p className="text-sm">{[r.s.job_title, r.salary == null ? 'Salary not set' : `Salary ${money(Math.round(n(r.salary)))} a month`,
          `${r.days} of ${r.mwd} days attended`, r.s.nssf_no && `NSSF no. ${r.s.nssf_no}`].filter(Boolean).join(' · ')}</p>
        <div className="pp-halves">
          <section className="pp-box" title={!r.first ? 'Amounts open once the salary advance sheet is made.' : shut(r.firstSheet)}><table className="pp-table">
            {title(`Salary advance · 1–15 ${mon}`, s1)}
            <tbody>
              <tr><td>Days attended</td><td className="num">{r.days1} of {r.mwd1}</td></tr>
              {absenceRow(r.absent1, 'Working days of the 1st–15th not attended, at the day\'s take-home pay — taken off at the month end')}
              {line(`Salary advance (${pct}% of salary)`, r.firstBase, { always: true })}
              {line('Overtime', r.ot1)}
              {line('Allowance', r.add1)}
              {edit1 ? input(f1, setF1, 'deductions', 'Other deductions', true) : line(`Other deductions${r.first?.note ? ` (${r.first.note})` : ''}`, ded1, { always: true, minus: true })}
              {edit1 && noteRow(f1, setF1)}
              {line('Advance / loan taken back', r.loans1, { minus: true })}
            </tbody>
            <tfoot><tr><td><strong>To pay on the 15th</strong></td><td className="num"><strong>{amt(mp.left1)}</strong></td></tr></tfoot>
          </table></section>
          <section className="pp-box" title={!r.last ? 'Amounts open with the month-end sheet (from the first attendance on the 16th).' : shut(r.lastSheet)}><table className="pp-table">
            {title(`Month end · 16–${endDay} ${mon}`, s2)}
            <tbody>
              <tr><td>Days attended</td><td className="num">{r.days2} of {r.mwd - r.mwd1}</td></tr>
              {absenceRow(r.absent2, 'Working days of the 16th onwards gone by and not attended, at the day\'s take-home pay')}
              {edit2 ? input(f2, setF2, 'additions', 'Allowance') : line('Allowance', add2)}
              {line('Overtime', r.ot2)}
              {line(`NSSF (${nssfPct}% of salary)`, r.nssf, { always: true, minus: true })}
              {line('PAYE', r.paye, { always: true, minus: true, help: 'On the full salary less NSSF' })}
              {edit2 ? input(f2, setF2, 'deductions', 'Other deductions', true) : line(`Other deductions${r.last?.note ? ` (${r.last.note})` : ''}`, ded2, { always: true, minus: true })}
              {edit2 && noteRow(f2, setF2)}
              {line('Advance / loan taken back', r.loans2, { minus: true })}
            </tbody>
          </table></section>
        </div>
        <div className="pp-totals">
          <table className="pp-table">
            <thead><tr><th colSpan={2} className="pp-half-title"><span>The month</span></th></tr></thead>
            <tbody>
              {line('Salary (whole month)', r.salary, { always: true })}
              {line('Allowance and overtime', mp.gross - n(r.salary))}
              {line('Gross pay', mp.gross, { always: true, strong: true })}
              {line('Compulsory deductions (NSSF, PAYE)', mp.compulsory, { always: true, minus: true })}
              {line('Other deductions (absence, deductions, loans)', mp.others, { always: true, minus: true })}
              {line('Total deductions', mp.total, { always: true, minus: true, strong: true })}
            </tbody>
          </table>
          <table className="pp-table">
            <thead><tr><th colSpan={2} className="pp-half-title"><span>To pay</span><span className={s2.cls}>{s2.text}</span></th></tr></thead>
            <tbody>
              {line('Take-home pay', mp.takeHome, { always: true, strong: true })}
              {line('Salary advance (15th)', mp.left1, { always: true, minus: true })}
            </tbody>
            <tfoot><tr><td><strong>Balance at the month end</strong></td><td className="num"><strong>{amt(Math.max(mp.raw, 0))}</strong></td></tr></tfoot>
          </table>
        </div>
      </div>
    </Modal>
  );
}
