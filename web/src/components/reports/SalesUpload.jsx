import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../hooks/useAuth';
import { dbErrorMessage } from '../../lib/masterData';
import { formatAmount, tableDate } from '../../lib/format';
import NumberInput from '../NumberInput';
import { findColumns, cellDate, cellNumber } from '../../lib/fileRead';
import { bestMatch, words } from '../../lib/dailyReport';
import DateInput from '../DateInput';

const num = v => (String(v ?? '').trim() === '' ? null : Number(String(v).replace(/,/g, '')));
const r2 = n => Math.round(n * 100) / 100;
// whole amounts (2026-12-17, the user): price to 3 decimals, a line's total in whole shillings — 1,641 × 1,450.335 = 2,380,000
const r3 = n => Math.round(n * 1000) / 1000;
const lineTotal = (q, p) => Math.round(q * r3(p));
// the paid figure is the true total when it is within 1% of qty × price (a sheet's rounded amount): price = paid ÷ qty.
// A bigger gap is a part payment — the price stays
// An empty price (= price list) is checked against the list price and stays empty unless the paid figure differs.
function fitPrice(qty, price, paid, list) {
  const q = Number(qty); const pd = Number(paid); const typed = !(price === '' || price == null);
  const p = typed ? Number(price) : list;
  if (!(q > 0) || !(pd > 0) || p == null || !Number.isFinite(Number(p))) return price ?? '';
  const t = lineTotal(q, Number(p));
  if (t === pd || Math.abs(t - pd) > pd * 0.01) return price ?? '';
  // the 3-decimal price nearest paid ÷ qty whose total is not below the paid figure (some quantities can't land exactly:
  // 1,590 × 0.001 = 1.59 a step) — a gap of a shilling or so is settled as paid in full in Record sale
  let c = r3(pd / q); while (lineTotal(q, c) < pd) c = r3(c + 0.001);
  while (c > 0.001 && lineTotal(q, r3(c - 0.001)) >= pd) c = r3(c - 0.001);
  return String(c);
}
let seq = 0;
const blank = date => ({ key: `r${++seq}`, date, receipt: '', buyer: '', phone: '', productId: '', colorId: '', qty: '', price: '', paid: '', accountId: '', efd: '' });

/*
 * Sales sheet and past sales (2026-11-03, the user): the pages of the sales
 * book are kept with the day, and their rows typed into a grid beside them —
 * one row a product; rows with the same date and receipt number are one sale.
 * The price is the book's (what was charged); below the price list it is a
 * discount, as in Record sale. Nothing is saved as a sale here: each sale
 * opens in Sales › Record sale, filled in, and is saved the normal way.
 * Reading the pages by AI comes later and fills the same grid.
 */
export default function SalesUpload({ refs, branchId, today, day, past, keep, onStats, loaded }) {
  const { organization } = useAuth();
  const navigate = useNavigate();
  const [rows, setRows] = useState(() => Array.from({ length: 5 }, () => blank(past ? '' : day)));
  const [customers, setCustomers] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [listPrice, setListPrice] = useState({});   // product id → lowest price as paid (per m² or piece)
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      supabase.from('customers').select('id, name, phone, status').order('name'),
      supabase.from('payment_accounts').select('id, name, status, branch_id').eq('branch_id', branchId).order('display_order').order('name'),
      supabase.from('product_branch_pricing').select('product_id, price_per_sqm_inclusive, price_per_unit_inclusive, is_available').eq('branch_id', branchId),
    ]).then(([c, a, p]) => {
      setCustomers((c.data || []).filter(x => x.status === 'active'));
      setAccounts((a.data || []).filter(x => x.status === 'active'));
      const m = {};
      for (const x of p.data || []) {
        if (!x.is_available) continue;
        const sqm = (refs.unitById[refs.items[`p:${x.product_id}`]?.stockUnitId]?.symbol ?? '').toUpperCase() === 'SQM';
        const v = Number(sqm ? x.price_per_sqm_inclusive : x.price_per_unit_inclusive);
        if (v > 0) m[x.product_id] = Math.min(m[x.product_id] ?? v, v);
      }
      setListPrice(m);
    });
  }, [branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  // the daily sheet is one day: its rows follow the day chosen above
  useEffect(() => { if (!past) setRows(rs => rs.map(r => ({ ...r, date: day }))); }, [day, past]);

  const carried = useMemo(() => Object.values(refs.items)
    .filter(i => i.kind === 'product' && i.status === 'active' && refs.carriedByBranch?.[branchId]?.has(i.id))
    .sort((a, b) => a.name.localeCompare(b.name)), [refs, branchId]);
  const productOf = id => refs.items[`p:${id}`];
  const used = r => !!(r.productId || num(r.qty) || r.buyer.trim() || num(r.paid) || r.receipt.trim());
  // the Customer box takes a name, a phone, or both ("Juma 0712 345 678")
  const phoneIn = t => (String(t).match(/(\+?\d[\d\s-]{8,}\d)/)?.[1] ?? '').replace(/[\s-]/g, '');
  const buyerName = t => String(t).replace(/(\+?\d[\d\s-]{8,}\d)/, '').replace(/\s+/g, ' ').trim();
  const customerOf = name => { const n = buyerName(name).toLowerCase(); const p = phoneIn(name);
    return customers.find(c => (n && c.name.trim().toLowerCase() === n) || (!n && p && String(c.phone ?? '').replace(/[\s-]/g, '') === p)); };
  const set = (key, patch) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));

  // a file read on the page (Excel, Word, typed PDF — 2026-12-17): its table fills the grid, headings matched
  const [fileNote, setFileNote] = useState('');
  useEffect(() => {
    if (!loaded?.rows?.length) return;
    const head = findColumns(loaded.rows, {
      date: ['date', 'tarehe', 'day'], receipt: ['receipt', 'risiti', 'rec', 'invoice', 'ankara'], efd: ['efd'],
      buyer: ['customer', 'mteja', 'client', 'name', 'jina', 'buyer'], phone: ['phone', 'simu', 'tel', 'mobile'],
      product: ['item', 'product', 'bidhaa', 'description', 'aina', 'particulars'], colour: ['colour', 'color', 'rangi'],
      qty: ['qty', 'quantity', 'idadi', 'pcs', 'sqm', 'pieces'], price: ['price', 'bei', 'rate', 'unit price'],
      paid: ['paid', 'malipo', 'amount paid', 'kiasi'], amount: ['amount', 'total', 'jumla', 'value'], account: ['account', 'akaunti', 'bank', 'paid to', 'njia'],
    });
    if (!head) { setFileNote(`Couldn't find the table's headings in ${loaded.name} (Date, Customer, Item, Qty, Price…). Type the rows.`); return; }
    const c = head.col; const cell = (r, k) => (c[k] != null ? String(r[c[k]] ?? '').trim() : '');
    // the account sharing the most words ("CRDB Derick" → Derick CRDB, not Stuma CRDB); "M-Pesa" = "Mpesa"
    const squash = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '');
    const acctOf = t => { if (!t) return null; const tw = words(t); let best = null; let sc = 0;
      for (const x of accounts) { const n = squash(x.name) === squash(t) ? 99 : words(x.name).filter(w => tw.includes(w)).length + (squash(t).includes(squash(x.name)) || squash(x.name).includes(squash(t)) ? 1 : 0); if (n > sc) { sc = n; best = x; } }
      return best; };
    // a column per account ("CRDB DERICK", "M-PESA" holding the amount paid there): the row's first such column
    // with a figure is its payment and account
    const mapped = new Set(Object.values(c));
    const acctCols = (loaded.rows[head.at] || []).map((h, i) => {
      if (mapped.has(i) || !String(h ?? '').trim()) return null;
      const hw = words(h); const sq = squash(h);
      const x = accounts.find(a => squash(a.name) === sq || (words(a.name).length > 0 && words(a.name).every(w => hw.includes(w))) || (sq.length > 3 && squash(a.name) === sq.replace(/^(acc|account)/, '')));
      return x ? { i, a: x } : null;
    }).filter(Boolean);
    let lastDate = past ? '' : day;
    const out = []; let unknown = 0;
    for (const r of loaded.rows.slice(head.at + 1)) {
      const name = cell(r, 'product'); const qty = cellNumber(cell(r, 'qty'));
      if (/^(total|jumla|grand total|sub ?total)\b/i.test(name || cell(r, 'buyer') || String(r[0] ?? ''))) continue;
      if (!name && !qty) continue;
      const d = cellDate(cell(r, 'date')); if (d) lastDate = d;   // a date written once covers the rows below it
      const p = name ? bestMatch(name, carried) : null; if (name && !p) unknown++;
      const colourWord = words(`${cell(r, 'colour')} ${name}`);
      const colorId = (p?.colorIds || []).find(id => colourWord.includes(String(refs.colorById[id]?.name || '').toLowerCase())) ?? '';
      const inCol = acctCols.find(k => cellNumber(String(r[k.i] ?? '')));
      const acct = cell(r, 'account'); const a = acctOf(acct) ?? inCol?.a;
      out.push({ ...blank(past ? lastDate : day), receipt: cell(r, 'receipt'), buyer: cell(r, 'buyer'), phone: cell(r, 'phone'),
        productId: p?.id ?? '', colorId, qty, ...(pd => ({ paid: pd, price: fitPrice(qty, cellNumber(cell(r, 'price')), pd, p ? listPrice[p.id] : null) }))(cellNumber(cell(r, 'paid') || cell(r, 'amount') || (inCol ? String(r[inCol.i]) : ''))),
        accountId: a?.id ?? '', efd: cell(r, 'efd') });
    }
    if (!out.length) { setFileNote(`No sales rows found under the headings in ${loaded.name}.`); return; }
    // added after rows already in the grid — picking another file never wipes what is there (2026-12-17)
    setRows(rs => [...rs.filter(used), ...out, ...Array.from({ length: 2 }, () => blank(past ? lastDate : day))]);
    setFileNote(`${out.length} row${out.length === 1 ? '' : 's'} filled from ${loaded.name}${unknown ? ` — ${unknown} item${unknown === 1 ? '' : 's'} not matched, choose them in the red boxes` : ''}. Check every row before saving.`);
  }, [loaded?.seq, accounts.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // rows → sales (2026-12-17, the user: no receipt or phone columns): same date + same named customer = one sale
  // (a receipt read from a file still groups); a walk-in row is a sale of its own. The first row carries the account and EFD
  const sales = useMemo(() => {
    const out = []; const byKey = {};
    for (const r of rows.filter(used)) {
      const who = buyerName(r.buyer).toLowerCase();
      const k = r.receipt.trim() ? `${r.date}|r|${r.receipt.trim().toLowerCase()}` : who && who !== 'walk-in' && who !== 'walk in' ? `${r.date}|c|${who}` : r.key;
      if (!byKey[k]) { byKey[k] = { key: k, first: r, rows: [] }; out.push(byKey[k]); }
      byKey[k].rows.push(r);
    }
    return out.map(s => {
      const value = s.rows.reduce((t, r) => t + lineTotal(num(r.qty) || 0, num(r.price) ?? listPrice[r.productId] ?? 0), 0);
      const paid = r2(s.rows.reduce((t, r) => t + (num(r.paid) || 0), 0));
      return { ...s, value, paid };
    });
  }, [rows, listPrice]); // eslint-disable-line react-hooks/exhaustive-deps
  const firstOf = r => sales.find(s => s.rows.includes(r))?.first;

  const missingOf = r => {
    if (!used(r)) return {};
    const first = firstOf(r) === r;
    const s = sales.find(x => x.rows.includes(r));
    return {
      date: !r.date || r.date > today,
      product: !r.productId,
      colour: !!r.productId && (productOf(r.productId)?.colorIds?.length ?? 0) > 0 && !r.colorId,
      qty: !(num(r.qty) > 0),
      account: first && s.paid > 0 && !r.accountId,
      over: first && s.paid > s.value + 0.01,
    };
  };
  const toType = rows.reduce((t, r) => t + Object.values(missingOf(r)).filter(Boolean).length, 0);
  const bad = on => (tried && on ? ' error' : '');
  const dates = sales.map(s => s.first.date).filter(Boolean).sort();
  // the summary cards above (sent up only when it changes)
  const stats = JSON.stringify({ sales: sales.length, rows: rows.filter(used).length, value: r2(sales.reduce((t, s) => t + s.value, 0)), paid: r2(sales.reduce((t, s) => t + s.paid, 0)), toType,
    span: dates.length ? (dates[0] === dates.at(-1) ? tableDate(dates[0]) : `${tableDate(dates[0])} – ${tableDate(dates.at(-1))}`) : '' });
  useEffect(() => { onStats?.(JSON.parse(stats)); }, [stats]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    setTried(true); setError('');
    if (!sales.length) { setError('Type at least one row.'); return; }
    if (toType) { setError(`Fill the ${toType} red box${toType === 1 ? '' : 'es'} first.`); return; }
    setBusy(true);
    try {
      // the grid as text, kept with the pages
      const nameOf = id => productOf(id)?.name ?? '';
      const text = ['Date\tReceipt\tCustomer\tPhone\tProduct\tColour\tQty\tPrice\tPaid\tAccount\tEFD',
        ...rows.filter(used).map(r => [r.date, r.receipt, r.buyer, r.phone, nameOf(r.productId), r.colorId ? refs.colorById[r.colorId]?.name : '', r.qty, r.price, r.paid,
          accounts.find(a => a.id === r.accountId)?.name ?? '', r.efd].join('\t'))].join('\n');
      await keep(past ? 'past_sales' : 'sales', text);
      const queue = sales.map((s, i) => {
        const f = s.first; const c = customerOf(f.buyer);
        return {
          sale_date: f.date,
          ...(c ? { customer_id: c.id } : { walk_in_name: buyerName(f.buyer), walk_in_phone: phoneIn(f.buyer) || f.phone.trim() }),
          lines: s.rows.map(r => ({ productId: r.productId, colorId: r.colorId, quantity: String(num(r.qty)), price: num(r.price) != null ? String(num(r.price)) : '' })),
          payments: s.paid > 0 ? [{ accountId: f.accountId, amount: String(s.paid), receiptNo: f.receipt.trim() }] : [],
          efd_receipt_no: f.efd.trim(),
          banner: `From the uploaded sales book: sale ${i + 1} of ${sales.length}${f.receipt.trim() ? `, receipt ${f.receipt.trim()}` : ''}.`,
        };
      });
      try { sessionStorage.setItem(`mois.upload.sales.${organization.id}.${branchId}`, JSON.stringify({ at: 0, sales: queue })); } catch { /* ignore */ }
      navigate('/sales');
    } catch (e) {
      setError(dbErrorMessage(e, "We couldn't keep the pages. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {fileNote && <div className={`alert ${/^Couldn|^No sales/.test(fileNote) ? 'alert-warning' : 'alert-info'}`} role="note">{fileNote}</div>}
      <div className="card"><div className="table-container">
        <table className="ru-grid">
          <thead><tr>
            {past && <th>Date</th>}<th>Customer</th><th>Product</th>
            <th className="num">Qty</th><th className="num">Price (TZS)</th><th className="num">Paid (TZS)</th><th>Account</th><th>EFD no</th><th />
          </tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const miss = missingOf(r);
              const first = firstOf(r);
              const same = first && first !== r;   // a later row of the same sale
              const main = productOf(r.productId);
              const lp = listPrice[r.productId];
              const below = lp != null && num(r.price) != null && num(r.price) < lp;
              return (
                <tr key={r.key}>
                  {past && <td><DateInput className={`form-input${bad(miss.date)}`} max={today} aria-label="Date" value={r.date} onChange={e => set(r.key, { date: e.target.value })} /></td>}
                  <td><input className="form-input" list="ru-customers" aria-label="Customer" placeholder="Walk-in, name or phone" value={r.buyer} onChange={e => set(r.key, { buyer: e.target.value })} />
                    {same ? <span className="pl-help">same sale ↑</span> : r.buyer.trim() && <span className="pl-help">{customerOf(r.buyer) ? 'customer' : 'walk-in'}</span>}</td>
                  {/* product and colour in one list (2026-12-17): "Slab White"; a product without colours is just its name */}
                  <td><select className={`form-input${bad(miss.product || miss.colour)}`} aria-label="Product" value={main?.colorIds?.length && !r.colorId ? '' : `${r.productId}|${r.colorId}`}
                    title={main?.colorIds?.length && !r.colorId ? `${main.name}: choose its colour` : undefined}
                    onChange={e => { const [productId = '', colorId = ''] = e.target.value.split('|'); set(r.key, { productId, colorId }); }}>
                    <option value="">{main?.colorIds?.length && !r.colorId ? `${main.name} — colour?` : 'Choose…'}</option>
                    {carried.flatMap(p => (p.colorIds?.length
                      ? p.colorIds.map(id => <option key={`${p.id}|${id}`} value={`${p.id}|${id}`}>{p.name} {refs.colorById[id]?.name}</option>)
                      : [<option key={p.id} value={`${p.id}|`}>{p.name}</option>]))}
                  </select></td>
                  <td><NumberInput className={`form-input num${bad(miss.qty)}`} min="0" aria-label="Quantity" value={r.qty} onChange={e => set(r.key, { qty: e.target.value })} /></td>
                  <td><NumberInput className="form-input num" min="0" aria-label="Price" placeholder={lp != null ? formatAmount(lp) : ''} value={r.price} onChange={e => set(r.key, { price: e.target.value })} />
                    {below && <span className="pl-help text-warning" title="Below the price list: Record sale asks for the reason">discount</span>}</td>
                  <td><NumberInput className={`form-input num${bad(miss.over)}`} min="0" aria-label="Paid" value={r.paid} onChange={e => set(r.key, { paid: e.target.value })}
                    onBlur={() => { const p = fitPrice(num(r.qty), r.price, num(r.paid), listPrice[r.productId]); if (p !== r.price) set(r.key, { price: p }); }} /></td>
                  {same ? <td colSpan={2} className="ru-same">same sale ↑</td> : <>
                    <td><select className={`form-input${bad(miss.account)}`} aria-label="Account" value={r.accountId} onChange={e => set(r.key, { accountId: e.target.value })}>
                      <option value="">{accounts.length ? 'Choose…' : 'No accounts'}</option>
                      {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select></td>
                    <td><input className="form-input" style={{ minWidth: 70 }} aria-label="EFD no" value={r.efd} onChange={e => set(r.key, { efd: e.target.value })} /></td>
                  </>}
                  <td><button type="button" className="icon-btn" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rs => (rs.length > 1 ? rs.filter(x => x.key !== r.key) : [blank(past ? '' : day)]))}><Trash2 size={14} /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <datalist id="ru-customers">{customers.map(c => <option key={c.id} value={c.name}>{c.phone ?? ''}</option>)}</datalist>
      </div>
        <div className="card-body ru-grid-foot">
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setRows(rs => [...rs, ...Array.from({ length: 5 }, () => blank(past ? rs.filter(used).at(-1)?.date ?? '' : day))])}><Plus size={14} /> Add 5 rows</button>
          <span className="pl-help">Same {past ? 'date and ' : ''}customer = one sale; each walk-in row is a sale. Empty price = price list.</span>
        </div>
      </div>

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div className="ru-actions">
        <span className="pl-help">Opens in Record sale, one at a time.</span>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={save}>
          {sales.length ? `Save and open ${sales.length} sale${sales.length === 1 ? '' : 's'} in Sales` : 'Save'}</button>
      </div>
    </>
  );
}
