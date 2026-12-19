import { supabase } from './supabase';
import { loadCuring, loadLowStock } from './dashboard';
import { loadMaterialUse } from './reports';
import { stockAtCost } from './statements';
import { dateText, tableDate } from './format';

/*
 * The director's dashboard (2026-10-30, draft 2 of the design), read only, at
 * the chosen branch. Three cards for a period: Sales (money received), Weekly
 * cash (sent, spent, left), Purchases (bought, paid, still to pay); production
 * for the period; stock at cost with what's at risk; six months of money in
 * against money out; branches side by side. Each block loads on its own, so
 * one failing leaves the others standing. Weeks run Sunday to Saturday, as on
 * the Weekly cash page.
 */
const n = v => Number(v || 0);
const sum = (rows, f) => rows.reduce((t, x) => t + n(f(x)), 0);
const safe = p => p.catch(e => { console.error(e); return null; });
const iso = d => d.toISOString().slice(0, 10);
const utc = s => new Date(`${s}T00:00:00Z`);
export const dayShift = (d, k) => { const x = utc(d); x.setUTCDate(x.getUTCDate() + k); return iso(x); };
const monthsBack = (m, k) => { const d = utc(`${m}-01`); d.setUTCMonth(d.getUTCMonth() - k); return iso(d).slice(0, 7); };
const lastDay = m => { const x = utc(`${m}-01`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return iso(x); };
// the work week: Monday to Saturday; a Sunday (emergencies) opens the week, as on the casuals' pay (115, 2026-11-11)
const weekStartOf = d => dayShift(d, -utc(d).getUTCDay());
const daysSinceMonday = d => { const w = utc(d).getUTCDay(); return w === 0 ? 0 : w - 1; };
const shortDay = d => dateText(d);
export const monthShort = m => utc(`${m}-01`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }).replace('Sept', 'Sep');
const monthLong = m => utc(`${m}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const inRange = (d, from, to) => !!d && d >= from && d <= to;
const USE_DAYS = 14;      // recent use a material's days left are worked out from
const LOW_DAYS = 7;       // fewer days left than this counts as at risk

/**
 * The periods the arrows and the period dropdown offer; the first, today, is the default.
 * The earlier days of this week (back to Monday) come after yesterday.
 * Each: { key, label, note, from, to, compare: { from, to, label } }
 */
export function periodsFor(today) {
  const month = today.slice(0, 7);
  const sameDayIn = m => [`${m}-${today.slice(8)}`, lastDay(m)].sort()[0];
  const y = dayShift(today, -1);
  const sun = weekStartOf(today);
  const lastSun = dayShift(sun, -7);
  const prevM = monthsBack(month, 1);
  const prevPrev = monthsBack(month, 2);
  const quarterStart = monthsBack(month, (Number(month.slice(5)) - 1) % 3);
  const prevQ = monthsBack(quarterStart, 3);
  const year = today.slice(0, 4);
  const lastYear = String(Number(year) - 1);
  const earlier = Array.from({ length: Math.max(daysSinceMonday(today) - 1, 0) }, (_, i) => {
    const d = dayShift(today, -(i + 2));
    return { key: `day-${i + 2}`, label: utc(d).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }), note: dateText(d), from: d, to: d, compare: { from: dayShift(d, -1), to: dayShift(d, -1), label: 'the day before' } };
  });
  return [
    { key: 'today', label: 'Today', note: dateText(today), from: today, to: today, compare: { from: y, to: y, label: 'yesterday' } },
    { key: 'yesterday', label: 'Yesterday', note: dateText(y), from: y, to: y, compare: { from: dayShift(y, -1), to: dayShift(y, -1), label: 'the day before' } },
    ...earlier,
    { key: 'week', label: 'This week', note: `${shortDay(sun)} – ${shortDay(dayShift(sun, 5))}`, from: sun, to: today, compare: { from: lastSun, to: dayShift(today, -7), label: 'last week' } },
    { key: 'lastweek', label: 'Last week', note: `${shortDay(lastSun)} – ${shortDay(dayShift(lastSun, 5))}`, from: lastSun, to: dayShift(lastSun, 6), compare: { from: dayShift(lastSun, -7), to: dayShift(lastSun, -1), label: 'the week before' } },
    { key: 'month', label: 'This month', note: monthLong(month), from: `${month}-01`, to: today, compare: { from: `${prevM}-01`, to: sameDayIn(prevM), label: `same days ${monthShort(prevM)}` } },
    { key: 'lastmonth', label: 'Last month', note: monthLong(prevM), from: `${prevM}-01`, to: lastDay(prevM), compare: { from: `${prevPrev}-01`, to: lastDay(prevPrev), label: monthShort(prevPrev) } },
    { key: 'quarter', label: 'This quarter', note: `${monthShort(quarterStart)} – today`, from: `${quarterStart}-01`, to: today, compare: { from: `${prevQ}-01`, to: sameDayIn(monthsBack(month, 3)), label: 'same days last quarter' } },
    { key: 'lastquarter', label: 'Last quarter', note: `${monthShort(prevQ)} – ${monthShort(monthsBack(quarterStart, 1))} ${prevQ.slice(0, 4)}`, from: `${prevQ}-01`, to: lastDay(monthsBack(quarterStart, 1)), compare: { from: `${monthsBack(prevQ, 3)}-01`, to: lastDay(monthsBack(prevQ, 1)), label: 'the quarter before' } },
    { key: 'year', label: 'This year', note: year, from: `${year}-01-01`, to: today, compare: { from: `${lastYear}-01-01`, to: `${lastYear}${today.slice(4)}`, label: `same days ${lastYear}` } },
    { key: 'lastyear', label: 'Last year', note: lastYear, from: `${lastYear}-01-01`, to: `${lastYear}-12-31`, compare: { from: `${Number(lastYear) - 1}-01-01`, to: `${Number(lastYear) - 1}-12-31`, label: String(Number(lastYear) - 1) } },
  ];
}

/** How a period's table is broken down: a week by days, a month by weeks, a quarter or year by months */
export const grainOf = key => ({ month: 'week', lastmonth: 'week', quarter: 'month', lastquarter: 'month', year: 'month', lastyear: 'month' }[key] ?? 'day');

/** The back arrow's path, nearest first: today, each day back to Monday, last week, last month */
export function periodSteps(today) {
  const days = daysSinceMonday(today);
  return ['today', ...(days >= 1 ? ['yesterday'] : []), ...Array.from({ length: Math.max(days - 1, 0) }, (_, i) => `day-${i + 2}`), 'lastweek', 'lastmonth'];
}

/** Open material orders with no purchase yet, each with its supplier and what it costs (129) */
export async function loadOrdersToPay() {
  const [o, p] = await Promise.all([
    supabase.from('purchase_orders').select('id, po_no, branch_id, order_date, request_id, amount_paid, paid_on, supplier:suppliers(id, name, phone, pay_bank, pay_account_no, pay_account_name), lines:purchase_order_lines(line_no, kind, quantity, unit_price, unit_id, material_id, material:materials(name), unit:units(symbol))').eq('status', 'open'),
    supabase.from('purchases').select('purchase_order_id').eq('status', 'recorded').not('purchase_order_id', 'is', null),
  ]);
  const bought = new Set((p.data || []).map(x => x.purchase_order_id));
  return (o.data || []).filter(x => !bought.has(x.id) && (x.lines || []).length && (x.lines || []).every(l => l.kind !== 'expense'))
    .map(x => { const amount = (x.lines || []).reduce((t, l) => t + Number(l.quantity) * Number(l.unit_price ?? 0), 0);
      return { ...x, amount, paid: Number(x.amount_paid || 0), toPay: Math.round((amount - Number(x.amount_paid || 0)) * 100) / 100, priced: (x.lines || []).every(l => l.unit_price != null) }; })
    // paid in full: off the directors' list; it waits on Orders for the branch to record the purchase (131)
    .filter(x => x.toPay > 0.01)
    .sort((a, b) => (a.order_date < b.order_date ? 1 : -1));
}

/** A branch's daily report counts as updated when something is recorded for that day (production, meter readings);
 *  it stays first for each director until that director opens it (151, 2026-12-02, the user). Last three days. */
async function loadDailyUpdates({ inBranch, today }) {
  const since = dayShift(today, -2);
  const [b, r, s] = await Promise.all([
    supabase.from('production_batches').select('branch_id, batch_date, created_at, updated_at').gte('batch_date', since),
    supabase.from('power_readings').select('branch_id, read_on, created_at').gte('read_on', since),
    supabase.from('daily_report_seen').select('branch_id, day, seen_at').gte('day', since),
  ]);
  if (s.error) return null;   // before 151 is live
  const last = {};
  const note = (branch, day, at) => {
    if (!branch || !day || !at || !inBranch(branch)) return;
    const k = `${branch}|${day}`;
    if (!last[k] || new Date(at) > new Date(last[k])) last[k] = at;
  };
  for (const x of b.data || []) note(x.branch_id, x.batch_date, x.updated_at && x.updated_at > x.created_at ? x.updated_at : x.created_at);
  for (const x of r.data || []) note(x.branch_id, x.read_on, x.created_at);
  const seen = Object.fromEntries((s.data || []).map(x => [`${x.branch_id}|${x.day}`, x.seen_at]));
  return Object.entries(last).filter(([k, at]) => !seen[k] || new Date(seen[k]) < new Date(at))
    .map(([k, at]) => { const [branch_id, day] = k.split('|'); return { branch_id, day, at }; })
    .sort((x, y) => (x.day === y.day ? (x.at < y.at ? 1 : -1) : x.day < y.day ? 1 : -1));
}

export async function loadNeeds({ inBranch, today }) {
  const [ch, cr, ps, pr, pp, po, daily] = await Promise.all([
    supabase.from('pending_changes').select('branch_id').eq('status', 'pending'),
    // approved is not paid: it stays here until it is paid (2026-11-16, the user)
    supabase.from('cash_requests').select('branch_id, status').in('status', ['with_directors', 'approved']),
    supabase.from('pay_sheets').select('branch_id, status, period_end, cycle').in('status', ['draft', 'approved']).neq('cycle', 'weekly'),   // casuals' sheets are the BM's (115)
    supabase.from('purchase_requests').select('branch_id').eq('status', 'waiting'),
    // proofs of payment waiting for a director (105)
    supabase.from('sale_payment_proofs').select('branch_id').eq('status', 'waiting'),
    // pay first (129): an approved order goes to the directors to pay
    loadOrdersToPay(),
    loadDailyUpdates({ inBranch, today }).catch(() => null),
  ]);
  const pay = (ps.data || []).filter(x => inBranch(x.branch_id));
  const cash = (cr.data || []).filter(x => inBranch(x.branch_id));
  return [
    // on top, its number in the status colour: orange to approve, blue approved and to pay (2026-12-19, the user)
    { key: 'cash', count: cash.length, label: 'weekly cash requests', to: '/weekly-cash', tone: cash.some(x => x.status === 'with_directors') ? 'ask-moving' : 'ask-approved' },
    // then the daily report, until each director has read it (2026-12-02, the user)
    { key: 'daily', count: daily?.length ?? 0, label: 'daily report updated', to: '/daily-report', rows: daily ?? [] },
    { key: 'requests', count: (pr.data || []).filter(x => inBranch(x.branch_id)).length, label: 'purchase requests waiting', to: '/orders' },
    { key: 'orders', count: po.filter(x => inBranch(x.branch_id)).length, label: 'orders to pay', to: '/orders' },
    { key: 'proofs', count: (pp.data || []).filter(x => inBranch(x.branch_id)).length, label: 'payments to confirm', to: '/approvals?tab=payments' },
    { key: 'approvals', count: (ch.data || []).filter(x => !x.branch_id || inBranch(x.branch_id)).length, label: 'approvals waiting', to: '/approvals' },
    // approving pay sheets is the branch's work, not the directors' (2026-11-09, the user)
    { key: 'pay-pay', count: pay.filter(x => x.status === 'approved').length, label: 'pay sheets to pay', to: '/staff?tab=pay' },
  ].filter(x => x.count > 0);
}

/** Everything the cards and their detail pages count, once; a period is then only a filter */
export async function loadMoneyData() {
  const [pa, mv, cr, pu, tot, ba, sa, ac, wx, wp, sp, dx, dpp, dp] = await Promise.all([
    supabase.from('sale_payments').select('paid_on, amount, sale:sales!inner(branch_id)'),
    supabase.from('cash_movements').select('branch_id, day, direction, amount, kind'),
    supabase.from('cash_requests').select('branch_id, week_ending, status, opening_balance, last_week'),
    supabase.from('purchases').select('id, branch_id, purchase_date, amount_paid, invoice_reference, supplier:suppliers(name), lines:purchase_lines(line_amount, unit_price, tx:inventory_transactions(entered_quantity, material:materials(name), unit:units!inventory_transactions_entered_unit_id_fkey(symbol)))').neq('status', 'void'),
    supabase.from('purchase_totals').select('purchase_id, total, amount_paid, balance'),
    supabase.from('production_batches').select('branch_id, batch_date, cement_bags, status, outputs:production_batch_outputs(is_primary), rejects:production_batch_rejects(pieces)').neq('status', 'void'),
    // the sales made (2026-11-03: the Sales card counts these, as the Sales book lists them)
    supabase.from('sales').select('id, sale_no, branch_id, sale_date, total, lines:sale_lines(line_no, product_id, item_name, color_id, quantity, total), payments:sale_payments(id, account_id, amount, paid_on)').in('stage', ['order', 'invoice']),
    supabase.from('payment_accounts').select('id, name'),
    // what was paid out of the weekly cash only (121) — the Weekly cash card counts these, not all spending
    // (2026-11-16, the user: "this is not all purchases, only the weekly cash")
    supabase.from('expenses').select('branch_id, paid_on, amount_paid').eq('status', 'recorded').eq('from_weekly_cash', true).gt('amount_paid', 0),
    supabase.from('purchase_payments').select('paid_on, amount, purchase:purchases!inner(branch_id, status)').eq('from_weekly_cash', true).eq('purchase.status', 'recorded'),
    // 2026-12-02, the user: Sales split into payment confirmed by a director / not yet; Expenditure = the directors' money out —
    // purchases and expenses they paid directly, weekly cash sent, bills (electricity, and Pay › Other: rent, internet, licences…)
    supabase.from('sale_payment_proofs').select('payment_id').eq('status', 'confirmed'),
    supabase.from('expenses').select('branch_id, paid_on, amount_paid, category:expense_categories(name)').eq('status', 'recorded').eq('from_weekly_cash', false).gt('amount_paid', 0),
    supabase.from('purchase_payments').select('paid_on, amount, purchase:purchases!inner(branch_id, status)').eq('from_weekly_cash', false).eq('purchase.status', 'recorded'),
    supabase.from('director_payments').select('branch_id, kind, ref_id, amount, paid_on').in('kind', ['other', 'expense', 'salaries']),
  ]);
  const err = pa.error || mv.error || cr.error || pu.error;
  if (err) throw err;
  const totals = Object.fromEntries((tot.data || []).map(t => [t.purchase_id, t]));
  return {
    received: (pa.data || []).map(p => ({ branch_id: p.sale.branch_id, day: p.paid_on, amount: n(p.amount) })),
    moves: mv.data || [],
    requests: (cr.data || []).filter(r => !['cancelled', 'rejected'].includes(r.status)),
    purchases: (pu.data || []).map(p => ({ id: p.id, raw: p, supplier: p.supplier?.name ?? '', ref: p.invoice_reference, branch_id: p.branch_id, day: p.purchase_date, total: n(totals[p.id]?.total), paid: n(totals[p.id]?.amount_paid), toPay: Math.max(n(totals[p.id]?.balance), 0),
      items: (p.lines || []).filter(l => l.tx?.material?.name).map(l => ({ name: l.tx.material.name, unit: l.tx.unit?.symbol ?? '', qty: n(l.tx.entered_quantity), price: n(l.unit_price), amount: n(l.line_amount) })) })),
    batches: (ba.data || []).filter(b => (b.outputs || []).some(o => o.is_primary)),
    sales: (sa.data || []).map(x => ({ id: x.id, no: x.sale_no, branch_id: x.branch_id, day: x.sale_date, total: n(x.total),
      paid: sum(x.payments || [], p => p.amount), payments: (x.payments || []).map(p => ({ id: p.id, paid_on: p.paid_on, amount: n(p.amount) })), accounts: [...new Set((x.payments || []).map(p => p.account_id).filter(Boolean))],
      lines: (x.lines || []).sort((a, b) => a.line_no - b.line_no).map(l => ({ product_id: l.product_id, item_name: l.item_name, color_id: l.color_id, quantity: n(l.quantity), total: n(l.total) })) })),
    accountName: Object.fromEntries((ac.data || []).map(a => [a.id, a.name])),
    weeklySpent: [
      ...(wx.data || []).map(e => ({ branch_id: e.branch_id, day: e.paid_on, amount: n(e.amount_paid) })),
      ...(wp.data || []).map(p => ({ branch_id: p.purchase.branch_id, day: p.paid_on, amount: n(p.amount) })),
    ].filter(x => x.day),
    confirmedPayments: new Set((sp.data || []).map(x => x.payment_id)),
    // what left the directors, each with its group (weekly cash sent comes from moves: kind topup)
    directOut: [
      ...(dpp.data || []).map(p => ({ branch_id: p.purchase.branch_id, day: p.paid_on, amount: n(p.amount), group: 'purchases' })),
      ...(dx.data || []).map(e => ({ branch_id: e.branch_id, day: e.paid_on, amount: n(e.amount_paid), group: /^electricity/i.test(e.category?.name ?? '') ? 'bills' : 'purchases' })),
      // Pay window entries that are not a recorded purchase / expense / pay sheet of their own
      ...(dp.data || []).filter(x => x.kind === 'other' || (x.kind === 'expense' && !x.ref_id)).map(x => ({ branch_id: x.branch_id, day: x.paid_on, amount: n(x.amount), group: x.kind === 'other' ? 'bills' : 'purchases' })),
      ...(dp.data || []).filter(x => x.kind === 'salaries').map(x => ({ branch_id: x.branch_id, day: x.paid_on, amount: n(x.amount), group: 'salaries' })),
    ].filter(x => x.day),
  };
}

const SPENT = new Set(['purchase', 'expense', 'wages', 'statutory']);

/** Sales received, weekly cash and purchases for one period */
export function cardsFor(data, { from, to, compare }, inBranch) {
  const made = (a, b) => sum(data.sales.filter(x => inBranch(x.branch_id) && inRange(x.day, a, b)), x => x.total);
  const moves = data.moves.filter(x => inBranch(x.branch_id));
  const sentIn = (a, b) => sum(moves.filter(x => x.kind === 'topup' && inRange(x.day, a, b)), x => x.amount);
  const spentIn = (a, b) => sum((data.weeklySpent || []).filter(x => inBranch(x.branch_id) && inRange(x.day, a, b)), x => x.amount);
  const bought = data.purchases.filter(x => inBranch(x.branch_id) && inRange(x.day, from, to));
  return {
    sales: made(from, to),
    // payments a director confirmed (slip checked), on the period's sales; the rest of the total is not yet
    confirmed: sum(data.sales.filter(x => inBranch(x.branch_id) && inRange(x.day, from, to)), x => Math.min(x.total, sum(x.payments.filter(p => data.confirmedPayments?.has(p.id)), p => p.amount))),
    out: (() => { const o = { purchases: 0, cash: sentIn(from, to), bills: 0, salaries: 0 };
      for (const x of (data.directOut || []).filter(y => inBranch(y.branch_id) && inRange(y.day, from, to))) o[x.group] += x.amount;
      return { ...o, total: o.purchases + o.cash + o.bills + o.salaries }; })(),
    salesCount: data.sales.filter(x => inBranch(x.branch_id) && inRange(x.day, from, to)).length,
    salesBefore: compare ? made(compare.from, compare.to) : null,
    sent: sentIn(from, to),
    spent: spentIn(from, to),
    left: weeklyCashLeft(data, to, inBranch),
    hasRequests: data.requests.some(r => inBranch(r.branch_id)),
    bought: sum(bought, x => x.total),
    // money actually paid to suppliers in the period, whenever the goods were bought
    paid: sum(moves.filter(x => x.kind === 'purchase' && inRange(x.day, from, to)), x => x.amount),
    // what's owed doesn't belong to one period: everything bought up to its end and still unpaid
    toPay: sum(data.purchases.filter(x => inBranch(x.branch_id) && !!x.day && x.day <= to), x => x.toPay),
  };
}

/** What's left with the branches at the end of a day, as on Weekly cash: brought forward + sent − spent, from the first request */
function weeklyCashLeft(data, upTo, inBranch) {
  const byBranch = {};
  for (const r of data.requests) if (inBranch(r.branch_id)) (byBranch[r.branch_id] ||= []).push(r);
  let left = 0;
  for (const [branch, rows] of Object.entries(byBranch)) {
    const sorted = rows.slice().sort((a, b) => (a.week_ending < b.week_ending ? -1 : 1));
    const started = sorted.filter(r => dayShift(r.week_ending, -6) <= upTo);
    if (!started.length) continue;
    const base = [...started].reverse().find(r => r.opening_balance != null) ?? started[0];
    // the first report's balance is what was left on its date; then cash sent in, weekly-cash spending out
    const start = base.week_ending;
    const sent = sum(data.moves.filter(x => x.branch_id === branch && x.kind === 'topup' && inRange(x.day, start, upTo)), x => x.amount);
    const out = sum((data.weeklySpent || []).filter(x => x.branch_id === branch && inRange(x.day, start, upTo)), x => x.amount);
    left += n(base.opening_balance) + sent - out;
  }
  return left;
}

export function productionFor(data, { from, to }, inBranch, today) {
  const batches = data.batches.filter(b => inBranch(b.branch_id));
  const inPeriod = batches.filter(b => inRange(b.batch_date, from, to));
  return {
    bagsToday: sum(batches.filter(b => b.batch_date === today), b => b.cement_bags),
    bags: sum(inPeriod, b => b.cement_bags),
    rejected: sum(inPeriod.filter(b => b.status === 'released'), b => sum(b.rejects || [], r => r.pieces)),
  };
}

// "2026-10-31", "31 Oct 2026" or "Sat, 31 Oct 2026" → "2026-10-31"
const parseDay = t => {
  const v = String(t ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v ? new Date(`${v.replace(/^[A-Za-z]{3},\s*/, '')} UTC`) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
};
// the Saturday a weekly cash week starts on (weeks run Saturday to Saturday, as on the branch's sheet)
export const satOf = d => dayShift(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 1) % 7));
/** Weekly cash's own "This week" / "Last week": Saturday to Saturday (2026-11-16, the user) */
export function cashWeekPeriod(p, today) {
  const dm = d => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;   // date/month/year (2026-12-17)
  if (!p) return p;
  // its bar shows the exact dates (a month from the 1st; weeks Saturday to Saturday)
  if (!['week', 'lastweek'].includes(p.key)) return { ...p, cashNote: p.from && p.to ? `${dm(p.from)} – ${dm(p.to)}` : null };
  const sat = satOf(today);
  const from = p.key === 'week' ? sat : dayShift(sat, -7);
  const to = p.key === 'week' ? today : dayShift(sat, -1);
  return { ...p, from, to, cashNote: `Sat ${dm(from)} – Sat ${dm(dayShift(from, 7))}`,
    compare: { from: dayShift(from, -7), to: dayShift(to, -7), label: p.key === 'week' ? 'last week' : 'the week before' } };
}
/** Rows for a card's detail page within a period, newest first. by: day | week | month */
export function historyFor(data, card, by, inBranch, today, { from, to }) {
  // weekly cash runs Saturday to Saturday, as on the branch's sheet (2026-11-16, the user): the week of
  // "Sat, 31 Oct – Sat, 7 Nov" holds what was spent from 31 Oct; cash sent on Sat 7 Nov is the next week's
  if (card === 'cash') {
    // every view counts only the weekly cash: what was sent, and what was paid out of it (2026-11-16, the user)
    const keyC = d => (by === 'day' ? d : by === 'week' ? satOf(d) : by === 'month' ? d.slice(0, 7)
      : by === 'quarter' ? `${d.slice(0, 4)}-Q${Math.ceil(Number(d.slice(5, 7)) / 3)}` : d.slice(0, 4));
    const labelC = k => (by === 'day' ? tableDate(k) : by === 'week' ? `${tableDate(k)} – ${tableDate(dayShift(k, 7))}` : by === 'month' ? monthLong(k) : k.replace('-Q', ' Q'));
    const rows = {};
    // a week shows whole when it touches the period (weeks don't end with months); what is dated outside the
    // period is shown faint beside the figure (…Out before, …After after), not counted in the totals
    const add = (d, col, amt) => {
      if (!d || d > today) return; const k = keyC(d);
      if (by === 'week' ? (dayShift(k, 7) <= from || k > to) : (d < from || d > to)) return;
      const r = rows[k] ||= { key: k, label: labelC(k), a: 0, b: 0, c: 0, aOut: 0, bOut: 0, aAfter: 0, bAfter: 0 };
      r[d < from ? `${col}Out` : d > to ? `${col}After` : col] += n(amt);
    };
    for (const x of data.moves) if (inBranch(x.branch_id) && x.kind === 'topup') add(x.day, 'a', x.amount);
    for (const x of data.weeklySpent || []) if (inBranch(x.branch_id)) add(x.day, 'b', x.amount);
    // a week whose summary came from the branch's sheet (cash sent before MOIS): its CASH SENT, on its BALANCE date
    for (const q of data.requests) {
      const rs = q.last_week?.rows;
      if (!rs?.length || !inBranch(q.branch_id)) continue;
      const wStart = dayShift(q.week_ending, -7);
      if (data.moves.some(x => x.kind === 'topup' && x.branch_id === q.branch_id && x.day >= wStart && x.day < q.week_ending)) continue;   // MOIS has it
      const sent = n(rs.find(x => /cash\s*sent/i.test(x.description || ''))?.cash_in);
      if (!(sent > 0)) continue;
      const bd = parseDay(rs.find(x => /^\s*balance\s*$/i.test(x.description || ''))?.date);
      add(bd && bd >= wStart && bd < q.week_ending ? bd : wStart, 'a', sent);
    }
    return Object.values(rows).sort((p, q) => (p.key < q.key ? 1 : -1));
  }
  const keyOf = d => (by === 'day' ? d : by === 'week' ? weekStartOf(d) : by === 'month' ? d.slice(0, 7)
    : by === 'quarter' ? `${d.slice(0, 4)}-Q${Math.ceil(Number(d.slice(5, 7)) / 3)}` : d.slice(0, 4));
  const label = k => (by === 'day' ? tableDate(k) : by === 'week' ? `${tableDate(k < from ? from : k)} – ${tableDate(dayShift(k, 5) > to ? to : dayShift(k, 6))}` : by === 'month' ? monthLong(k) : k.replace('-Q', ' Q'));
  const rows = {};
  const add = (d, f) => { if (!d || d > today || d < from || d > to) return; const k = keyOf(d); f(rows[k] ||= { key: k, label: label(k), a: 0, b: 0, c: 0 }); };
  if (card === 'sales') for (const x of data.received) { if (inBranch(x.branch_id)) add(x.day, r => { r.a += x.amount; }); }
  if (card === 'cash') for (const x of data.moves) {
    if (!inBranch(x.branch_id)) continue;
    if (x.kind === 'topup') add(x.day, r => { r.a += n(x.amount); });
    if (SPENT.has(x.kind)) add(x.day, r => { r.b += n(x.amount); });
  }
  if (card === 'purchases') for (const x of data.purchases) { if (inBranch(x.branch_id)) add(x.day, r => { r.a += x.total; r.b += x.paid; r.c += x.toPay; r.items ||= {}; for (const i of x.items) { const it = r.items[`${i.name}|${i.unit}`] ||= { name: i.name, unit: i.unit, qty: 0, amount: 0 }; it.qty += i.qty; it.amount += i.amount; } }); }
  return Object.values(rows).sort((p, q) => (p.key < q.key ? 1 : -1));
}

async function loadCuringNow({ inBranch, today, refs }) {
  const [curing, flags] = await Promise.all([
    loadCuring({ inBranch, today, refs }),
    supabase.from('review_flags').select('id', { count: 'exact', head: true }).eq('status', 'open').eq('reason_code', 'yield_out_of_band'),
  ]);
  return { curing: curing.pieces, ready: curing.ready.length, flags: flags.error ? 0 : flags.count ?? 0 };
}

/** Stock at cost today, and what's at risk: materials running out, products below reorder */
export async function loadStockBlock({ inBranch, branchId, branches, today, refs }) {
  const ids = branchId ? [branchId] : branches.map(b => b.id);
  const [low, used, bal, value] = await Promise.all([
    Promise.all(ids.map(id => loadLowStock({ branchId: id, refs }))),
    loadMaterialUse({ from: dayShift(today, -USE_DAYS + 1), to: today, inBranch, refs }),
    supabase.from('stock_balances').select('branch_id, material_id, quantity').not('material_id', 'is', null),
    stockAtCost(ids),
  ]);
  const onHand = {};
  for (const b of (bal.data || []).filter(x => inBranch(x.branch_id))) onHand[b.material_id] = (onHand[b.material_id] || 0) + n(b.quantity);
  const materials = used.filter(m => m.actual > 0).map(m => ({ id: m.id, name: m.name, days: Math.floor(Math.max(onHand[m.id] || 0, 0) / (m.actual / USE_DAYS)) }))
    .filter(m => m.days < LOW_DAYS).sort((a, b) => a.days - b.days);
  const products = low.flatMap((l, i) => l.rows.map(r => ({ ...r, key: `${ids[i]}|${r.id}` })));
  return { ...value, materials, products };
}

/** Six months of money in (sale payments) against money out (everything paid) */
export function trendFrom(data, inBranch, today) {
  const month = today.slice(0, 7);
  const moves = data.moves.filter(x => inBranch(x.branch_id));
  return Array.from({ length: 6 }, (_, i) => {
    const m = monthsBack(month, 5 - i);
    return { month: m, in: sum(data.received.filter(x => inBranch(x.branch_id) && x.day?.startsWith(m)), x => x.amount),
      out: sum(moves.filter(x => SPENT.has(x.kind) && x.day?.startsWith(m)), x => x.amount) };
  });
}

export async function loadDirectorBoard({ inBranch, today, refs }) {
  const [needs, money, curing] = await Promise.all([
    safe(loadNeeds({ inBranch, today })),
    safe(loadMoneyData()),
    safe(loadCuringNow({ inBranch, today, refs })),
  ]);
  return { needs, money, curing };
}
