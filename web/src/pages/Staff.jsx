import { holidayOn } from '../lib/holidays';
import { useEffect, useMemo, useRef, useState } from 'react';
import { shortRange } from '../lib/periods';
import { StepBar } from '../components/PeriodBar';
import { weekRange, weekLabel } from '../lib/periods';
import PeriodBar from '../components/PeriodBar';
import { useSessionPeriod } from '../lib/sessionPeriod';
import { Link, useSearchParams } from 'react-router-dom';
import { UserX, UserCheck, HardHat, Plus, Printer, RefreshCw, ChevronLeft, ChevronRight } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useUrlTab } from '../lib/urlTab';
import { useAuth } from '../hooks/useAuth';
import { primaryRole } from '../lib/menu';
import { useBranch } from '../hooks/useBranch';
import { formatMoney, formatAmount, formatMoneyShort, dateText, tableDate } from '../lib/format';
import { employeeMonth } from '../lib/pay';
import { orgToday } from '../lib/inventory';
import { dbErrorMessage } from '../lib/masterData';
import PageShell from '../components/PageShell';
import { ListToolbar, PageTabs } from '../components/ListControls';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import Modal from '../components/Modal';
import NumberInput from '../components/NumberInput';
import StatutoryRatesCard, { RATE_NAME } from '../components/staff/StatutoryRatesCard';
import AdvancesPanel from '../components/staff/AdvancesPanel';
import StatutoryReturns from '../components/staff/StatutoryReturns';
import TeamsPanel from '../components/staff/TeamsPanel';
import OvertimePanel from '../components/staff/OvertimePanel';
import PayrollMonth from '../components/staff/PayrollMonth';
import DateInput from '../components/DateInput';

const LOAD_ERROR = "We couldn't load staff. Please try again.";
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

// dates as 'YYYY-MM-DD', counted in UTC so a day is always a day
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const mondayOf = d => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return addDays(d, -((w + 6) % 7)); };
const dayName = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

const KIND = { employed: 'Employed', casual: 'Casual' };
const CYCLE = { weekly: 'Weekly', fortnightly: 'Every 2 weeks', monthly: 'Monthly' };
const STATUS = { draft: 'Draft', approved: 'Approved', paid: 'Paid', void: 'Void' };
const STATUS_BADGE = { draft: 'badge-neutral', approved: 'badge-info', paid: 'badge-success', void: 'badge-error' };
// unset kind/pay follow the kind (as the pay sheet does, 071)
const basisOf = s => s.pay_basis || (s.kind === 'employed' ? 'monthly' : 'daily');
const cycleOf = s => s.pay_cycle || (s.kind === 'employed' ? 'fortnightly' : 'weekly');
// a monthly salary counted by the day: working days a month (089 setting; 26 until set)
const WORK_DAYS_DEFAULT = 26;
// the period on the staff cards (2026-11-01): what each person earned by attendance
const PERIODS = [['month', 'This month'], ['lastmonth', 'Last month'], ['lastquarter', 'Last quarter'], ['year', 'This year']];
// casuals are paid by the week (Monday to Sunday), so their list opens on this week
const CASUAL_PERIODS = [PERIODS[0], PERIODS[1], ['week', 'This week'], ['lastweek', 'Last week'], ...PERIODS.slice(2)];
function periodRange(key, today) {
  const y = Number(today.slice(0, 4)); const m = Number(today.slice(5, 7));   // m: 1–12
  const day = (yr, mo, d) => new Date(Date.UTC(yr, mo - 1, d)).toISOString().slice(0, 10);
  const wk = weekRange(key, today); if (wk) return wk;   // this week, its days, last week (2026-11-09)
  if (key === 'week') return [mondayOf(today), today];
  if (key === 'lastweek') { const mon = addDays(mondayOf(today), -7); return [mon, addDays(mon, 6)]; }
  if (key === 'lastmonth') return [day(y, m - 1, 1), day(y, m, 0)];
  if (key === 'lastquarter') { const q = Math.floor((m - 1) / 3) * 3 + 1; return [day(y, q - 3, 1), day(y, q, 0)]; }
  if (key === 'year') return [`${y}-01-01`, today];
  return [`${today.slice(0, 7)}-01`, today];
}
// which days a period is, short: "Oct", "Jul – Sep", "26 Oct – 1 Nov", "2026"
function periodNote(key, today) {
  const [from, to] = periodRange(key, today);
  const opt = o => ({ timeZone: 'UTC', ...o });
  const mon = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', opt({ month: 'short' })).replace('Sept', 'Sep');
  const dm = d => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;   // date/month/year (2026-12-17)
  if (key === 'week' || key === 'lastweek') return `${dm(from)} – ${dm(addDays(from, 5))}`;   // the work week; a Sunday worked counts with it
  if (key === 'lastquarter') return `${mon(from)} – ${mon(to)}`;
  if (key === 'year') return from.slice(0, 4);
  return mon(from);
}

/*
 * Staff & pay (1e, migration 071): the branch's staff — employed and casual —
 * with their pay; a week's attendance; and pay sheets (weekly for day-rate
 * casuals, every two weeks for monthly salaries) prepared, approved and paid.
 * A paid sheet becomes one Wages expense. Pay is seen by the Technical admin,
 * directors, branch managers and secretaries.
 *
 * 2026-10-28 (087): Employees and Casuals on their own tabs; no team on a
 * staff member — teams change day to day, so who worked is ticked on each batch.
 * Part 2 (088): pay sheets with NSSF, PAYE, WCF and SDL from the statutory
 * rates (⚙, confirmed by the Technical admin or a director), and payslips.
 * 090: Advances (taken back on the sheets) and Returns (PAYE, NSSF, SDL, WCF
 * of the month's paid sheets).
 * 089: pay sheets make themselves from attendance — everyone paid by the days
 * attended (a salary ÷ working days a month); they are approved and paid.
 */
export default function Staff() {
  const { organization, canAt } = useAuth();
  const { branchId, branchName, inBranch } = useBranch();
  const today = orgToday(organization?.timezone);
  const money = v => formatMoney(v, organization?.currency_code);
  const [tab, setTab] = useUrlTab('employed');   // in the address: the sidebar's Personnel / Attendance / Payroll
  const [staff, setStaff] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [settings, setSettings] = useState(false);   // ⚙: statutory rates (088)
  const [att, setAtt] = useState({});   // `${staff_id}|${date}` → day fraction, this week and month (the cards)
  const [attBusy, setAttBusy] = useState('');
  const [workDays, setWorkDays] = useState(WORK_DAYS_DEFAULT);
  const [restDay, setRestDay] = useState(0);          // no normal work: ticked, it is overtime (102). 0 = Sunday
  const [overtime, setOvertime] = useState([]);       // { staff_id, work_date, amount } in the days on screen
  const isRest = d => new Date(`${d}T00:00:00Z`).getUTCDay() === restDay;
  // employees earn from the take-home (155): NSSF % and the PAYE bands in force
  const [payCfg, setPayCfg] = useState({ nssfPct: 10, bands: [] });
  useEffect(() => {
    supabase.from('statutory_rates').select('code, rate, bands, effective_from').eq('status', 'active').in('code', ['nssf_employee', 'paye']).order('effective_from', { ascending: false })
      .then(({ data }) => { const rows = data || []; setPayCfg({ nssfPct: Number(rows.find(x => x.code === 'nssf_employee')?.rate ?? 10), bands: rows.find(x => x.code === 'paye')?.bands ?? [] }); });
  }, []);
  // a month's working days: its days less the rest day and public holidays (as pay sheets count them, 155)
  const monthWorkDays = from => { const y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); let n = 0;
    for (let i = 1; i <= last; i++) { const d = `${from.slice(0, 7)}-${String(i).padStart(2, '0')}`; if (!isRest(d) && !holidayOn(d)) n++; } return Math.max(n, 1); };
  useEffect(() => {
    supabase.from('payroll_settings').select('*').maybeSingle()
      .then(({ data }) => {
        if (data?.work_days_a_month) setWorkDays(Number(data.work_days_a_month));
        if (data?.rest_day != null) setRestDay(Number(data.rest_day));
      });
  }, [settings]);
  const monday = mondayOf(today);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const isCasualTab = tab === 'casual';
  // the period (2026-11-09, the user): Week | Month as on Attendance — employees this month, casuals this week
  const empWM = useWeekMonth(today, 'month');
  const casWM = useWeekMonth(today, 'week');
  const wmNow = isCasualTab ? casWM : empWM;
  const periodFrom = wmNow.from;
  const periodTo = wmNow.to > today ? today : wmNow.to;
  const periodLabel = wmNow.label;
  // employees in a month view: this month's pay sheet lines — deductions, recoveries, additions and how each payment stands (2026-12-09)
  const [monthLines, setMonthLines] = useState([]);
  const [breakdown, setBreakdown] = useState(null);   // an employee whose month is being explained
  useEffect(() => {
    if (isCasualTab || wmNow.isWeek) { setMonthLines([]); return; }
    const mEnd = new Date(Date.UTC(Number(periodFrom.slice(0, 4)), Number(periodFrom.slice(5, 7)), 0)).toISOString().slice(0, 10);
    supabase.from('pay_sheet_lines').select('staff_id, part, deductions, advance_deductions, additions, amount, sheet:pay_sheets!inner(status, period_start, period_end, paid_on)')
      .gte('sheet.period_start', periodFrom).lte('sheet.period_start', mEnd).neq('sheet.status', 'void')
      .then(({ data }) => setMonthLines(data || []));
  }, [periodFrom, isCasualTab, wmNow.isWeek]); // eslint-disable-line react-hooks/exhaustive-deps
  const periodWord = periodLabel === 'Week' ? 'that week' : periodLabel.toLowerCase();
  const attFrom = periodFrom;
  const canManage = !!branchId && canAt('staff.manage', branchId);
  const canRecord = !!branchId && canAt('payroll.record', branchId);
  const canApprove = !!branchId && canAt('payroll.approve', branchId);

  async function load() {
    setError('');
    const s = await supabase.from('staff').select('*').order('full_name');
    if (s.error) { console.error(s.error); setError(LOAD_ERROR); return; }
    setStaff(s.data || []);
  }
  useEffect(() => { load(); }, []);
  async function loadAtt() {
    // a year runs past one page of results, so read it page by page
    const rows = [];
    for (let at = 0; ; at += 1000) {
      const { data } = await supabase.from('staff_attendance').select('staff_id, work_date, day_fraction').gte('work_date', attFrom).lte('work_date', periodTo)
        .order('work_date').order('staff_id').range(at, at + 999);
      rows.push(...(data || []));
      if ((data || []).length < 1000) break;
    }
    setAtt(Object.fromEntries(rows.map(a => [`${a.staff_id}|${a.work_date}`, Number(a.day_fraction)])));
    const ot = await supabase.from('staff_overtime').select('staff_id, work_date, amount').eq('status', 'recorded').gte('work_date', attFrom).lte('work_date', periodTo);
    setOvertime(ot.error ? [] : ot.data || []);
  }
  useEffect(() => { if (tab === 'employed' || tab === 'casual') loadAtt(); }, [tab, attFrom, periodTo]); // eslint-disable-line react-hooks/exhaustive-deps
  const daysIn = (sid, from, to) => Object.entries(att).reduce((t, [k, v]) => { const [id, d] = k.split('|'); return id === sid && d >= from && d <= to && !isRest(d) ? t + v : t; }, 0);
  const overtimeIn = (sid, from, to) => overtime.reduce((t, o) => (o.staff_id === sid && o.work_date >= from && o.work_date <= to ? t + Number(o.amount) : t), 0);

  const here = useMemo(() => (staff || []).filter(s => inBranch(s.branch_id)), [staff, inBranch]);
  // Employees: employed; Casuals: casual, and anyone whose kind isn't set yet (they're paid by the day until it is)
  const ofTab = s => (tab === 'employed' ? s.kind === 'employed' : s.kind !== 'employed');
  const inTab = useMemo(() => here.filter(ofTab), [here, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    // deactivated people stay on the list, at the bottom (2026-12-19, the user)
    return inTab.filter(s => !q || `${s.full_name} ${s.job_title ?? ''} ${s.phone ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => (a.status === b.status ? 0 : a.status === 'active' ? -1 : 1));
  }, [inTab, search]);
  // casuals come and go (2026-12-19, the user): deactivated, they leave the teams, attendance and new pay sheets;
  // days already worked are still paid. Activating brings them back, into the same team.
  async function setWorking(s, on) {
    setAttBusy(s.id);
    const { error: err } = await supabase.from('staff').update({ status: on ? 'active' : 'left', left_on: on ? null : today }).eq('id', s.id);
    setAttBusy('');
    if (err) { setError(dbErrorMessage(err)); return; }
    await load();
  }
  const working = inTab.filter(s => s.status === 'active');
  const payTotal = working.reduce((t, s) => t + Number(s.pay_rate || 0), 0);
  // earned in the period by attendance: everyone on this tab, also anyone who has since left
  // casuals: days × the day's rate; employees: days × take-home ÷ the month's working days (155) — plus overtime
  const earnedBy = s => daysIn(s.id, periodFrom, periodTo) * (basisOf(s) === 'daily' ? Number(s.pay_rate || 0)
    : employeeMonth(s.pay_rate, { ...payCfg, statutory: s.kind === 'employed' && s.statutory !== false }).takeHome / monthWorkDays(periodFrom)) + overtimeIn(s.id, periodFrom, periodTo);
  const earnedTotal = inTab.reduce((t, s) => t + earnedBy(s), 0);
  // an employee's month, worked out (155): take-home, the working days so far, missed days at take-home ÷ working days, other deductions
  const monthBreakOf = st => {
    const m = employeeMonth(st.pay_rate, { ...payCfg, statutory: st.kind === 'employed' && st.statutory !== false });
    const mStart = periodFrom.slice(0, 7) + '-01';
    const wdMonth = monthWorkDays(mStart);
    let wdSoFar = 0; for (let d = mStart; d <= periodTo && d.slice(0, 7) === mStart.slice(0, 7); d = addDays(d, 1)) if (!isRest(d) && !holidayOn(d)) wdSoFar++;
    const attended = daysIn(st.id, mStart, periodTo);
    // missed = the days marked ✕ (156, 2026-12-09); empty boxes are not yet marked either way
    const missed = Object.entries(att).filter(([k, v]) => v === 0 && k.startsWith(st.id + '|') && k.slice(-10) >= mStart && k.slice(-10) <= periodTo && !isRest(k.slice(-10))).length;
    const unmarked = Math.max(wdSoFar - attended - missed, 0);
    const perDay = m.takeHome / wdMonth;
    const lines = monthLines.filter(l => l.staff_id === st.id);
    const sum = k => lines.reduce((t, l) => t + Number(l[k] || 0), 0);
    const deductions = sum('deductions'), recovered = sum('advance_deductions'), additions = sum('additions');
    const overtime = overtimeIn(st.id, mStart, periodTo);
    const missedAmt = missed * perDay;
    const other = deductions + recovered;
    const earned = attended * perDay + overtime + additions - other;
    const adv = lines.find(l => l.part === 'advance'), bal = lines.find(l => l.part !== 'advance');
    return { m, wdMonth, wdSoFar, attended, missed, unmarked, perDay, missedAmt, deductions, recovered, additions, overtime, other, off: missedAmt + other, earned, adv, bal };
  };
  const noPay = working.filter(s => s.pay_rate == null).length;
  const noKind = working.filter(s => !s.kind).length;
  const inCost = working.filter(s => s.in_production_cost).length;
  const payText = s => (s.pay_rate == null ? null : `${money(s.pay_rate)} ${basisOf(s) === 'daily' ? 'a day' : 'a month'}`);

  // the sidebar shows this page three ways (2026-10-30): Personnel, Attendance, Payroll — each with its own tabs
  const page = ['attendance', 'attcasual'].includes(tab) ? 'attendance' : ['pay', 'paycasual', 'advances', 'returns'].includes(tab) ? 'payroll' : 'personnel';
  const pageTabs = page === 'personnel' ? [['employed', 'Employees'], ['casual', 'Casuals'], ['teams', 'Teams']]
    : page === 'payroll' ? [['pay', 'Employees'], ['paycasual', 'Casuals'], ['advances', 'Advances'], ['returns', 'Returns']]
    : [['attendance', 'Employees'], ['attcasual', 'Casuals']];
  return (
    <PageShell title={{ personnel: 'Personnel', attendance: 'Attendance', payroll: 'Payroll' }[page]} subtitle="HR" onSettings={() => setSettings(true)}
      description={branchId ? branchName : 'All branches'}
      primaryAction={(tab === 'employed' || tab === 'casual') && canManage && <button type="button" className="btn btn-primary" onClick={() => setEditing({ kind: tab })}><Plus size={15} /> {tab === 'employed' ? 'New employee' : 'New casual'}</button>}>
      <PageTabs tabs={pageTabs} value={tab} onChange={t => { setTab(t); setSearch(''); }} />
      {error ? <div className="card"><ErrorState message={error} onRetry={load} /></div>
      : tab === 'teams' ? (
        <TeamsPanel staff={staff || []} branchId={branchId} inBranch={inBranch} />
      ) : tab === 'advances' ? (
        <AdvancesPanel staff={staff || []} branchId={branchId} today={today} money={money} currency={organization?.currency_code} canRecord={canRecord} canApprove={canApprove} inBranch={inBranch} />
      ) : tab === 'returns' ? (
        <StatutoryReturns staff={staff || []} today={today} currency={organization?.currency_code} inBranch={inBranch} />
      ) : tab === 'pay' ? (
        <PayrollMonth staff={staff || []} today={today} money={money} currency={organization?.currency_code} canRecord={canRecord} canApprove={canApprove} inBranch={inBranch} SheetModal={SheetModal} workDays={workDays} />
      ) : tab === 'paycasual' ? (
        <PayrollSheet key={tab} kind="casual" staff={staff || []} today={today} money={money} currency={organization?.currency_code} canRecord={canRecord} canApprove={canApprove} inBranch={inBranch} />
      ) : page !== 'attendance' ? (
        <>
          {staff !== null && (
            <div className="mm-stats">
              <div className="mm-stat"><span className="pl-label">{tab === 'employed' ? 'Employees' : 'Casuals'}</span><strong>{working.length} working</strong>
                <span className="pl-help">{tab === 'employed' ? `${inCost} in product cost` : noKind ? `${noKind} not set employed/casual` : 'paid by the day'}</span></div>
              <div className="mm-stat" title="Days attended × pay rate, at today's rates. What was actually paid is on Payroll."><span className="pl-label">Earned · {periodWord}</span><strong>{formatMoneyShort(earnedTotal, organization?.currency_code)}</strong>
                <span className="pl-help">{tab === 'employed' ? `salaries ${formatMoneyShort(payTotal, organization?.currency_code)} a month` : `wages ${formatMoneyShort(payTotal, organization?.currency_code)} a full day`}</span></div>
              <div className="mm-stat"><span className="pl-label">Pay not set</span><strong className={noPay ? 'text-warning' : ''}>{noPay}</strong>
                <span className="pl-help">{noPay ? 'double-click to set' : 'everyone has pay'}</span></div>
            </div>
          )}
          <ListToolbar id="staff-search" search={search} onSearch={setSearch} placeholder="Search name, job or phone…" />
          {wmNow.bar}
          <section className="sk">
            <div className="sk-head"><span>{tab === 'employed' ? 'Employees' : 'Casual labourers'} ({working.length} working)</span><span className="pl-help">{periodLabel}</span></div>
            {staff === null ? Array.from({ length: 4 }).map((_, i) => <div key={i} className="sk-card"><span className="skeleton" /></div>)
            : shown.length === 0 ? <div className="card"><EmptyState icon={HardHat} title={tab === 'employed' ? 'No employees yet' : 'No casual labourers yet'}
                description={tab === 'employed' ? 'Add employed staff — monthly salary, paid every 2 weeks.' : 'Add casual labourers — a day rate, paid weekly. People added on a production batch appear here.'} /></div>
            : shown.map(s => (
              <div key={s.id} className={`sk-card lk-card st-card${s.status !== 'active' ? ' is-inactive' : ''}`} onClick={() => setViewing(s)}
                onDoubleClick={() => { if (canManage) { setViewing(null); setEditing(s); } }} title="Click for details · double-click to edit">
                <div className="sk-name">
                  <strong>{s.full_name}</strong>
                  <span className="pl-help">{s.job_title || (s.kind ? KIND[s.kind] : 'kind not set')}</span>
                </div>
                <div className="sk-total">
                  {s.pay_rate == null ? <span className="text-warning">Pay not set</span> : (() => {
                    // earned in the period: casuals days × day rate; employed days × salary ÷ working days, at today's rate
                    const daily = basisOf(s) === 'daily';
                    const days = daysIn(s.id, periodFrom, periodTo);
                    // employees in a month: the same 'earned so far' as the working-out (deductions and extras included)
                    const due = !daily && !isCasualTab && !wmNow.isWeek && Number(s.pay_rate) > 0 ? monthBreakOf(s).earned : earnedBy(s);
                    return <>
                      <strong title={daily ? 'Days × day rate, plus overtime' : 'Days × take-home ÷ the month’s working days, less deductions, plus extras and overtime. What was actually paid is on Payroll.'}>{money(Math.round(due))}</strong>
                      <span className="sk-sub">{days} day{days === 1 ? '' : 's'} {periodWord}{overtimeIn(s.id, periodFrom, periodTo) > 0 ? ` · overtime ${money(Math.round(overtimeIn(s.id, periodFrom, periodTo)))}` : ''}</span>
                      <span className="sk-sub">{money(s.pay_rate)} {daily ? 'a day' : 'a month'}</span>
                    </>;
                  })()}
                </div>
                <div className="co-details">
                  <span>{s.kind ? KIND[s.kind] : <span className="text-warning">Employed or casual?</span>}</span>
                  <span className="pl-help">paid {CYCLE[cycleOf(s)].toLowerCase()}</span>
                  {s.status !== 'active' && <span className="pl-help">{isCasualTab ? 'not active since' : 'left'}{s.left_on ? ` ${dateText(s.left_on)}` : ''}</span>}
                </div>
                {(() => {
                  // deducted apart from NSSF / PAYE: missed days and other deductions (2026-12-09, the user) — click for the working-out
                  const b = !isCasualTab && !wmNow.isWeek && basisOf(s) !== 'daily' && Number(s.pay_rate) > 0 ? monthBreakOf(s) : null;
                  if (!b || b.off <= 0.5) return <div className="st-ded" />;
                  return <button type="button" className="st-ded st-ded-on" onClick={e => { e.stopPropagation(); setBreakdown(s); }} onDoubleClick={e => e.stopPropagation()} title="How it sums up">
                    <strong>− {money(Math.round(b.off))}</strong>
                    <span className="pl-help">{[b.missed > 0 && `${b.missed} day${b.missed === 1 ? '' : 's'} absent`, b.other > 0 && 'deductions'].filter(Boolean).join(' · ')}</span>
                  </button>;
                })()}
                <div className="st-att" onDoubleClick={e => e.stopPropagation()}>
                  <span className="pl-help st-att-sum">{daysIn(s.id, periodFrom, periodTo)} days {periodWord}</span>
                  <span className="st-att-acts">
                  {isCasualTab && canManage && <button type="button" className="btn btn-ghost btn-sm" disabled={attBusy === s.id} aria-label={`${s.status === 'active' ? 'Deactivate' : 'Activate'} ${s.full_name}`}
                    title={s.status === 'active' ? 'Deactivate: off the teams and new payments' : 'Activate again'} onClick={e => { e.stopPropagation(); setWorking(s, s.status !== 'active'); }}>{s.status === 'active' ? <UserX size={16} /> : <UserCheck size={16} />}</button>}
                  <Link className="btn btn-outline btn-sm st-att-link" onClick={e => e.stopPropagation()}
                    to={`/staff?tab=${isCasualTab ? 'attcasual' : 'attendance'}&${wmNow.isWeek ? `week=${wmNow.monday}` : `month=${wmNow.monthStart}`}&person=${s.id}`}>Attendance</Link>
                  </span>
                </div>
              </div>
            ))}
          </section>
        </>
      ) : (
        <AttendanceWeek key={tab} defaultMode={tab === 'attendance' ? 'month' : 'week'} restDay={restDay} staff={here.filter(s => s.status === 'active' && (tab === 'attendance' ? s.kind === 'employed' : s.kind !== 'employed'))} branchId={branchId} today={today} canRecord={canRecord} />
      )}

      {breakdown && <MonthBreakdown person={breakdown} b={monthBreakOf(breakdown)} money={money} month={periodLabel} onClose={() => setBreakdown(null)} />}
      {viewing && (
        <Modal title={viewing.full_name} onClose={() => setViewing(null)}
          footer={<>{canManage && <button type="button" className="btn btn-outline" onClick={() => { setEditing(viewing); setViewing(null); }}>Edit</button>}
            <button type="button" className="btn btn-primary" onClick={() => setViewing(null)}>Close</button></>}>
          <dl className="detail-list text-sm">
            <dt>Kind</dt><dd>{viewing.kind ? KIND[viewing.kind] : 'Not set'}</dd>
            <dt>Job</dt><dd>{viewing.job_title || '—'}</dd>
            <dt>Pay</dt><dd>{payText(viewing) || 'Not set'}, paid {CYCLE[cycleOf(viewing)].toLowerCase()}</dd>
            <dt>Statutory deductions</dt><dd>{viewing.kind === 'employed' && (viewing.statutory ?? true) ? 'NSSF, PAYE (employer: NSSF, WCF, SDL)' : 'None'}{viewing.kind !== 'employed' ? ' — casuals carry none' : viewing.statutory == null ? ' — as for employed staff' : ''}</dd>
            <dt>In product cost</dt><dd>{viewing.in_production_cost ? 'Yes' : 'No — a running cost'}</dd>
            <dt>Phone</dt><dd>{viewing.phone || '—'}</dd>
            <dt>NSSF no.</dt><dd>{viewing.nssf_no || '—'}</dd>
            <dt>Started</dt><dd>{viewing.started_on || '—'}</dd>
            {viewing.status !== 'active' && <><dt>Left</dt><dd>{viewing.left_on || 'yes'}</dd></>}
            {viewing.notes && <><dt>Notes</dt><dd>{viewing.notes}</dd></>}
          </dl>
          {/* the same month at a glance as on the form (155, 2026-12-09) — employees on a salary only */}
          {viewing.kind === 'employed' && (viewing.pay_basis || 'monthly') === 'monthly' && Number(viewing.pay_rate) > 0 && (
            <div style={{ margin: '12px 0' }}><TakeHomeBox salary={Number(viewing.pay_rate)} statutory={viewing.statutory !== false} personId={viewing.id} /></div>
          )}
          <OvertimePanel person={viewing} today={today} canRecord={!!viewing.branch_id && canAt('payroll.record', viewing.branch_id)} onChanged={loadAtt} />
        </Modal>
      )}
      {settings && (
        <Modal title="Staff & payroll settings" onClose={() => setSettings(false)} size="lg"
          footer={<button type="button" className="btn btn-outline" onClick={() => setSettings(false)}>Close</button>}>
          <StatutoryRatesCard />
          <WorkDaysCard />
        </Modal>
      )}
      {editing && <StaffModal person={editing.id ? editing : null} kind={editing.id ? undefined : editing.kind} organizationId={organization?.id} branchId={editing.branch_id || branchId}
        onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />}
    </PageShell>
  );
}

/* How an employee's month sums up (2026-12-09, the user): take-home, missed days, other deductions, additions */
function MonthBreakdown({ person, b, money, month, onClose }) {
  const r = (label, v, cls = '', note = null) => <div className={'th-row ' + cls}><span>{label}{note && <span className="pl-help"> · {note}</span>}</span><strong className="th-plain">{v}</strong></div>;
  const neg = v => '− ' + money(Math.round(v));
  const state = l => (l ? (PAY_STATE[l.sheet.status]?.[0] ?? l.sheet.status) + (l.sheet.paid_on ? ' ' + tableDate(l.sheet.paid_on) : '') : 'Due');
  return (
    <Modal title={person.full_name + ' · ' + month} onClose={onClose}
      footer={<button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}>
      <div className="th-box">
        {r('Salary', money(b.m.salary))}
        {r('NSSF', neg(b.m.nssf))}
        {r('PAYE', neg(b.m.paye))}
        {r('Take-home a month', money(b.m.takeHome), 'th-strong')}
        {r('A day', money(Math.round(b.perDay)), '', `take-home ÷ ${b.wdMonth} working days`)}
        {r('Days attended', `${b.attended} of ${b.wdSoFar}`, '', b.wdSoFar < b.wdMonth ? 'working days so far' : 'working days')}
        {b.missed > 0 && r(`Absent ✕ (${b.missed} × ${money(Math.round(b.perDay))})`, neg(b.missedAmt))}
        {b.unmarked > 0 && r('Not marked yet', `${b.unmarked} day${b.unmarked === 1 ? '' : 's'}`, '', 'not paid until marked ✓')}
        {b.deductions > 0 && r('Other deductions', neg(b.deductions), '', 'on the pay sheet')}
        {b.recovered > 0 && r('Advance / loan taken back', neg(b.recovered))}
        {b.additions > 0 && r('Extras', '+ ' + money(Math.round(b.additions)))}
        {b.overtime > 0 && r('Overtime', '+ ' + money(Math.round(b.overtime)))}
        {r('Earned so far', money(Math.round(b.earned)), 'th-strong', 'days attended × a day − deductions + extras')}
        {r('Mid-month (' + Math.round(b.m.advance / b.m.salary * 100) + '% of salary)', money(b.m.advance), '', state(b.adv))}
        {r('Month end', money(Math.round(Math.max(b.earned - b.m.advance, 0))), 'th-strong', state(b.bal))}
      </div>
      <p className="pl-help" style={{ marginTop: 8 }}>The pay sheet is the final figure; this is the working-out from attendance and the deductions recorded.</p>
    </Modal>
  );
}

/* NSSF, PAYE and the take-home for a salary, and how this month's two payments stand (155) */
const PAY_STATE = { draft: ['Prepared', 'badge-neutral'], approved: ['Approved', 'badge-info'], paid: ['Paid', 'badge-success'] };
function TakeHomeBox({ salary, statutory, personId }) {
  const { organization } = useAuth();
  const money = v => formatMoney(Math.round(Number(v || 0)), organization?.currency_code);
  const [cfg, setCfg] = useState(null);
  const [lines, setLines] = useState([]);
  const today = orgToday(organization?.timezone);
  const month = today.slice(0, 7);
  useEffect(() => {
    Promise.all([
      supabase.from('statutory_rates').select('code, rate, bands, effective_from').eq('status', 'active').in('code', ['nssf_employee', 'paye']).lte('effective_from', today).order('effective_from', { ascending: false }),
      supabase.from('payroll_settings').select('first_half_pct').maybeSingle(),
    ]).then(([r, p]) => {
      const rows = r.data || [];
      setCfg({ nssfPct: Number(rows.find(x => x.code === 'nssf_employee')?.rate ?? 10), bands: rows.find(x => x.code === 'paye')?.bands ?? [], firstPct: Number(p.data?.first_half_pct ?? 50) });
    });
    if (personId) supabase.from('pay_sheet_lines').select('part, amount, sheet:pay_sheets!inner(status, period_start, paid_on)').eq('staff_id', personId)
      .gte('sheet.period_start', month + '-01').neq('sheet.status', 'void').then(({ data }) => setLines(data || []));
  }, [personId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cfg) return null;
  const m = employeeMonth(salary, { ...cfg, statutory });
  const stateOf = part => {
    const l = lines.find(x => (part === 'advance' ? x.part === 'advance' : x.part !== 'advance'));
    if (!l) return <span className="badge badge-warning">Due</span>;
    const [label, cls] = PAY_STATE[l.sheet.status] ?? [l.sheet.status, 'badge-neutral'];
    return <span className={`badge ${cls}`}>{label}{l.sheet.paid_on ? ` ${tableDate(l.sheet.paid_on)}` : ''}</span>;
  };
  const row = (label, v, extra = null, strong = false) => <div className="th-row"><span>{label}</span>{extra}<strong className={strong ? '' : 'th-plain'}>{v}</strong></div>;
  return (
    <div className="th-box" aria-label="This month's pay">
      {row('NSSF', '− ' + money(m.nssf))}
      {row('PAYE', '− ' + money(m.paye))}
      {row('Take-home a month', money(m.takeHome), null, true)}
      {row(`Mid-month (${cfg.firstPct}% of salary)`, money(m.advance), personId ? stateOf('advance') : null)}
      {row('Remaining at month end', money(m.remaining), personId ? stateOf('balance') : null)}
      <p className="pl-help">Month end: remaining − missed days × take-home ÷ the month's working days − deductions + extras and overtime.</p>
    </div>
  );
}

function StaffModal({ person, kind: newKind, organizationId, branchId, onClose, onSaved }) {
  const [f, setF] = useState({
    full_name: person?.full_name ?? '', phone: person?.phone ?? '', kind: person?.kind ?? newKind ?? '', job_title: person?.job_title ?? '',
    pay_basis: person?.pay_basis ?? '', pay_rate: person?.pay_rate ?? '', pay_cycle: person?.pay_cycle ?? '',
    in_production_cost: person?.in_production_cost ?? true, started_on: person?.started_on ?? '', left_on: person?.left_on ?? '',
    notes: person?.notes ?? '', status: person?.status ?? 'active', nssf_no: person?.nssf_no ?? '',
    statutory: person?.statutory == null ? '' : person.statutory ? 'yes' : 'no',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = patch => setF(x => ({ ...x, ...patch }));
  // choosing the kind sets the usual pay: casual → a day rate, weekly; employed → a monthly salary, every 2 weeks
  const setKind = kind => set({ kind, ...(kind === 'casual' ? { pay_basis: 'daily', pay_cycle: 'weekly' } : kind === 'employed' ? { pay_basis: 'monthly', pay_cycle: 'fortnightly' } : {}) });
  async function save() {
    setError('');
    if (!f.full_name.trim()) { setError('Enter the name.'); return; }
    if (f.pay_rate !== '' && (num(f.pay_rate) === null || num(f.pay_rate) < 0)) { setError('Enter the pay as a number.'); return; }
    if (f.status === 'left' && !f.left_on) { setError('Enter the day they left.'); return; }
    const row = {
      full_name: f.full_name.trim(), phone: f.phone.trim() || null, kind: f.kind || null, job_title: f.job_title.trim() || null,
      pay_basis: f.pay_basis || null, pay_rate: num(f.pay_rate), pay_cycle: f.pay_cycle || null,
      in_production_cost: f.in_production_cost, started_on: f.started_on || null, left_on: f.status === 'left' ? f.left_on : null,
      notes: f.notes.trim() || null, status: f.status, nssf_no: f.nssf_no.trim() || null,
      ...(f.kind !== 'employed' ? (person?.statutory != null ? { statutory: null } : {}) : f.statutory !== '' || person?.statutory != null ? { statutory: f.statutory === '' ? null : f.statutory === 'yes' } : {}),
    };
    setBusy(true);
    const { error: err } = person
      ? await supabase.from('staff').update(row).eq('id', person.id)
      : await supabase.from('staff').insert({ ...row, organization_id: organizationId, branch_id: branchId });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }
  return (
    <Modal title={person ? `Edit ${person.full_name}` : 'New staff member'} onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={save}>Save</button></>}>
      <div className="modal-form">
        <label className="pe-field"><span>Name</span><input className="form-input" autoFocus value={f.full_name} onChange={e => set({ full_name: e.target.value })} /></label>
        <div className="form-row">
          <label className="pe-field"><span>Employed or casual</span>
            <select className="form-input" value={f.kind} onChange={e => setKind(e.target.value)}>
              <option value="">Not set</option><option value="employed">Employed</option><option value="casual">Casual</option>
            </select></label>
          <label className="pe-field"><span>Job</span><input className="form-input" placeholder="e.g. Team leader, Driver" value={f.job_title} onChange={e => set({ job_title: e.target.value })} /></label>
        </div>
        <div className="form-row">
          <label className="pe-field"><span>Pay</span>
            <select className="form-input" value={f.pay_basis} onChange={e => set({ pay_basis: e.target.value })}>
              <option value="">{f.kind === 'employed' ? 'A monthly salary' : 'A day rate'} (usual)</option>
              <option value="daily">A day rate</option><option value="monthly">A monthly salary</option>
            </select></label>
          <label className="pe-field"><span>Amount ({(f.pay_basis || (f.kind === 'employed' ? 'monthly' : 'daily')) === 'daily' ? 'a day' : 'a month'})</span>
            <NumberInput step="any" min="0" className="form-input" value={f.pay_rate} onChange={e => set({ pay_rate: e.target.value })} /></label>
          <label className="pe-field"><span>Paid</span>
            <select className="form-input" value={f.pay_cycle} onChange={e => set({ pay_cycle: e.target.value })}>
              <option value="">{f.kind === 'employed' ? 'Every 2 weeks' : 'Weekly'} (usual)</option>
              {Object.entries(CYCLE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
        </div>
        {/* an employee's month at a glance (155, 2026-12-09) — casuals carry none of it */}
        {f.kind === 'employed' && (f.pay_basis || 'monthly') === 'monthly' && num(f.pay_rate) > 0 && (
          <TakeHomeBox salary={num(f.pay_rate)} statutory={f.statutory !== 'no'} personId={person?.id} />
        )}
        <div className="form-row">
          <label className="pe-field"><span>Phone</span><input className="form-input" inputMode="tel" value={f.phone} onChange={e => set({ phone: e.target.value })} /></label>
          {f.kind !== 'casual' && <label className="pe-field"><span>NSSF no.</span><input className="form-input" value={f.nssf_no} onChange={e => set({ nssf_no: e.target.value })} /></label>}
          <label className="pe-field"><span>Started</span><DateInput className="form-input" value={f.started_on} onChange={e => set({ started_on: e.target.value })} /></label>
        </div>
        {/* casuals carry no statutory items (154, 2026-12-08) — the choice is for employed staff only */}
        {f.kind === 'employed' && <label className="pe-field"><span>Statutory deductions (NSSF, PAYE; employer WCF, SDL)</span>
          <select className="form-input" value={f.statutory} onChange={e => set({ statutory: e.target.value })}>
            <option value="">{f.kind === 'employed' ? 'Yes' : 'No'} — as for {f.kind === 'employed' ? 'employed staff' : 'casuals'} (usual)</option>
            <option value="yes">Yes</option><option value="no">No</option>
          </select></label>}
        <label className="text-sm flex items-center gap-8"><input type="checkbox" checked={f.in_production_cost} onChange={e => set({ in_production_cost: e.target.checked })} /> Their pay is part of product cost (untick for office/running staff)</label>
        <label className="pe-field"><span>Notes</span><input className="form-input" value={f.notes} onChange={e => set({ notes: e.target.value })} /></label>
        {person && (
          <div className="form-row">
            <label className="text-sm flex items-center gap-8"><input type="checkbox" checked={f.status === 'left'} onChange={e => set({ status: e.target.checked ? 'left' : 'active' })} /> Has left</label>
            {f.status === 'left' && <label className="pe-field"><span>Left on</span><DateInput className="form-input" value={f.left_on} onChange={e => set({ left_on: e.target.value })} /></label>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* A week of attendance: click a day to cycle — worked a full day, half a day, not there */
/*
 * Week | Month (2026-11-09, the user), on Attendance and Personnel: the standard bar's look — ‹ › arrows, the
 * name and its dates, a button back to now, Week | Month on the right. Casuals open on this week, employees on this month.
 */
function useWeekMonth(today, defaultMode, start = null) {
  const [mode, setMode] = useState(start?.mode ?? defaultMode);
  const [monday, setMonday] = useState(start?.monday ?? mondayOf(today));
  const [monthStart, setMonthStart] = useState(start?.monthStart ?? `${today.slice(0, 7)}-01`);
  const isWeek = mode === 'week';
  const monthEnd = (() => { const [y, m] = monthStart.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); })();
  const from = isWeek ? monday : monthStart;
  const to = isWeek ? addDays(monday, 6) : monthEnd;
  const thisMon = mondayOf(today), thisMonth = `${today.slice(0, 7)}-01`;
  const atNow = isWeek ? monday === thisMon : monthStart === thisMonth;
  const label = isWeek ? (monday === thisMon ? 'This week' : monday === addDays(thisMon, -7) ? 'Last week' : 'Week')
    : (monthStart === thisMonth ? 'This month' : new Date(`${monthStart}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
  const shiftMonth = k => { const [y, m] = monthStart.split('-').map(Number); setMonthStart(new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 10)); };
  const bar = (
    <div className="dd-period period-bar">
      <button type="button" className="dd-step" aria-label="Earlier" onClick={() => (isWeek ? setMonday(addDays(monday, -7)) : shiftMonth(-1))}><ChevronLeft size={18} /></button>
      <button type="button" className="dd-step" aria-label="Later" disabled={atNow} onClick={() => (isWeek ? setMonday(addDays(monday, 7)) : shiftMonth(1))}><ChevronRight size={18} /></button>
      <span><strong>{label}</strong> · {shortRange(from, to > today ? today : to, today)}</span>
      {!atNow && <button type="button" className="btn btn-outline btn-sm dd-reset" onClick={() => (isWeek ? setMonday(thisMon) : setMonthStart(thisMonth))}>{isWeek ? 'This week' : 'This month'}</button>}
      <div className="filter-chips" role="group" aria-label="Week or month">
        <button type="button" className={`filter-chip${isWeek ? ' is-on' : ''}`} onClick={() => setMode('week')}>Week</button>
        <button type="button" className={`filter-chip${!isWeek ? ' is-on' : ''}`} onClick={() => setMode('month')}>Month</button>
      </div>
    </div>
  );
  return { mode, isWeek, monday, monthStart, from, to, label, bar };
}

/* Week or month (2026-11-09, the user): casuals open on this week, employees on this month; the bar is the standard
   period bar's look — ‹ › arrows, the name and its dates, a button back to now, Week | Month on the right */
function AttendanceWeek({ staff, branchId, today, canRecord, restDay, defaultMode = 'week' }) {
  // opened from a person's card: their week (?week=), only them (?person=)
  const [params] = useSearchParams();
  const asked = params.get('week');
  // opened from a person's card: their week (?week=) or month (?month=)
  const askedMonth = params.get('month');
  const wm = useWeekMonth(today, defaultMode, asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? { mode: 'week', monday: mondayOf(asked) }
    : askedMonth && /^\d{4}-\d{2}-01$/.test(askedMonth) ? { mode: 'month', monthStart: askedMonth } : null);
  const { mode, monday } = wm;
  const monthDays = Array.from({ length: Number(wm.to.slice(8)) }, (_, i) => addDays(wm.monthStart, i));
  const onePerson = staff.find(x => x.id === params.get('person'));
  const listed = onePerson ? [onePerson] : staff;
  const [marks, setMarks] = useState(null);       // `${staff_id}|${date}` → day_fraction
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const days = mode === 'month' ? monthDays : weekDays;
  const sunday = weekDays[6];
  const first = days[0], last = days[days.length - 1];

  async function load() {
    setError('');
    const { data, error: err } = await supabase.from('staff_attendance').select('staff_id, work_date, day_fraction')
      .gte('work_date', first).lte('work_date', last);
    if (err) { console.error(err); setError("We couldn't load attendance."); return; }
    setMarks(Object.fromEntries((data || []).map(a => [`${a.staff_id}|${a.work_date}`, Number(a.day_fraction)])));
  }
  useEffect(() => { load(); }, [first, last]); // eslint-disable-line react-hooks/exhaustive-deps

  // fraction: 1 / 0.5 worked, 0 clear, 'absent' an X (156, 2026-12-09)
  async function mark(staffId, date, fraction) {
    setBusy(`${staffId}|${date}`); setError('');
    const absent = fraction === 'absent';
    const { error: err } = await supabase.rpc('set_attendance', { p: { staff_id: staffId, work_date: date, day_fraction: absent ? 0 : fraction, ...(absent ? { absent: true } : {}) } });
    setBusy('');
    if (err) { setError(dbErrorMessage(err)); return; }
    setMarks(m => { const n = { ...m }; if (absent) n[`${staffId}|${date}`] = 0; else if (fraction) n[`${staffId}|${date}`] = fraction; else delete n[`${staffId}|${date}`]; return n; });
  }
  // click: blank → ✓ → ½ → blank (an X goes to ✓); double-click or hold: X, or clear an X
  const next = v => (v === 1 ? 0.5 : v === 0.5 ? 0 : 1);
  const clickTimer = useRef(null); const holdTimer = useRef(null); const held = useRef(false);
  const onCell = (sid, d, v) => { clearTimeout(clickTimer.current); clickTimer.current = setTimeout(() => mark(sid, d, next(v)), 230); };
  const onCellX = (sid, d, v) => { clearTimeout(clickTimer.current); mark(sid, d, v === 0 ? 0 : 'absent'); };
  const holdStart = (sid, d, v) => { held.current = false; clearTimeout(holdTimer.current); holdTimer.current = setTimeout(() => { held.current = true; onCellX(sid, d, v); }, 550); };
  const holdEnd = () => clearTimeout(holdTimer.current);
  // a month that has ended: its empty working days marked X at once (156)
  async function markMonthAbsent() {
    setError(''); setBusy('month');
    const { data: n, error: err } = await supabase.rpc('mark_month_absent', { p_branch: branchId, p_month: days[0], p_kind: staff.some(x => x.kind === 'employed') ? 'employed' : 'casual' });
    setBusy('');
    if (err) { setError(dbErrorMessage(err)); return; }
    setNote(`${n} empty day${n === 1 ? '' : 's'} marked X.`); load();
  }

  // who worked on a day, from that day's batches (the people ticked on each, 087)
  async function fillFromProduction(date) {
    setError('');
    const { data: batches, error: err } = await supabase.from('production_batches').select('worker_ids')
      .eq('branch_id', branchId).eq('batch_date', date).neq('status', 'void');
    if (err) { setError(dbErrorMessage(err)); return; }
    const ids = new Set((batches || []).flatMap(b => b.worker_ids || []));
    if (!ids.size) { setError(`No production with people ticked on ${date}.`); return; }
    for (const id of ids) if (!marks?.[`${id}|${date}`] && staff.some(s => s.id === id)) await mark(id, date, 1);
  }

  const isRest = d => new Date(`${d}T00:00:00Z`).getUTCDay() === restDay;
  const totalOf = id => days.reduce((t, d) => t + (isRest(d) ? 0 : marks?.[`${id}|${d}`] || 0), 0);
  // days attended out of the workdays so far — the shown days up to today, less the rest day and public
  // holidays (2026-11-27, the user)
  const workdays = days.filter(d => d <= today && !isRest(d) && !holidayOn(d)).length;
  return (
    <>
      {wm.bar}
      <div className="flex items-center gap-8" style={{ margin: '0 0 8px', flexWrap: 'wrap' }}>
        <p className="pl-help" style={{ margin: 0, flex: 1 }}>{canRecord ? 'Click a day: ✓ full → ½ half → empty. Double-click (or hold on a phone): ✕ absent.' : branchId ? 'You can see attendance here.' : 'Choose a branch to mark attendance.'}</p>
        {/* a month that has ended: its empty working days → ✕ (156, 2026-12-09) */}
        {canRecord && mode === 'month' && last < today && !onePerson && <button type="button" className={`btn btn-outline btn-sm${busy === 'month' ? ' btn-loading' : ''}`} disabled={!!busy || marks === null}
          title="Every empty working day of this month (Sundays and public holidays left out) becomes ✕ absent" onClick={markMonthAbsent}>Mark empty days ✕</button>}
      </div>
      {note && <div className="alert alert-success" role="status">{note}</div>}
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {onePerson && <p className="pl-help" style={{ marginBottom: 8 }}>Only {onePerson.full_name}. <Link to={`/staff?tab=${params.get('tab')}`}>Show everyone</Link></p>}
      <div className="card"><div className="table-container">
        <table className={`at-table${mode === 'month' ? ' at-month' : ''}`}>
          <thead><tr><th>Name</th>{days.map(d => (
            <th key={d} className={`at-day${isRest(d) || holidayOn(d) ? ' is-rest-col' : ''}`} title={holidayOn(d) ?? undefined}>{mode === 'month' ? <>{Number(d.slice(8))}<span className="at-wd">{new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'narrow', timeZone: 'UTC' })}</span></> : dayName(d)}
              {mode === 'week' && isRest(d) && <span className="at-rest">overtime</span>}
              {mode === 'week' && canRecord && d <= today && <button type="button" className="at-fill" title="Tick everyone who worked in that day's production" onClick={() => fillFromProduction(d)}>from production</button>}
            </th>))}<th className="num">Days</th></tr></thead>
          <tbody>
            {listed.length === 0 ? <tr><td colSpan={days.length + 2} className="text-muted">No one here yet — add them under Personnel.</td></tr>
            : [...listed].sort((a, b) => (a.kind === b.kind ? a.full_name.localeCompare(b.full_name) : a.kind === 'casual' ? -1 : 1)).map(s => (
              <tr key={s.id}>
                <td><strong>{s.full_name}</strong><div className="pl-help">{s.kind ? KIND[s.kind] : ''}{s.job_title ? ` · ${s.job_title}` : ''}</div></td>
                {days.map(d => {
                  const v = marks?.[`${s.id}|${d}`]; const k = `${s.id}|${d}`;
                  return (
                    <td key={d} className={`at-cell${isRest(d) || holidayOn(d) ? ' is-rest-col' : ''}`}>
                      <button type="button" className={`at-mark${v === 1 ? ' is-full' : v === 0.5 ? ' is-half' : v === 0 ? ' is-absent' : ''}`} disabled={!canRecord || d > today || busy === k || marks === null}
                        onClick={() => { if (held.current) { held.current = false; return; } onCell(s.id, d, v); }} onDoubleClick={() => onCellX(s.id, d, v)}
                        onTouchStart={() => holdStart(s.id, d, v)} onTouchEnd={holdEnd} onTouchMove={holdEnd} onContextMenu={e => e.preventDefault()}
                        title="Click: worked ✓ / half ½ · double-click or hold: absent X" aria-label={`${s.full_name} ${d}`}>{v === 1 ? '✓' : v === 0.5 ? '½' : v === 0 ? '✕' : ''}</button>
                    </td>
                  );
                })}
                <td className="num at-days" title={`${totalOf(s.id)} of ${workdays} workdays so far (Sundays and public holidays left out)`}>
                  <strong>{totalOf(s.id)}</strong><span className="pl-help">/{workdays}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div></div>
    </>
  );
}

/*
 * Payroll sheet, casuals (2026-10-30; employees by month: PayrollMonth): one pay period, one person a row — days, basic,
 * allowance, gross, every deduction, net. Employees and Casuals on their own
 * tabs. A row opens the person's pay in full with their salary slip; "Open pay
 * sheet" edits allowances and deductions, approves, pays or voids as before.
 */
function PayrollSheet({ kind, staff, today, money, currency, canRecord, canApprove, inBranch }) {
  const [sheets, setSheets] = useState(null);
  const [lines, setLines] = useState([]);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState('');
  const [openId, setOpenId] = useState(null);
  const [personLine, setPersonLine] = useState(null);
  const [search, setSearch] = useState('');
  async function load() {
    setError('');
    const [sh, li] = await Promise.all([
      supabase.from('pay_sheets').select('*').order('period_start', { ascending: false }).order('created_at', { ascending: false }),
      supabase.from('pay_sheet_lines').select('*'),
    ]);
    if (sh.error || li.error) { console.error(sh.error || li.error); setError("We couldn't load payroll."); setSheets([]); return; }
    setSheets(sh.data || []); setLines(li.data || []);
  }
  useEffect(() => { load(); }, []);
  const person = id => staff.find(s => s.id === id);
  const isMine = l => { const k = person(l.staff_id)?.kind ?? (l.pay_basis === 'daily' ? 'casual' : 'employed'); return (k === 'employed') === (kind === 'employed'); };
  const mine = useMemo(() => lines.filter(isMine), [lines, staff, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const here = useMemo(() => (sheets || []).filter(s => inBranch(s.branch_id) && (mine.some(l => l.sheet_id === s.id) || (s.cycle === 'weekly') === (kind !== 'employed'))), [sheets, mine, inBranch, kind]);
  const sheet = here.find(s => s.id === picked) ?? here.find(s => s.status !== 'void' && mine.some(l => l.sheet_id === s.id)) ?? here[0];
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mine.filter(l => l.sheet_id === sheet?.id && (!q || (person(l.staff_id)?.full_name ?? '').toLowerCase().includes(q)))
      .sort((a, b) => (person(a.staff_id)?.full_name ?? '').localeCompare(person(b.staff_id)?.full_name ?? ''));
  }, [mine, sheet, search, staff]); // eslint-disable-line react-hooks/exhaustive-deps
  const tot = f => rows.reduce((t, l) => t + (typeof f === 'function' ? f(l) : Number(l[f] || 0)), 0);
  const dedOf = l => Number(l.nssf_employee || 0) + Number(l.paye || 0) + Number(l.deductions || 0) + Number(l.advance_deductions || 0);
  const short = v => formatMoneyShort(v, currency);
  const cell = v => (Number(v) ? formatAmount(Number(v)) : '');
  // casuals: basic, gross, other deductions only — no allowance, overtime, NSSF, PAYE or advance (user, 2026-11-04)
  const employed = kind === 'employed';
  const COLS = [
    ['Basic', l => cell(l.base), 'base'],
    ...(employed ? [['Allowance', l => cell(l.additions), 'additions'], ['Overtime', l => cell(l.overtime), 'overtime']] : []),
    ['Gross', l => formatAmount(Number(l.gross ?? l.base)), l => Number(l.gross ?? l.base)],
    ...(employed ? [['NSSF', l => cell(l.nssf_employee), 'nssf_employee'], ['PAYE', l => cell(l.paye), 'paye']] : []),
    ['Other deductions', l => cell(l.deductions), 'deductions'],
    ...(employed ? [['Salary advance', l => cell(l.first_payment), 'first_payment'], ['Advance', l => cell(l.advance_deductions), 'advance_deductions']] : []),
  ];
  if (error) return <div className="card"><ErrorState message={error} onRetry={load} /></div>;
  if (sheets === null) return <div className="card"><span className="skeleton" /></div>;
  const label = s => `${dateText(s.period_start)} – ${dateText(s.period_end)} · ${STATUS[s.status]}`;
  return (
    <>
      <div className="mm-stats">
        <div className="mm-stat"><span className="pl-label">Gross pay</span><strong>{short(tot(l => Number(l.gross ?? l.base)))}</strong><span className="pl-help">{rows.length} {rows.length === 1 ? 'person' : 'people'}</span></div>
        <div className="mm-stat"><span className="pl-label">Deductions</span><strong>{short(tot(dedOf))}</strong><span className="pl-help">NSSF, PAYE, advances, other</span></div>
        <div className="mm-stat"><span className="pl-label">Net pay</span><strong>{short(tot('amount'))}</strong><span className="pl-help">{sheet ? STATUS[sheet.status] : 'no pay period yet'}</span></div>
      </div>
      <ListToolbar id="payroll-search" search={search} onSearch={setSearch} placeholder="Search name…" />
      <div className="flex items-center gap-8" style={{ margin: '0 0 12px', flexWrap: 'wrap' }}>
        {here.length === 0 ? <span className="pl-help">No pay periods yet</span> : (
          <StepBar nowLabel="Latest" value={sheet?.id ?? ''} onChange={setPicked}
            options={here.map(s => ({ value: s.id, label: s.period_start <= today && today <= s.period_end ? 'This week' : s.cycle === 'weekly' ? 'Week' : 'Pay period', note: `${dateText(s.period_start)} – ${dateText(s.period_end)} · ${STATUS[s.status]}` }))} />
        )}
        {sheet && <span className={`badge ${STATUS_BADGE[sheet.status]}`}>{STATUS[sheet.status]}</span>}
        {sheet?.status === 'draft' && sheet.rates_unverified?.length > 0 && <span className="pl-help text-warning">rates to verify</span>}
        <span style={{ marginLeft: 'auto' }} className="flex items-center gap-8">
          {sheet && rows.length > 0 && <a className="btn btn-outline btn-sm" href={`/print/payslips/${sheet.id}`} target="_blank" rel="noreferrer"><Printer size={13} /> All slips</a>}
          {sheet && <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpenId(sheet.id)}>Open pay sheet</button>}
        </span>
      </div>
      <div className="card"><div className="table-container">
        <table className="ps-table">
          <thead><tr><th>Name</th><th className="num">Days</th>{COLS.map(([h]) => <th key={h} className="num">{h} (TZS)</th>)}<th className="num">Net (TZS)</th></tr></thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={COLS.length + 3} className="text-muted">{search ? 'Nobody matches.' : 'No one in this period — attendance fills it.'}</td></tr>
            : rows.map(l => (
              <tr key={l.id} className="clickable-row" title="Open their pay in full" onClick={() => setPersonLine(l)}>
                <td><strong>{person(l.staff_id)?.full_name ?? '—'}</strong>{person(l.staff_id)?.job_title && <div className="pl-help">{person(l.staff_id).job_title}</div>}</td>
                <td className="num">{l.days != null ? Number(l.days) : ''}</td>
                {COLS.map(([h, f]) => <td key={h} className="num">{f(l)}</td>)}
                <td className="num"><strong>{formatAmount(Number(l.amount))}</strong></td>
              </tr>
            ))}
          </tbody>
          {rows.length > 0 && <tfoot><tr><td><strong>Total</strong></td><td className="num">{tot('days') || ''}</td>{COLS.map(([h, , k]) => <td key={h} className="num"><strong>{formatAmount(tot(k))}</strong></td>)}<td className="num"><strong>{money(tot('amount'))}</strong></td></tr></tfoot>}
        </table>
      </div></div>
      {openId && <SheetModal id={openId} staff={staff} money={money} today={today} canRecord={canRecord} canApprove={canApprove} onClose={() => { setOpenId(null); load(); }} onChanged={load} />}
      {personLine && sheet && <PersonPay line={personLine} sheet={sheet} person={person(personLine.staff_id)} money={money} onClose={() => setPersonLine(null)} />}
    </>
  );
}

/* One person's pay in a period, in full, with their salary slip */
function PersonPay({ line: l, sheet, person, money, onClose }) {
  const row = (label, v) => (Number(v) ? <tr key={label}><td>{label}</td><td className="num">{formatAmount(Number(v))}</td></tr> : null);
  const gross = Number(l.gross ?? l.base);
  const deductions = ['nssf_employee', 'paye', 'deductions', 'first_payment', 'advance_deductions'].reduce((t, k) => t + Number(l[k] || 0), 0);
  const employer = ['nssf_employer', 'wcf', 'sdl'].reduce((t, k) => t + Number(l[k] || 0), 0);
  return (
    <Modal title={person?.full_name ?? 'Pay'} onClose={onClose} size="lg"
      footer={<><a className="btn btn-primary" href={`/print/payslips/${sheet.id}?line=${l.id}`} target="_blank" rel="noreferrer"><Printer size={14} /> Salary slip</a>
        <button type="button" className="btn btn-outline" onClick={onClose}>Close</button></>}>
      <div className="modal-form">
        <p className="text-sm">{[person?.job_title, person?.kind ? KIND[person.kind] : null, person?.nssf_no && `NSSF no. ${person.nssf_no}`].filter(Boolean).join(' · ')}</p>
        <p className="text-sm">Period <strong>{dateText(sheet.period_start)} – {dateText(sheet.period_end)}</strong> · {STATUS[sheet.status]}{sheet.paid_on ? ` · paid ${dateText(sheet.paid_on)}` : ''}
          {l.days != null ? <> · <strong>{Number(l.days)}</strong> days attended</> : ''}{l.rate != null ? ` · ${formatAmount(Number(l.rate))} ${l.pay_basis === 'daily' ? 'a day' : 'a month'}` : ''}</p>
        <div className="pp-grid">
          <table className="pp-table">
            <thead><tr><th>Earnings</th><th className="num">TZS</th></tr></thead>
            <tbody><tr><td>Basic pay</td><td className="num">{formatAmount(Number(l.base))}</td></tr>{row('Allowance', l.additions)}{row('Overtime', l.overtime)}</tbody>
            <tfoot><tr><td><strong>Gross pay</strong></td><td className="num"><strong>{formatAmount(gross)}</strong></td></tr></tfoot>
          </table>
          <table className="pp-table">
            <thead><tr><th>Deductions</th><th className="num">TZS</th></tr></thead>
            <tbody>{row('NSSF (employee)', l.nssf_employee)}{row('PAYE', l.paye)}{row(`Other deductions${l.note ? ` (${l.note})` : ''}`, l.deductions)}{row('First payment already paid', l.first_payment)}{row('Advance / loan taken back', l.advance_deductions)}
              {deductions === 0 && <tr><td className="text-muted" colSpan={2}>None</td></tr>}</tbody>
            <tfoot><tr><td><strong>Total deductions</strong></td><td className="num"><strong>{formatAmount(deductions)}</strong></td></tr></tfoot>
          </table>
        </div>
        <div className="pp-net"><span>Net pay</span><strong>{money(Number(l.amount))}</strong></div>
        {employer > 0 && <p className="pl-help">The employer also pays: NSSF {formatAmount(Number(l.nssf_employer || 0))} · WCF {formatAmount(Number(l.wcf || 0))} · SDL {formatAmount(Number(l.sdl || 0))}.</p>}
      </div>
    </Modal>
  );
}

function SheetModal({ id, staff, money, today, canRecord: mayRecord, canApprove: mayApprove, onClose, onChanged }) {
  const { userRoles } = useAuth();
  const [sheet, setSheet] = useState(null);
  const [lines, setLines] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [edits, setEdits] = useState({});       // line id → { additions, deductions, note }
  const [pay, setPay] = useState({ paid_on: today, account_id: '' });
  const [voidReason, setVoidReason] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    const [s, l] = await Promise.all([
      supabase.from('pay_sheets').select('*').eq('id', id).single(),
      supabase.from('pay_sheet_lines').select('*').eq('sheet_id', id),
    ]);
    if (s.error) { setError(dbErrorMessage(s.error)); return; }
    setSheet(s.data); setLines(l.data || []); setEdits({});
    const a = await supabase.from('payment_accounts').select('id, name, status').eq('branch_id', s.data.branch_id).order('display_order');
    setAccounts((a.data || []).filter(x => x.status === 'active'));
  }
  useEffect(() => { load(); }, [id]);
  const nameOf = sid => staff.find(s => s.id === sid)?.full_name ?? '';
  const draft = sheet?.status === 'draft';
  // casuals' weekly sheets are the branch manager's: directors see them read-only (115, 2026-11-09)
  const directorReadOnly = sheet?.cycle === 'weekly' && primaryRole(userRoles) === 'director';
  const canRecord = mayRecord && !directorReadOnly;
  const canApprove = mayApprove && !directorReadOnly;
  // a casuals' sheet: no allowance, overtime, NSSF, PAYE, first payment or advance columns (2026-11-04)
  const casual = lines.length ? lines.every(l => staff.find(p => p.id === l.staff_id)?.kind === 'casual') : sheet?.cycle === 'weekly';
  const run = async (fn, after) => {
    setError(''); setBusy(true);
    const { error: err } = await fn();
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return false; }
    await load(); onChanged(); after?.();
    return true;
  };
  async function saveEdits() {
    for (const [lineId, e] of Object.entries(edits)) {
      const ok = await run(() => supabase.rpc('update_pay_sheet_line', { p_line: lineId, p: e }));
      if (!ok) return false;
    }
    return true;
  }
  const val = (l, k) => edits[l.id]?.[k] ?? (k === 'note' ? l.note ?? '' : String(Number(l[k]) || ''));
  const setVal = (l, k, v) => setEdits(m => ({ ...m, [l.id]: { ...(m[l.id] || {}), [k]: v } }));
  // net as typed: NSSF and PAYE as last worked out (they follow the additions once saved)
  const grossOf = l => Number(l.base) + (num(val(l, 'additions')) || 0) + Number(l.overtime || 0);
  const amountOf = l => Math.max(grossOf(l) - Number(l.nssf_employee || 0) - Number(l.paye || 0) - (num(val(l, 'deductions')) || 0) - Number(l.first_payment || 0) - Number(l.advance_deductions || 0), 0);
  const total = lines.reduce((t, l) => t + amountOf(l), 0);
  const sorted = [...lines].sort((a, b) => (a.pay_basis === b.pay_basis ? nameOf(a.staff_id).localeCompare(nameOf(b.staff_id)) : a.pay_basis === 'daily' ? -1 : 1));
  const missing = lines.filter(l => l.rate == null);
  const unverified = sheet?.rates_unverified || [];
  const tot = f => lines.reduce((t, l) => t + Number(l[f] || 0), 0);
  if (!sheet) return <Modal title="Pay sheet" onClose={onClose}>{error ? <div className="alert alert-error">{error}</div> : <span className="skeleton" />}</Modal>;
  return (
    <Modal title={`${CYCLE[sheet.cycle]} pay · ${dateText(sheet.period_start)} – ${dateText(sheet.period_end)}`} onClose={onClose} size="lg"
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        {sheet.status !== 'void' && (sheet.status === 'draft' ? canRecord : canApprove) && voidReason === null &&
          <button type="button" className="btn btn-ghost" onClick={() => setVoidReason('')}>Void…</button>}
        {draft && canRecord && <button type="button" className="btn btn-outline" disabled={busy} onClick={async () => { if (await saveEdits()) run(() => supabase.rpc('refresh_pay_sheet', { p_sheet: id })); }}><RefreshCw size={14} /> Refresh</button>}
        {draft && canRecord && Object.keys(edits).length > 0 && <button type="button" className="btn btn-outline" disabled={busy} onClick={saveEdits}>Save changes</button>}
        {draft && canApprove && <button type="button" className="btn btn-primary" disabled={busy || missing.length > 0 || unverified.length > 0} onClick={async () => { if (await saveEdits()) run(() => supabase.rpc('approve_pay_sheet', { p_sheet: id })); }}>Approve {money(total)}</button>}
        {sheet.status === 'approved' && canApprove && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(() => supabase.rpc('pay_pay_sheet', { p_sheet: id, p: pay }))}>Mark paid {money(Number(sheet.total))}</button>}
        {lines.length > 0 && <a className="btn btn-outline" href={`/print/payslips/${id}`} target="_blank" rel="noreferrer">Payslips</a>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Close</button></>}>
      <div className="modal-form">
        {sheet.cycle === 'weekly' && sheet.status !== 'void' && <p className="pl-help">{directorReadOnly ? 'The branch manager handles this sheet.' : 'Approved, its total goes on the weekly cash request of ' + dateText(sheet.period_end) + '.'}</p>}
        <p className="text-sm">Status: <strong>{STATUS[sheet.status]}</strong>{sheet.paid_on ? ` on ${dateText(sheet.paid_on)} — net pay recorded as a Wages expense${sheet.statutory_expense_id ? ', PAYE/NSSF/WCF/SDL as a Statutory expense (owed until remitted)' : ''}` : ''}{sheet.void_reason ? ` — ${sheet.void_reason}` : ''}</p>
        {draft && unverified.length > 0 && <div className="alert alert-warning">Rates to verify: {unverified.map(c => RATE_NAME[c]).join(', ')}. The Technical admin or a director checks them with TRA / NSSF / WCF and confirms them under ⚙ — then Refresh and approve.</div>}
        {missing.length > 0 && <div className="alert alert-warning">Pay not set for {missing.map(l => nameOf(l.staff_id)).join(', ')} — set it under Staff, then Refresh.</div>}
        <div className="table-container">
          <table className="ps-table">
            <thead><tr><th>Name</th><th className="num">Days</th><th className="num">Rate (TZS)</th><th className="num">Pay (TZS)</th>{!casual && <><th className="num">Allowance (TZS)</th><th className="num" title="From each person's overtime entries">Overtime (TZS)</th></>}<th className="num">Gross (TZS)</th>{!casual && <><th className="num">NSSF (TZS)</th><th className="num">PAYE (TZS)</th></>}<th className="num">Other deductions (TZS)</th>{!casual && <><th className="num">First payment (TZS)</th><th className="num">Advances (TZS)</th></>}<th className="num">Net (TZS)</th><th>Note</th></tr></thead>
            <tbody>
              {sorted.length === 0 ? <tr><td colSpan={casual ? 8 : 14} className="text-muted">No one on this sheet — no days attended in the period.</td></tr>
              : sorted.map(l => (
                <tr key={l.id}>
                  <td><strong>{nameOf(l.staff_id)}</strong>{l.part === 'advance' ? <div className="pl-help">first payment — no deductions</div> : l.part === 'balance' ? <div className="pl-help">the month, with deductions</div> : null}</td>
                  <td className="num">{l.days != null ? Number(l.days) : <span className="pl-help">—</span>}</td>
                  <td className="num">{l.rate == null ? <span className="text-warning">not set</span> : <>{formatAmount(Number(l.rate))}<span className="pl-help"> {l.pay_basis === 'daily' ? '/day' : '/month'}</span></>}</td>
                  <td className="num">{formatAmount(Number(l.base))}</td>
                  {!casual && <><td className="num">{draft && canRecord
                    ? <NumberInput step="any" min="0" className="form-input" style={{ width: 90 }} value={val(l, 'additions')} onChange={e => setVal(l, 'additions', e.target.value)} />
                    : Number(l.additions) ? formatAmount(Number(l.additions)) : ''}</td>
                  <td className="num">{Number(l.overtime) ? formatAmount(Number(l.overtime)) : ''}</td></>}
                  <td className="num">{formatAmount(grossOf(l))}</td>
                  {!casual && <><td className="num">{Number(l.nssf_employee) ? formatAmount(Number(l.nssf_employee)) : <span className="pl-help">{l.statutory ? '0' : '—'}</span>}</td>
                  <td className="num">{Number(l.paye) ? formatAmount(Number(l.paye)) : <span className="pl-help">{l.statutory ? '0' : '—'}</span>}</td></>}
                  <td className="num">{draft && canRecord
                    ? <NumberInput step="any" min="0" className="form-input" style={{ width: 90 }} value={val(l, 'deductions')} onChange={e => setVal(l, 'deductions', e.target.value)} />
                    : Number(l.deductions) ? formatAmount(Number(l.deductions)) : ''}</td>
                  {!casual && <><td className="num" title="The month's first payment, already paid">{Number(l.first_payment) ? formatAmount(Number(l.first_payment)) : ''}</td>
                  <td className="num" title="Advances and loans taken back (Advances tab)">{Number(l.advance_deductions) ? formatAmount(Number(l.advance_deductions)) : ''}</td></>}
                  <td className="num"><strong>{formatAmount(amountOf(l))}</strong></td>
                  <td>{draft && canRecord ? <input className="form-input" style={{ width: 140 }} placeholder="e.g. advance" value={val(l, 'note')} onChange={e => setVal(l, 'note', e.target.value)} /> : l.note || ''}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={casual ? 4 : 5}><strong>Total</strong></td>{!casual && <td className="num">{formatAmount(tot('overtime'))}</td>}<td className="num">{formatAmount(lines.reduce((t, l) => t + grossOf(l), 0))}</td>{!casual && <><td className="num">{formatAmount(tot('nssf_employee'))}</td><td className="num">{formatAmount(tot('paye'))}</td></>}<td className="num">{formatAmount(lines.reduce((t, l) => t + (num(val(l, 'deductions')) || 0), 0))}</td>{!casual && <><td className="num">{formatAmount(tot('first_payment'))}</td><td className="num">{formatAmount(tot('advance_deductions'))}</td></>}<td className="num"><strong>{money(total)}</strong></td><td /></tr></tfoot>
          </table>
        </div>
        {(tot('nssf_employer') + tot('wcf') + tot('sdl')) > 0 && (
          <p className="pl-help">Employer on top of pay: NSSF {formatAmount(tot('nssf_employer'))} · WCF {formatAmount(tot('wcf'))} · SDL {formatAmount(tot('sdl'))} · to remit {money(tot('nssf_employer') + tot('wcf') + tot('sdl') + tot('nssf_employee') + tot('paye'))}</p>
        )}
        {sheet.status === 'approved' && canApprove && (
          <div className="form-row">
            <label className="pe-field"><span>Paid on</span><DateInput className="form-input" max={today} value={pay.paid_on} onChange={e => setPay({ ...pay, paid_on: e.target.value })} /></label>
            <label className="pe-field"><span>Paid from</span>
              <select className="form-input" value={pay.account_id} onChange={e => setPay({ ...pay, account_id: e.target.value })}>
                <option value="">Cash</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></label>
          </div>
        )}
        {voidReason !== null && (
          <div className="form-row">
            <label className="pe-field" style={{ flex: 1 }}><span>Why void it?{sheet.status === 'paid' ? ' (its Wages expense is voided too)' : ''}</span>
              <input className="form-input" autoFocus value={voidReason} onChange={e => setVoidReason(e.target.value)} /></label>
            <button type="button" className="btn btn-danger" disabled={busy || !voidReason.trim()} onClick={() => run(() => supabase.rpc('void_pay_sheet', { p_sheet: id, p_reason: voidReason }), () => setVoidReason(null))}>Void sheet</button>
            <button type="button" className="btn btn-ghost" onClick={() => setVoidReason(null)}>Cancel</button>
          </div>
        )}
      </div>
    </Modal>
  );
}

/*
 * The company's pay settings (089, 091) — set by the Technical admin or a
 * director: working days a month (a salary by the day); twice-a-month pay —
 * the first payment (1st–15th) as a % of the salary or of what was earned,
 * with no deductions, and the month's pay on the second payment (by
 * attendance or the full salary), where NSSF and PAYE are taken.
 */
function WorkDaysCard() {
  const { can } = useAuth();
  const canSet = can('payroll.rates');
  const [cfg, setCfg] = useState(null);
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    supabase.from('payroll_settings').select('*').maybeSingle().then(({ data, error }) => {
      if (error) { setCfg(false); return; }
      const v = { work_days_a_month: Number(data?.work_days_a_month ?? WORK_DAYS_DEFAULT), first_half_mode: data?.first_half_mode ?? 'advance',
        first_half_pct: Number(data?.first_half_pct ?? 50), month_pay_basis: data?.month_pay_basis ?? 'attendance', rest_day_rate: Number(data?.rest_day_rate ?? 2) };
      setCfg(v); setF({ ...v, work_days_a_month: String(v.work_days_a_month), first_half_pct: String(v.first_half_pct), rest_day_rate: String(v.rest_day_rate) });
    });
  }, []);
  if (cfg === false || cfg === null) return null;   // before 089
  const changed = JSON.stringify({ ...f, work_days_a_month: Number(f.work_days_a_month), first_half_pct: Number(f.first_half_pct), rest_day_rate: Number(f.rest_day_rate) }) !== JSON.stringify(cfg);
  const set = patch => setF(x => ({ ...x, ...patch }));
  async function save() {
    setMsg(''); setBusy(true);
    const p = { ...f, work_days_a_month: Number(f.work_days_a_month), first_half_pct: Number(f.first_half_pct), rest_day_rate: Number(f.rest_day_rate) };
    const { error } = await supabase.rpc('set_payroll_settings', { p });
    setBusy(false);
    if (error) { setMsg(dbErrorMessage(error)); return; }
    setCfg(p); setMsg('Saved — draft pay sheets updated.');
  }
  return (
    <section className="card" style={{ marginTop: 12 }}>
      <div className="card-header"><h2 className="card-title">Pay settings</h2></div>
      <div className="card-body" style={{ paddingTop: 6 }}>
        <div className="form-row">
          <label className="pe-field"><span>Working days a month</span>
            <input className="form-input" inputMode="decimal" value={f.work_days_a_month} disabled={!canSet} onChange={e => set({ work_days_a_month: e.target.value })} /></label>
          <label className="pe-field" title="Ticking someone on the rest day adds overtime at this rate, which can be adjusted"><span>Sunday pay, times a normal day</span>
            <input className="form-input" inputMode="decimal" value={f.rest_day_rate} disabled={!canSet} onChange={e => set({ rest_day_rate: e.target.value })} /></label>
          <label className="pe-field"><span>First payment (1st–15th), %</span>
            <input className="form-input" inputMode="decimal" value={f.first_half_pct} disabled={!canSet} onChange={e => set({ first_half_pct: e.target.value })} /></label>
          <label className="pe-field"><span>… of</span>
            <select className="form-input" value={f.first_half_mode} disabled={!canSet} onChange={e => set({ first_half_mode: e.target.value })}>
              <option value="advance">the monthly salary (an advance)</option>
              <option value="earned">what was earned 1st–15th (by attendance)</option>
            </select></label>
          <label className="pe-field"><span>Month's pay (second payment)</span>
            <select className="form-input" value={f.month_pay_basis} disabled={!canSet} onChange={e => set({ month_pay_basis: e.target.value })}>
              <option value="attendance">by attendance — days × salary ÷ working days</option>
              <option value="salary">the full salary</option>
            </select></label>
        </div>
        <p className="text-xs text-muted" style={{ margin: '8px 0' }}>
          Salaried staff paid every 2 weeks: the first payment carries no deductions; the second takes the month's pay, NSSF and PAYE on it, other deductions,
          then the first payment already made. {Number(f.work_days_a_month) === 26 ? '26 days = Monday to Saturday.' : ''}
        </p>
        <div className="flex items-center gap-8">
          {canSet && <button type="button" className="btn btn-primary btn-sm" disabled={busy || !changed} onClick={save}>Save</button>}
          {msg && <span className="pl-help">{msg}</span>}
        </div>
      </div>
    </section>
  );
}
