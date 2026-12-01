import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText } from 'lucide-react';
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
const LABEL = { proofs: 'Payment slips to confirm', cash: 'Weekly cash requests', orders: 'Orders to pay' };

export default function NeedsNow({ needs, canConfirm, inBranch, onChanged }) {
  const { organization } = useAuth();
  const money = v => formatMoney(v, organization?.currency_code);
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
  const isOpenable = x => (x.key === 'proofs' && canConfirm) || x.key === 'cash' || x.key === 'orders';
  const shownKey = needs.some(x => x.key === openKey && isOpenable(x)) ? openKey : null;
  const toApprove = (cash || []).filter(r => r.status === 'with_directors'), toPay = (cash || []).filter(r => r.status === 'approved');
  const summaryOf = x => x.key === 'orders' && orders?.length
    // what is asked, each item: Dust · 20 Trip/Truck · Tsh 3,040,000 (2026-11-16, the user)
    ? orders.flatMap(r => (r.lines || []).map(l => [l.material?.name ?? 'Material', `${formatAmount(Number(l.quantity))} ${l.unit?.symbol ?? ''}`.trim(),
        l.unit_price != null ? money(Math.round(Number(l.quantity) * Number(l.unit_price) * 100) / 100) : 'no price'].join(' · ')).concat(r.paid > 0 ? [`paid ${money(r.paid)}, ${money(r.toPay)} to pay`] : [])).join('  ·  ')
    : x.key === 'cash' && cash?.length
    ? [toApprove.length ? `${toApprove.length} to approve · ${money(toApprove.reduce((t, r) => t + asked(r), 0))}` : null,
       toPay.length ? `${toPay.length} to pay · ${money(toPay.reduce((t, r) => t + asked(r), 0))}` : null].filter(Boolean).join(' · ') : undefined;
  const reloadAll = () => { setReloadKey(k => k + 1); onChanged?.(); };

  return (
    <section className="dd-block dd-needs">
      <div className="dd-head"><span>Needs you now</span><span className="pl-help">{total} item{total === 1 ? '' : 's'}</span></div>
      <div className="dd-needs-row">
        {needs.map(x => {
          const label = (LABEL[x.key] ?? x.label).toLowerCase();
          const body = <><strong>{x.count}</strong><span>{label}</span></>;
          return isOpenable(x)
            ? <button key={x.key} type="button" className={`dd-need${shownKey === x.key ? ' is-open' : ''}`} aria-expanded={shownKey === x.key}
                title={summaryOf(x)} onClick={() => setOpenKey(shownKey === x.key ? null : x.key)}>{body}</button>
            : <Link key={x.key} to={x.to} className="dd-need" title={summaryOf(x)}>{body}</Link>;
        })}
      </div>
      {shownKey && <div className="nn-open">
        {shownKey === 'proofs' && <WaitingSlips inBranch={inBranch} onChanged={onChanged} />}
        {shownKey === 'orders' && <OrderList rows={orders} money={money} onPaid={reloadAll} />}
        {shownKey === 'cash' && <CashList rows={cash} asked={asked} money={money} onPaid={reloadAll} />}
      </div>}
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
