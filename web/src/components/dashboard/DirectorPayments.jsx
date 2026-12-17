import PayTo from './PayTo';
import { useEffect, useMemo, useState } from 'react';
import { Upload, FileImage, Banknote, Eye } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { files } from '../../lib/files';
import ShareButton from '../ShareButton';
import { useAuth } from '../../hooks/useAuth';
import { useBranch } from '../../hooks/useBranch';
import { dbErrorMessage } from '../../lib/masterData';
import { orgToday, qtyText } from '../../lib/inventory';
import { formatMoney, formatAmount, dateText, tableDate } from '../../lib/format';
import NumberInput from '../NumberInput';
import Modal from '../Modal';
import ProofBox from '../ProofBox';
import { proofName, extOf } from '../../lib/proofName';
import { loadOrdersToPay } from '../../lib/directorBoard';
import AddProofModal from '../purchases/AddProofModal';
import DateInput from '../DateInput';

/*
 * What directors pay (106, 2026-11-04, the user): one Pay window — choose what
 * is paid (supplier, expense or bill, weekly cash, salaries) or type it, the
 * amount, the account and the proof (photo/PDF or the SMS), required with the
 * payment. Supplier, weekly cash and salaries go through MOIS's own payment
 * step first (record_purchase_payment, cash_request_step 'pay', pay_pay_sheet);
 * then the proof is kept. The branch manager, the secretary and the other
 * directors could mark it Seen; 2026-11-06 the user: no reminder notes — the paid
 * transaction shows its own status and slip where it lives (e.g. the purchase).
 */
// Other = bills: rent, internet, phone credit, licences… (2026-12-02: they count as Bills on the Director view)
const KINDS = [['supplier', 'Supplier'], ['expense', 'Expense'], ['weekly_cash', 'Weekly cash'], ['salaries', 'Salaries'], ['other', 'Bill / other']];
const KIND_LABEL = Object.fromEntries(KINDS);
const num = v => (String(v ?? '').trim() === '' ? null : Number(String(v).replace(/,/g, '')));
const r2 = n => Math.round(n * 100) / 100;

// preset (2026-11-16): opened straight after approving — { kind, branch, ref } filled in, ready to pay
export function PayModal({ onClose, onSaved, preset = null }) {
  const { organization } = useAuth();
  const { branchId, branches } = useBranch();
  const today = orgToday(organization?.timezone);
  const money = v => formatMoney(v, organization?.currency_code);
  const [br, setBr] = useState(preset?.branch || branchId || '');
  const [kind, setKind] = useState(preset?.kind || 'supplier');
  const [options, setOptions] = useState(null);   // what can be paid, for the kind and branch
  const [ref, setRef] = useState('');
  const [desc, setDesc] = useState('');
  const [amount, setAmount] = useState('');
  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState('');
  const [sms, setSms] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!br) return;
    supabase.from('payment_accounts').select('id, name, status').eq('branch_id', br).order('display_order').order('name')
      .then(({ data }) => setAccounts((data || []).filter(a => a.status === 'active')));
  }, [br]);
  // the things of this kind still to pay at the branch, each with what it owes
  useEffect(() => {
    setOptions(null); setRef(''); setAmount('');
    if (!br) return;
    (async () => {
      if (kind === 'supplier') {
        const [p, t, s, po] = await Promise.all([
          supabase.from('purchases').select('id, purchase_date, invoice_reference, supplier_id, status').eq('branch_id', br).order('purchase_date', { ascending: false }).limit(200),
          supabase.from('purchase_totals').select('purchase_id, total, balance'),
          supabase.from('suppliers').select('id, name, phone, pay_bank, pay_account_no, pay_account_name'),
          loadOrdersToPay(),
        ]);
        const bal = Object.fromEntries((t.data || []).map(x => [x.purchase_id, x]));
        const sup = Object.fromEntries((s.data || []).map(x => [x.id, x.name]));
        // where a supplier is paid (130): its saved details, else its phone and name
        const supRow = Object.fromEntries((s.data || []).map(x => [x.id, x]));
        const payToOf = x => (x ? { bank: x.pay_bank ?? '', no: x.pay_account_no ?? x.phone ?? '', name: x.pay_account_name ?? x.name ?? '' } : null);
        const up = t => t.toUpperCase().replace(/\s+/g, ' ').trim();
        // pay first (129): an approved order, paid before the goods come — its purchase is made on paying
        const orders = po.filter(x => x.branch_id === br && x.priced)
          .map(x => ({ id: 'po:' + x.id, who: x.supplier?.name, owes: x.toPay, supplierId: x.supplier?.id, saved: x.supplier, payTo: payToOf(x.supplier),
            reference: up(`ORDER ${x.po_no} ${(x.lines || []).map(l => `${l.material?.name ?? ''} ${Number(l.quantity)} ${l.unit?.symbol ?? ''}`).join(' ')}`),
            label: `Order #${x.po_no} · ${x.supplier?.name ?? 'Supplier'} · to pay ${money(x.toPay)}${x.paid > 0 ? ` (paid ${money(x.paid)})` : ''}` }));
        setOptions([...orders, ...(p.data || []).filter(x => x.status !== 'void' && Number(bal[x.id]?.balance) > 0.004)
          .map(x => ({ id: x.id, who: sup[x.supplier_id], owes: Number(bal[x.id].balance), supplierId: x.supplier_id, saved: supRow[x.supplier_id], payTo: payToOf(supRow[x.supplier_id]),
            reference: up(`PURCHASE ${tableDate(x.purchase_date)}${x.invoice_reference ? ' ' + x.invoice_reference : ''}`),
            label: `${tableDate(x.purchase_date)} · ${sup[x.supplier_id] ?? 'Supplier'}${x.invoice_reference ? ` · ${x.invoice_reference}` : ''} · owes ${money(Number(bal[x.id].balance))}` }))]);
      } else if (kind === 'expense') {
        const { data } = await supabase.from('expenses').select('id, expense_date, description, amount, amount_paid, status').eq('branch_id', br).neq('status', 'void').order('expense_date', { ascending: false }).limit(100);
        setOptions((data || []).map(x => ({ id: x.id, who: x.description, owes: Math.max(Number(x.amount) - Number(x.amount_paid || 0), 0) || Number(x.amount),
          label: `${tableDate(x.expense_date)} · ${x.description ?? 'Expense'} · ${money(Number(x.amount))}` })));
      } else if (kind === 'weekly_cash') {
        const { data } = await supabase.from('cash_requests').select('id, week_ending, status, pay_bank, pay_account_no, pay_account_name, lines:cash_request_lines(amount, approved_amount)').eq('branch_id', br).eq('status', 'approved').order('week_ending', { ascending: false });
        const bname = (branches || []).find(b => b.id === br)?.name ?? '';
        setOptions((data || []).map(x => { const a = (x.lines || []).reduce((t, l) => t + Number(l.approved_amount ?? l.amount), 0);
          // where the money goes, and a reference the branch will recognise on its statement
          const payTo = x.pay_bank || x.pay_account_no || x.pay_account_name ? { bank: x.pay_bank, no: x.pay_account_no, name: x.pay_account_name } : null;
          const reference = `WEEKLY CASH ${bname} ${tableDate(x.week_ending)}`.toUpperCase().replace(/\s+/g, ' ').trim();
          return { id: x.id, owes: a, payTo, reference, label: `Week ending ${tableDate(x.week_ending)} · approved ${money(a)}` }; }));
      } else if (kind === 'salaries') {
        const { data } = await supabase.from('pay_sheets').select('id, cycle, period_start, period_end, total, status').eq('branch_id', br).eq('status', 'approved').order('period_end', { ascending: false });
        setOptions((data || []).map(x => ({ id: x.id, owes: Number(x.total), label: `${tableDate(x.period_start)} – ${tableDate(x.period_end)} · ${money(Number(x.total))}` })));
      } else setOptions([]);
    })();
  }, [kind, br]); // eslint-disable-line react-hooks/exhaustive-deps
  // opened with a preset: pick it as soon as the list is in
  useEffect(() => {
    if (preset?.ref && !ref && (options || []).some(o => o.id === preset.ref)) pickRef(preset.ref);
  }, [options]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = (options || []).find(o => o.id === ref);
  const [payRef, setPayRef] = useState(null);   // the reference as the director edited it (2026-11-16)
  const [payDetails, setPayDetails] = useState(null);   // where the money went, as paid (130)
  useEffect(() => { setPayRef(null); }, [ref]);
  function pickRef(id) {
    setRef(id);
    const o = (options || []).find(x => x.id === id);
    if (o) setAmount(String(r2(o.owes)));
  }
  function pick(e) {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) { setFile(null); return; }   // removed in the proof box
    if (f.size > 10 * 1024 * 1024) { setError('That file is over 10 MB.'); return; }
    setError(''); setFile(f); setPreview(f.type.startsWith('image/') ? URL.createObjectURL(f) : '');
  }
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const needsRef = ['supplier', 'weekly_cash', 'salaries'].includes(kind);
  async function save() {
    setError('');
    if (!br) { setError('Choose the branch.'); return; }
    if (needsRef && !ref) { setError('Choose what is paid.'); return; }
    if ((kind === 'other' || (kind === 'expense' && !ref)) && !desc.trim()) { setError('Write what was paid.'); return; }
    if (!(num(amount) > 0)) { setError('Enter the amount.'); return; }
    if (!file && !sms.trim()) { setError('Add the proof: a photo or the SMS.'); return; }
    setBusy(true);
    try {
      // 1. the payment, through MOIS's own step
      let r = { error: null };
      // an order paid first (131): the payment is kept on the order, which stays on Orders as Paid until the
      // branch records the purchase — the proof then moves onto the purchase
      let target = ref;
      const isOrder = kind === 'supplier' && ref.startsWith('po:');
      if (isOrder) {
        target = ref.slice(3);
        r = await supabase.rpc('pay_purchase_order', { p_order: target, p: { amount: num(amount), paid_on: paidOn, account_id: accountId || null } });
      } else if (kind === 'supplier') r = await supabase.rpc('record_purchase_payment', { p_purchase: target, p: { amount: num(amount), paid_on: paidOn, account_id: accountId || null, method: accountId ? null : 'bank', reference: null } });
      if (kind === 'weekly_cash') r = await supabase.rpc('cash_request_step', { p_id: ref, p_step: 'pay', p: { amount: num(amount), paid_on: paidOn, reference: (payRef ?? chosen?.reference ?? '').trim() || null } });
      if (kind === 'salaries') r = await supabase.rpc('pay_pay_sheet', { p_sheet: ref, p: { paid_on: paidOn, account_id: accountId || null } });
      if (r.error) throw r.error;
      // the supplier keeps the details paid to, for next time (130)
      if (kind === 'supplier' && chosen?.supplierId && payDetails) {
        const s0 = chosen.saved || {};
        if ((payDetails.bank || '') !== (s0.pay_bank || '') || (payDetails.no || '') !== (s0.pay_account_no || '') || (payDetails.name || '') !== (s0.pay_account_name || '')) {
          await supabase.rpc('set_supplier_pay_to', { p_id: chosen.supplierId, p_bank: payDetails.bank || null, p_no: payDetails.no || null, p_name: payDetails.name || null });
        }
      }
      // 2. the proof, kept with it
      let path = null;
      try {
        if (file) {
          const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
          path = `${organization.id}/${br}/dp/${Date.now()}.${ext}`;
          const up = await files('director-proofs').upload(path, file, { contentType: file.type || undefined, upsert: false });
          if (up.error) throw up.error;
        }
        const { error: err } = await supabase.rpc('post_director_payment', { p: { branch_id: br, kind, ref_id: target || null, description: desc.trim() || null,
          amount: num(amount), account_id: accountId || null, paid_on: paidOn, file_path: path, file_name: file ? proofName({ kind: `Paid-${{ supplier: 'Supplier', expense: 'Expense', weekly_cash: 'WeeklyCash', salaries: 'Salaries', other: 'Other' }[kind]}`,
          who: (options || []).find(o => o.id === ref)?.who || desc.trim() || (branches || []).find(b => b.id === br)?.name, amount: num(amount), date: paidOn }, extOf(file)) : null, sms_text: sms.trim() || null } });
        if (err) throw err;
      } catch (e) {
        throw new Error(`${needsRef ? 'Paid, but the proof was not kept: ' : ''}${dbErrorMessage(e)}`);
      }
      onSaved();
    } catch (e) {
      setError(e.message || dbErrorMessage(e));
    } finally { setBusy(false); }
  }

  return (
    <Modal title="Pay" onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={save}>Pay and post proof</button></>}>
      <div className="modal-form">
        {!branchId && (
          <label className="pe-field"><span>Branch</span>
            <select className="form-input" value={br} onChange={e => setBr(e.target.value)}>
              <option value="">Choose…</option>
              {(branches || []).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></label>
        )}
        <div className="filter-chips" role="group" aria-label="What is paid">
          {KINDS.map(([k, l]) => <button key={k} type="button" className={`filter-chip${kind === k ? ' is-on' : ''}`} onClick={() => setKind(k)}>{l}</button>)}
        </div>
        {kind !== 'other' && (
          <label className="pe-field"><span>{kind === 'expense' ? 'Which expense (or type it below)' : 'Which one'}</span>
            <select className="form-input" value={ref} onChange={e => pickRef(e.target.value)}>
              <option value="">{options === null ? 'Loading…' : options.length ? 'Choose…' : 'Nothing to pay'}</option>
              {(options || []).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select></label>
        )}
        {(kind === 'other' || (kind === 'expense' && !ref)) && (
          <label className="pe-field"><span>What was paid</span><input className="form-input" value={desc} onChange={e => setDesc(e.target.value)} placeholder="Water bill, October" /></label>
        )}
        <div className="form-row">
          <label className="pe-field"><span>Amount</span><NumberInput className="form-input" min="0" value={amount} disabled={kind === 'salaries'} onChange={e => setAmount(e.target.value)} /></label>
          {kind !== 'weekly_cash' && (
            <label className="pe-field"><span>From account</span>
              <select className="form-input" value={accountId} onChange={e => setAccountId(e.target.value)}>
                <option value="">{accounts.length ? 'Choose…' : 'No accounts'}</option>
                {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></label>
          )}
          <label className="pe-field"><span>Date</span><DateInput className="form-input" max={today} value={paidOn} onChange={e => setPaidOn(e.target.value)} /></label>
        </div>
        {chosen?.payTo && <PayTo key={chosen.id} payTo={chosen.payTo} amount={num(amount)} reference={chosen.reference} money={money} onReference={setPayRef} onDetails={setPayDetails} />}
        <ProofBox file={file} onFile={f => pick({ target: { files: f ? [f] : [], value: '' } })} text={sms} onText={setSms} />
      </div>
    </Modal>
  );
}

/* Paid by directors: each payment and its proof, newest first */
export function PaidList({ days = 60 }) {
  const { organization, session, canAt } = useAuth();
  const { inBranch } = useBranch();
  const today = orgToday(organization?.timezone);
  const me = session?.user?.id;
  const [rows, setRows] = useState(null);
  const [adding, setAdding] = useState(null);   // a payment with no proof yet, getting one (134)
  const [seen, setSeen] = useState([]);
  const [people, setPeople] = useState({});
  const [viewing, setViewing] = useState(null);
  const [error, setError] = useState('');
  async function load() {
    const since = new Date(new Date(`${today}T00:00:00Z`).getTime() - days * 864e5).toISOString().slice(0, 10);
    const [d, s, pp, ex, pf] = await Promise.all([
      supabase.from('director_payments').select('*').gte('paid_on', since).order('paid_on', { ascending: false }).order('created_at', { ascending: false }),
      supabase.from('director_payment_seen').select('payment_id, user_id, seen_at'),
      // paid from the directors / bank, not the weekly cash (2026-11-16, the user: "even the 11th cement is paid by a
      // director, just didn't post the proof") — shown here too, with Add proof
      supabase.from('purchase_payments').select('purchase_id, paid_on, amount, from_weekly_cash, purchase:purchases(id, branch_id, status, purchase_date, supplier:suppliers(name))').gte('paid_on', since).eq('from_weekly_cash', false),
      supabase.from('expenses').select('id, branch_id, description, amount_paid, paid_on, expense_date, from_weekly_cash, status').eq('from_weekly_cash', false).gt('amount_paid', 0).gte('expense_date', since),
      supabase.from('procurement_proofs').select('*'),
    ]);
    if (d.error) { setRows([]); return; }
    const dps = d.data || [];
    const proofs = pf.data || [];
    const covered = id => dps.filter(x => x.ref_id === id).reduce((t, x) => t + Number(x.amount || 0), 0)
      + proofs.filter(x => x.ref_id === id).reduce((t, x) => t + Number(x.amount || 0), 0);
    const extra = [];
    // the branch's own proofs on what the directors paid
    const dirPaid = new Set();
    const byPurchase = {};
    for (const x of pp.data || []) {
      if (!x.purchase || x.purchase.status === 'void') continue;
      const b = byPurchase[x.purchase_id] ||= { p: x.purchase, total: 0, last: x.paid_on };
      b.total += Number(x.amount); if (x.paid_on > b.last) b.last = x.paid_on;
      dirPaid.add(x.purchase_id);
    }
    for (const e of ex.data || []) if (e.status !== 'void') dirPaid.add(e.id);
    for (const x of proofs) if (dirPaid.has(x.ref_id)) extra.push({ ...x, kind: x.kind === 'purchase' ? 'supplier' : 'expense', amount: x.amount ?? 0, bucket: 'payment-proofs',
      description: x.kind === 'purchase' ? byPurchase[x.ref_id]?.p?.supplier?.name : (ex.data || []).find(e => e.id === x.ref_id)?.description });
    for (const [pid, b] of Object.entries(byPurchase)) {
      const left = Math.round(b.total - covered(pid));
      if (left > 0) extra.push({ id: 'np:' + pid, missing: { kind: 'purchase', id: pid, branch: b.p.branch_id, amount: left, paidOn: b.last, who: b.p.supplier?.name },
        branch_id: b.p.branch_id, kind: 'supplier', description: b.p.supplier?.name, amount: left, paid_on: b.last });
    }
    for (const e of ex.data || []) {
      if (e.status === 'void') continue;
      const left = Math.round(Number(e.amount_paid) - covered(e.id));
      if (left > 0) extra.push({ id: 'ne:' + e.id, missing: { kind: 'expense', id: e.id, branch: e.branch_id, amount: left, paidOn: e.paid_on ?? e.expense_date, who: e.description },
        branch_id: e.branch_id, kind: 'expense', description: e.description, amount: left, paid_on: e.paid_on ?? e.expense_date });
    }
    const all = [...dps, ...extra];
    // each payment's items (2026-11-16, the user: Date · Item · Qty · Price · Amount · Source · Proof) —
    // from the purchase, the order or the expense it paid
    const refOf = r => r.missing?.id ?? r.ref_id;
    const refIds = [...new Set(all.map(refOf).filter(Boolean))];
    const [pu, po, xp, cr, mt, un] = refIds.length ? await Promise.all([
      supabase.from('purchases').select('id, supplier:suppliers(name), items:purchase_items(material_id, quantity, unit_id, unit_price), lines:purchase_lines(unit_price, item_id, tx:inventory_transactions(material_id, entered_quantity, entered_unit_id))').in('id', refIds),
      supabase.from('purchase_orders').select('id, supplier:suppliers(name), lines:purchase_order_lines(material_id, quantity, unit_id, unit_price, kind, description, amount)').in('id', refIds),
      supabase.from('expenses').select('id, description, quantity, unit_price, amount, supplier:suppliers(name), category:expense_categories(name)').in('id', refIds),
      supabase.from('cash_requests').select('id, week_ending, branch:branches(name)').in('id', refIds),
      supabase.from('materials').select('id, name'),
      supabase.from('units').select('id, symbol'),
    ]) : [{}, {}, {}, {}, {}, {}];
    const mat = Object.fromEntries((mt.data || []).map(x => [x.id, x.name]));
    const sym = Object.fromEntries((un.data || []).map(x => [x.id, x.symbol]));
    const detail = {};
    for (const p of pu.data || []) detail[p.id] = { source: p.supplier?.name, items: (p.items || []).length
      ? p.items.map(i => ({ name: mat[i.material_id], qty: Number(i.quantity), unit: sym[i.unit_id], price: i.unit_price }))
      : (p.lines || []).filter(l => !l.item_id && l.tx?.material_id).map(l => ({ name: mat[l.tx.material_id], qty: Number(l.tx.entered_quantity), unit: sym[l.tx.entered_unit_id], price: l.unit_price })) };
    for (const o of po.data || []) detail[o.id] = { source: o.supplier?.name, items: (o.lines || []).map(l => (l.kind === 'expense'
      ? { name: l.description, qty: l.quantity != null ? Number(l.quantity) : null, price: null }
      : { name: mat[l.material_id], qty: Number(l.quantity), unit: sym[l.unit_id], price: l.unit_price })) };
    for (const e of xp.data || []) detail[e.id] = { source: e.supplier?.name ?? e.category?.name, items: [{ name: e.description, qty: e.quantity != null ? Number(e.quantity) : null, price: e.unit_price }] };
    for (const c of cr.data || []) detail[c.id] = { source: c.branch?.name, items: [{ name: `Weekly cash · ${tableDate(c.week_ending)}`, qty: null, price: null }] };
    for (const r of all) {
      const dd = detail[refOf(r)];
      r.items = dd?.items?.length ? dd.items : [{ name: r.description || KIND_LABEL[r.kind], qty: null, price: null }];
      r.source = dd?.source ?? (r.kind === 'salaries' ? 'Staff' : r.kind === 'weekly_cash' ? 'Weekly cash' : '');
    }
    setRows(all.sort((a, b) => String(b.paid_on).localeCompare(String(a.paid_on)))); setSeen(s.data || []);
    const ids = [...new Set((s.data || []).map(x => x.user_id))];
    if (ids.length) {
      const { data } = await supabase.from('profiles').select('id, first_name, last_name, email').in('id', ids);
      setPeople(Object.fromEntries((data || []).map(p => [p.id, [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email])));
    }
  }
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (rows || []).filter(r => inBranch(r.branch_id)), [rows, inBranch]);
  const seenBy = id => seen.filter(s => s.payment_id === id);
  async function markSeen(id) {
    setError('');
    const { error: err } = await supabase.rpc('mark_director_payment_seen', { p_id: id });
    if (err) { setError(dbErrorMessage(err)); return; }
    load();
  }
  return (
    <>
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      <div className="card"><div className="table-container">
        <table>
          <thead><tr><th>Date</th><th>Item</th><th className="num">Qty</th><th className="num">Price (TZS)</th><th className="num">Amount (TZS)</th><th>Source</th><th>Proof</th></tr></thead>
          <tbody>
            {rows === null ? <tr><td colSpan={7}><span className="skeleton" /></td></tr>
            : shown.length === 0 ? <tr><td colSpan={7} className="text-muted">No payments yet.</td></tr>
            : shown.map(r => {
              return (
                <tr key={r.id}>
                  <td>{tableDate(r.paid_on)}</td>
                  <td>{r.items.map((x, i) => <div key={i} style={{ fontWeight: 500 }}>{x.name ?? '—'}</div>)}<div className="text-xs text-muted">{KIND_LABEL[r.kind]}</div></td>
                  <td className="num">{r.items.map((x, i) => <div key={i}>{x.qty != null ? <>{qtyText(x.qty)} <span className="text-xs text-muted">{x.unit ?? ''}</span></> : '—'}</div>)}</td>
                  <td className="num">{r.items.map((x, i) => <div key={i}>{x.price != null ? formatAmount(Number(x.price)) : '—'}</div>)}</td>
                  <td className="num">{formatAmount(Math.round(Number(r.amount)))}</td>
                  <td>{r.source || '—'}</td>
                  <td>{r.missing
                    ? <><span className="badge badge-warning">No proof</span>{' '}
                        {(canAt('finance.pay', r.branch_id, null) || canAt('procurement.receive', r.branch_id, null)) && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(r.missing)}>Add proof</button>}</>
                    : <button type="button" className="btn btn-ghost btn-sm" onClick={() => setViewing(r)}><Eye size={13} /> {r.file_path ? 'Slip' : 'SMS'}</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div></div>
      {viewing && <ProofView row={viewing} onClose={() => setViewing(null)} />}
      {adding && <AddProofModal x={adding} organization={organization} today={today} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); load(); }} />}
    </>
  );
}

export function ProofView({ row, onClose }) {
  const { organization } = useAuth();
  const [url, setUrl] = useState('');
  const [saveUrl, setSaveUrl] = useState('');
  useEffect(() => {
    if (!row.file_path) return;
    const store = row.bucket || 'director-proofs';   // a purchase / expense proof added by the branch is in payment-proofs (134)
    files(store).createSignedUrl(row.file_path, 600).then(({ data }) => setUrl(data?.signedUrl ?? ''));
    files(store).createSignedUrl(row.file_path, 600, { download: row.file_name || `Paid_${row.paid_on}.jpg` })
      .then(({ data }) => setSaveUrl(data?.signedUrl ?? ''));
  }, [row.file_path]); // eslint-disable-line react-hooks/exhaustive-deps
  const isPdf = /\.pdf$/i.test(row.file_path ?? '');
  return (
    <Modal title={`${KIND_LABEL[row.kind]} · ${formatMoney(Number(row.amount), organization?.currency_code)}`} onClose={onClose}
      footer={<>{(url || row.sms_text) && <ShareButton deps={[url]} name={row.file_name || `Paid_${row.paid_on}`}
          text={`${KIND_LABEL[row.kind]} · ${formatMoney(Number(row.amount), organization?.currency_code)} · paid ${dateText(row.paid_on)}${row.description ? ` · ${row.description}` : ''}${!row.file_path && row.sms_text ? `\n${row.sms_text}` : ''}`}
          getBlob={async () => (url ? (await fetch(url)).blob() : new Blob([row.sms_text], { type: 'text/plain' }))} />}
        {saveUrl && <a href={saveUrl} className="btn btn-ghost" download>Save to device</a>}<button type="button" className="btn btn-outline" onClick={onClose}>Close</button></>}>
      <div className="modal-form">
        <p className="pl-help">Paid {dateText(row.paid_on)}{row.description ? ` · ${row.description}` : ''}</p>
        {row.file_path && (isPdf ? <a href={url} target="_blank" rel="noopener noreferrer" className="btn btn-outline btn-sm">Open the PDF</a>
          : url ? <img src={url} alt="Proof of payment" className="pp-photo" /> : <span className="skeleton" />)}
        {row.sms_text && <pre className="pp-sms">{row.sms_text}</pre>}
      </div>
    </Modal>
  );
}

/* On Home for the branch manager and the secretary: director payments they haven't seen */
export function PaidReminder({ branchId, inBranch }) {
  const { session, canAt } = useAuth();
  const [n, setN] = useState(0);
  const [open, setOpen] = useState(false);
  const me = session?.user?.id;
  const can = !!branchId && !canAt('finance.pay', branchId, null);
  async function load() {
    if (!can) return;
    const [d, s] = await Promise.all([
      supabase.from('director_payments').select('id, branch_id').order('paid_on', { ascending: false }).limit(200),
      supabase.from('director_payment_seen').select('payment_id').eq('user_id', me),
    ]);
    if (d.error) return;
    const mine = new Set((s.data || []).map(x => x.payment_id));
    setN((d.data || []).filter(x => inBranch(x.branch_id) && !mine.has(x.id)).length);
  }
  useEffect(() => { load(); }, [branchId, can]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!can || (!n && !open)) return null;
  return (
    <>
      {n > 0 && <div className="alert alert-info pp-reminder" role="note">
        <Banknote size={16} aria-hidden="true" />
        <span><strong>{n} paid by directors</strong> · not seen yet</span>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(true)}>Open</button>
      </div>}
      {open && <Modal title="Paid by directors" size="xl" onClose={() => { setOpen(false); load(); }}><PaidList /></Modal>}
    </>
  );
}
