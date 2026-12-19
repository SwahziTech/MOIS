import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FileText, ChevronDown } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../hooks/useAuth';
import { useBranch } from '../../hooks/useBranch';
import { formatMoney, formatAmount, dateText } from '../../lib/format';
import { WaitingSlips } from '../sales/PaymentProofs';
import { PayModal } from './DirectorPayments';
import WeeklyCash from '../../pages/WeeklyCash';
import { loadOrdersToPay } from '../../lib/directorBoard';
import OrderDetail from '../purchases/OrderDetail';

/*
 * "Needs you now" for the directors (2026-11-16; one line of counts again 2026-12-01, the user): one count
 * a kind. Payment slips: the count opens them all under the line. Weekly cash: opens each request; its document icon opens the report full screen as the PDF page, where the
 * director comments changes or approves it for payment. Other kinds go to their page.
 */
const LABEL = { daily: 'Daily report updated', proofs: 'Payment slips to confirm', cash: 'Weekly cash requests', orders: 'Orders to pay' };

export default function NeedsNow({ needs, canConfirm, inBranch, onChanged }) {
  const { organization } = useAuth();
  const money = v => formatMoney(v, organization?.currency_code);
  const { branches } = useBranch();
  const branchNameOf = id => branches.find(b => b.id === id)?.name ?? 'Branch';
  // when the last entry was made, in the company's time: 14:20 (with the day when it isn't the report's day)
  const timeOf = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: organization?.timezone || undefined });
  // the card the director opened stays open after a slip is confirmed and the board reloads, and after a
  // page refresh (2026-11-16, the user) — kept for this browser session
  const [openKey, setOpenKeyRaw] = useState(() => { try { return sessionStorage.getItem('mois:needs-open') || null; } catch { return null; } });
  const setOpenKey = k => { setOpenKeyRaw(k); try { if (k) sessionStorage.setItem('mois:needs-open', k); else sessionStorage.removeItem('mois:needs-open'); } catch { /* a convenience only */ } };
  const [cash, setCash] = useState(null);   // weekly cash requests with the directors, or approved and still to pay
  const [reloadKey, setReloadKey] = useState(0);
  const hasCash = needs.some(x => x.key === 'cash');
  useEffect(() => {
    if (!hasCash) { setCash([]); return; }
    supabase.from('cash_requests').select('id, branch_id, week_ending, source, status, lines:cash_request_lines(description, amount, approved_amount)').in('status', ['with_directors', 'approved'])
      .order('week_ending', { ascending: false })
      .then(({ data }) => setCash((data || []).filter(r => inBranch(r.branch_id))));
  }, [hasCash, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const asked = r => (r.lines || []).reduce((t, l) => t + Number(l.amount || 0), 0);
  // pay first (129): approved orders, paid before the goods come
  const [orders, setOrders] = useState(null);
  const hasOrders = needs.some(x => x.key === 'orders');
  useEffect(() => {
    if (!hasOrders) { setOrders([]); return; }
    loadOrdersToPay().then(rows => setOrders(rows.filter(r => inBranch(r.branch_id))));
  }, [hasOrders, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = needs.reduce((t, x) => t + x.count, 0);

  // back to the one line of counts (2026-12-01, the user: the old look, opened in place) — a count opens its
  // list under the line (slips, weekly cash, orders to pay); the rest go to their page
  // every count opens its list here (2026-12-02, the user), except slips for someone who can't confirm them
  const isOpenable = x => (x.key === 'proofs' ? canConfirm : ['daily', 'cash', 'orders', 'requests', 'approvals', 'pay-pay'].includes(x.key));
  const shownKey = needs.some(x => x.key === openKey && isOpenable(x)) ? openKey : null;
  // each row's figure in small text (2026-12-02, the user: "to the right of each, the amount / summary")
  const [sums, setSums] = useState({});
  useEffect(() => {
    const keys = needs.map(x => x.key);
    Promise.all([
      keys.includes('requests') ? supabase.from('purchase_requests').select('branch_id, requested_on, lines:purchase_request_lines(line_no, kind, quantity, unit_price, amount, description, material:materials(name))').eq('status', 'waiting').order('requested_on', { ascending: false }) : { data: [] },
      keys.includes('proofs') ? supabase.from('sale_payment_proofs').select('branch_id, payment:sale_payments(amount)').eq('status', 'waiting') : { data: [] },
      keys.includes('pay-pay') ? supabase.from('pay_sheets').select('branch_id, total').eq('status', 'approved').neq('cycle', 'weekly') : { data: [] },
      keys.includes('approvals') ? supabase.from('pending_changes').select('branch_id, summary').eq('status', 'pending').order('requested_at', { ascending: false }) : { data: [] },
    ]).then(([rq, pf, ps, ap]) => {
      const mine = rows => (rows.data || []).filter(x => !x.branch_id || inBranch(x.branch_id));
      const lineAmt = l => (l.kind === 'expense' ? Number(l.amount || 0) : Number(l.quantity || 0) * Number(l.unit_price || 0));
      setSums({
        requests: mine(rq).reduce((t, r) => t + (r.lines || []).reduce((u, l) => u + lineAmt(l), 0), 0),
        // what is asked, by name (2026-12-02, the user): the newest request's first item, '+ n more' for the rest
        requestNames: (() => { const names = mine(rq).flatMap(r => [...(r.lines || [])].sort((a, b) => a.line_no - b.line_no).map(l => (l.kind === 'expense' ? l.description : l.material?.name)).filter(Boolean));
          return names.length ? names[0] + (names.length > 1 ? ` + ${names.length - 1} more` : '') : ''; })(),
        proofs: mine(pf).reduce((t, x) => t + Number(x.payment?.amount || 0), 0),
        'pay-pay': mine(ps).reduce((t, x) => t + Number(x.total || 0), 0),
        approvals: mine(ap)[0]?.summary ?? '',
      });
    });
  }, [needs.map(x => `${x.key}${x.count}`).join(), reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const summaryOf = x => {
    // the amount only; to approve / to pay shows when the row opens
    if (x.key === 'cash') return cash?.length ? money(cash.reduce((t, r) => t + asked(r), 0)) : '';
    if (x.key === 'orders') return orders?.length ? money(orders.reduce((t, r) => t + r.toPay, 0)) : '';
    if (x.key === 'daily') return x.rows?.[0] ? timeOf(x.rows[0].at) : '';
    if (x.key === 'approvals') return sums.approvals ?? '';
    return sums[x.key] != null ? money(Math.round(sums[x.key])) : '';
  };
  const reloadAll = () => { setReloadKey(k => k + 1); onChanged?.(); };

  // one row a kind (2026-12-02, the user): count · what · its figure in small text · ▾ at the far end; the row opens
  // its list right under it
  return (
    <section className="dd-block dd-needs">
      <div className="dd-head"><span>Needs you now</span><span className="pl-help">{total} item{total === 1 ? '' : 's'}</span></div>
      <div className="nn-rows">
        {needs.map(x => {
          const label = (LABEL[x.key] ?? x.label).toLowerCase();
          const on = shownKey === x.key;
          const body = <>
            <strong className="nn-count">{x.count}</strong>
            <span className="nn-label">{label}{x.key === 'cash' && <span className="badge badge-error nn-urgent">Urgent</span>}{x.key === 'requests' && sums.requestNames && <small className="nn-what">{sums.requestNames}</small>}{x.key === 'daily' && x.rows?.[0] && <small className="nn-what">{branchNameOf(x.rows[0].branch_id)} · {dateText(x.rows[0].day)}{x.rows.length > 1 ? ` + ${x.rows.length - 1} more` : ''}</small>}</span>
            <span className="nn-sum">{summaryOf(x)}</span>
            <ChevronDown size={18} className="nn-chev" />
          </>;
          return (
            <div key={x.key} className={`nn-row${on ? ' is-open' : ''}${x.key === 'cash' ? ' is-urgent' : ''}`}>
              {isOpenable(x)
                ? <button type="button" className="nn-row-head" aria-expanded={on} onClick={() => setOpenKey(on ? null : x.key)}>{body}</button>
                : <Link to={x.to} className="nn-row-head">{body}</Link>}
              {on && <div className="nn-open">
                {x.key === 'daily' && <DailyList rows={x.rows} timeOf={timeOf} />}
                {x.key === 'proofs' && <WaitingSlips inBranch={inBranch} onChanged={onChanged} />}
                {x.key === 'orders' && <OrderList rows={orders} money={money} onPaid={reloadAll} />}
                {x.key === 'cash' && <CashList rows={cash} asked={asked} money={money} onPaid={reloadAll} />}
                {x.key === 'requests' && <RequestList inBranch={inBranch} money={money} />}
                {x.key === 'approvals' && <ApprovalList inBranch={inBranch} />}
                {x.key === 'pay-pay' && <PaySheetList inBranch={inBranch} money={money} onPaid={reloadAll} />}
              </div>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function OrderList({ rows, money, onPaid }) {
  const { branches } = useBranch();
  const { canAt } = useAuth();
  const [paying, setPaying] = useState(null);
  const [viewing, setViewing] = useState(null);   // the order's details, in a popup (2026-11-16)
  if (!rows) return <span className="skeleton" />;
  const branchName = id => branches.find(b => b.id === id)?.name ?? 'Branch';
  return (
    <div className="nn-list">
      {rows.map(r => (
        <div key={r.id} className="nn-item">
          <button type="button" className="nn-item-main" onClick={() => setViewing(r)} title="Open the order — each material, its price and what is in stock">
            <strong>{[...(r.lines || [])].sort((a, b) => a.line_no - b.line_no).map(l => l.material?.name ?? 'Material').join(', ')} · {money(r.amount)}</strong>
            <span className="nn-lines">{[...(r.lines || [])].sort((a, b) => a.line_no - b.line_no).map((l, k) => <span key={k}>{l.material?.name} · {formatAmount(Number(l.quantity))} {l.unit?.symbol ?? ''} × {l.unit_price != null ? formatAmount(Number(l.unit_price)) : '—'} = {l.unit_price != null ? formatAmount(Math.round(Number(l.quantity) * Number(l.unit_price) * 100) / 100) : '—'}</span>)}</span>
            <span className="pl-help">{r.paid > 0 && <span className="badge badge-warning">Part paid · {money(r.toPay)} to pay</span>} {r.supplier?.name ?? 'Supplier'} · order #{r.po_no} · {branchName(r.branch_id)} · {dateText(r.order_date)}{r.priced ? '' : ' · a price is missing'}</span>
          </button>
          {canAt('finance.pay', r.branch_id, null) && r.priced && (
            <button type="button" className="btn btn-primary btn-sm nn-pdf" onClick={() => setPaying(r)} title="Pay it now — the purchase is recorded as coming later, deliveries as they arrive">Pay</button>
          )}
        </div>
      ))}
      {viewing && <OrderDetail order={viewing} branchName={branchName(viewing.branch_id)} money={money} canPay={canAt('finance.pay', viewing.branch_id, null)}
        onPay={() => { setPaying(viewing); setViewing(null); }} onClose={() => setViewing(null)} />}
      {paying && <PayModal preset={{ kind: 'supplier', branch: paying.branch_id, ref: 'po:' + paying.id }} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); onPaid?.(); }} />}
    </div>
  );
}

function CashList({ rows, asked, money, onPaid }) {
  const { branches } = useBranch();
  const { canAt } = useAuth();
  const [paying, setPaying] = useState(null);   // an approved request being paid
  const [viewing, setViewing] = useState(null);   // the report open full screen, here (2026-11-16)
  if (!rows) return <span className="skeleton" />;
  const go = r => setViewing(r);   // the document opens here, over this page
  return (
    <div className="nn-list">
      {rows.map(r => {
        const ls = [...(r.lines || [])].sort((a, b) => Number(b.amount) - Number(a.amount));
        return (
          <div key={r.id} className="nn-item">
            <button type="button" className="nn-item-main" onClick={() => go(r, false)} title="Open the report">
              <strong>{branches.find(b => b.id === r.branch_id)?.name ?? 'Branch'} · {dateText(r.week_ending)}</strong>
              <span className="pl-help"><span className={`badge ${r.status === 'approved' ? 'badge-info' : 'badge-warning'}`}>{r.status === 'approved' ? 'Approved · to pay' : 'To approve'}</span> {money(asked(r))} · {ls.length} line{ls.length === 1 ? '' : 's'}{r.source === 'excel' ? ' · from Excel' : ''}</span>
              <span className="nn-lines">{ls.slice(0, 3).map((l, k) => <span key={k}>{l.description} · {formatAmount(Number(l.amount))}</span>)}{ls.length > 3 && <span className="pl-help">+{ls.length - 3} more</span>}</span>
            </button>
            {r.status === 'approved' && canAt('finance.pay', r.branch_id, null) && (
              <button type="button" className="btn btn-primary btn-sm nn-pdf" onClick={() => setPaying(r)} title="Pay it now — the Pay window opens filled in">Pay</button>
            )}
            <button type="button" className={`btn ${r.status === 'approved' ? 'btn-outline' : 'btn-primary'} btn-sm nn-pdf`} onClick={() => go(r, true)} title="Open the report full screen (PDF page) — then comment or approve" aria-label="Open the report full screen">
              <FileText size={16} /> View
            </button>
          </div>
        );
      })}
      {viewing && <WeeklyCash embed={{ id: viewing.id, branch: viewing.branch_id }} onEmbedClose={() => setViewing(null)} onEmbedSaved={() => { setViewing(null); onPaid?.(); }} />}
      {paying && <PayModal preset={{ kind: 'weekly_cash', branch: paying.branch_id, ref: paying.id }} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); onPaid?.(); }} />}
    </div>
  );
}

/* Purchase requests waiting (2026-12-02, the user: every count opens its list, like weekly cash and slips) —
 * what is asked, by which branch; Open goes to the request on Orders, where it is decided */
function RequestList({ inBranch, money }) {
  const { branches } = useBranch();
  const [rows, setRows] = useState(null);
  useEffect(() => {
    supabase.from('purchase_requests').select('id, request_no, branch_id, requested_on, needed_by, lines:purchase_request_lines(line_no, kind, quantity, unit_price, unit_text, description, amount, material:materials(name), unit:units(symbol))')
      .eq('status', 'waiting').order('requested_on', { ascending: false })
      .then(({ data }) => setRows((data || []).filter(r => inBranch(r.branch_id))));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows) return <span className="skeleton" />;
  const amountOf = l => (l.kind === 'expense' ? (l.amount != null ? Number(l.amount) : null)
    : l.unit_price != null ? Math.round(Number(l.quantity) * Number(l.unit_price)) : null);
  return (
    <div className="nn-list">
      {rows.length === 0 && <p className="pl-help">Nothing waiting.</p>}
      {rows.map(r => {
        const ls = [...(r.lines || [])].sort((a, b) => a.line_no - b.line_no);
        const total = ls.reduce((t, l) => t + (amountOf(l) ?? 0), 0);
        return (
          <div key={r.id} className="nn-item">
            <Link to={`/orders?request=${r.id}`} className="nn-item-main" title="Open the request">
              <strong>{branches.find(b => b.id === r.branch_id)?.name ?? 'Branch'} · request #{r.request_no}{total ? ` · ${money(total)}` : ''}</strong>
              <span className="pl-help">Asked {dateText(r.requested_on)}{r.needed_by ? ` · needed by ${dateText(r.needed_by)}` : ''}</span>
              <span className="nn-lines">{ls.slice(0, 3).map((l, k) => <span key={k}>{l.kind === 'expense'
                ? `${l.description}${amountOf(l) != null ? ` · ${formatAmount(amountOf(l))}` : ''}`
                : `${l.material?.name ?? 'Material'} · ${formatAmount(Number(l.quantity))} ${l.unit?.symbol ?? ''}${amountOf(l) != null ? ` · ${formatAmount(amountOf(l))}` : ''}`}</span>)}
                {ls.length > 3 && <span className="pl-help">+{ls.length - 3} more</span>}</span>
            </Link>
            <Link to={`/orders?request=${r.id}`} className="btn btn-primary btn-sm nn-pdf">Open</Link>
          </div>
        );
      })}
    </div>
  );
}

/* Changes waiting in Approvals: what each asks */
function ApprovalList({ inBranch }) {
  const { branches } = useBranch();
  const [rows, setRows] = useState(null);
  useEffect(() => {
    supabase.from('pending_changes').select('id, branch_id, kind, summary, requested_at').eq('status', 'pending').order('requested_at', { ascending: false })
      .then(({ data }) => setRows((data || []).filter(x => !x.branch_id || inBranch(x.branch_id))));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows) return <span className="skeleton" />;
  return (
    <div className="nn-list">
      {rows.slice(0, 6).map(r => (
        <div key={r.id} className="nn-item">
          <Link to="/approvals" className="nn-item-main">
            <strong>{r.summary || r.kind}</strong>
            <span className="pl-help">{branches.find(b => b.id === r.branch_id)?.name ?? 'All branches'} · {dateText(String(r.requested_at).slice(0, 10))}</span>
          </Link>
        </div>
      ))}
      <Link to="/approvals" className="btn btn-primary btn-sm nn-all">Open Approvals{rows.length > 6 ? ` (${rows.length})` : ''}</Link>
    </div>
  );
}

/* Approved pay sheets still to pay: Pay opens the Pay window filled in */
function PaySheetList({ inBranch, money, onPaid }) {
  const { branches } = useBranch();
  const { canAt } = useAuth();
  const [rows, setRows] = useState(null);
  const [paying, setPaying] = useState(null);
  useEffect(() => {
    supabase.from('pay_sheets').select('id, branch_id, cycle, period_start, period_end, total').eq('status', 'approved').neq('cycle', 'weekly').order('period_end', { ascending: false })
      .then(({ data }) => setRows((data || []).filter(x => inBranch(x.branch_id))));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows) return <span className="skeleton" />;
  return (
    <div className="nn-list">
      {rows.map(r => (
        <div key={r.id} className="nn-item">
          <Link to="/staff?tab=pay" className="nn-item-main">
            <strong>{branches.find(b => b.id === r.branch_id)?.name ?? 'Branch'} · pay sheet · {money(Number(r.total))}</strong>
            <span className="pl-help">{dateText(r.period_start)} – {dateText(r.period_end)}</span>
          </Link>
          {canAt('finance.pay', r.branch_id, null) && <button type="button" className="btn btn-primary btn-sm nn-pdf" onClick={() => setPaying(r)}>Pay</button>}
        </div>
      ))}
      {paying && <PayModal preset={{ kind: 'salaries', branch: paying.branch_id, ref: paying.id }} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); onPaid?.(); }} />}
    </div>
  );
}

/* Daily reports with new entries the director hasn't opened (151): Open shows that branch's report for the day,
 * and opening it marks it read for this director only */
function DailyList({ rows, timeOf }) {
  const { branches, setBranchId } = useBranch();
  const navigate = useNavigate();
  return (
    <div className="nn-list">
      {rows.map(r => {
        const go = () => { setBranchId(r.branch_id); navigate(`/daily-report?date=${r.day}`); };
        return (
          <div key={`${r.branch_id}${r.day}`} className="nn-item">
            <button type="button" className="nn-item-main" onClick={go} title="Open the daily report">
              <strong>{branches.find(b => b.id === r.branch_id)?.name ?? 'Branch'} · {dateText(r.day)}</strong>
              <span className="pl-help">Last entry at {timeOf(r.at)}</span>
            </button>
            <button type="button" className="btn btn-primary btn-sm nn-pdf" onClick={go}>Open</button>
          </div>
        );
      })}
    </div>
  );
}
