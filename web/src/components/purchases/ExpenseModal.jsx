import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { PaidFrom, saveWeeklyCash } from './PaidFrom';
import { useBranch } from '../../hooks/useBranch';
import { dbErrorMessage } from '../../lib/masterData';
import { formatMoney } from '../../lib/format';
import { orgToday } from '../../lib/inventory';
import { parseLukuReceipt } from '../../lib/lukuReceipt';
import Modal from '../Modal';
import NumberInput from '../NumberInput';
import DateInput from '../DateInput';

const num = v => (String(v ?? '').trim() === '' ? null : Number(v));
const round2 = n => Math.round(n * 100) / 100;
export const PAYMENT_METHODS = ['Cash', 'Mobile money', 'Bank transfer', 'Cheque'];   // as on purchases

/**
 * Record or change an expense (041): electricity, water, tools, equipment…
 * The category comes from the list; what was bought is typed each time —
 * on purpose never offered back as a list to pick from.
 */
export default function ExpenseModal({ expense, prefill, branchId, categories, suppliers, vatRateOf, organization, canRecordAt, onClose, onSaved }) {
  const { branches } = useBranch();
  const today = orgToday(organization?.timezone);
  const money = v => formatMoney(v, organization?.currency_code);
  const isNew = !expense;
  const myBranches = branches.filter(b => b.status !== 'inactive' && canRecordAt(b.id));

  const [branch,   setBranch]   = useState(expense?.branch_id ?? (canRecordAt(branchId) ? branchId : myBranches[0]?.id ?? ''));
  const [date,     setDate]     = useState(expense?.expense_date ?? today);
  // from an approved request line (080): its kind, what it is, quantity and expected amount
  const [category, setCategory] = useState(expense?.category_id ?? prefill?.category_id ?? '');
  const [what,     setWhat]     = useState(expense?.description ?? prefill?.description ?? '');
  const [qty,      setQty]      = useState(expense?.quantity != null ? String(expense.quantity) : prefill?.quantity != null ? String(Number(prefill.quantity)) : '');
  const [price,    setPrice]    = useState(expense?.unit_price != null ? String(expense.unit_price) : '');
  const [amount,   setAmount]   = useState(expense ? String(expense.amount) : prefill?.amount != null ? String(Number(prefill.amount)) : '');
  const [supplierId, setSupplierId] = useState(expense?.supplier_id ?? '');
  const [newSupplier, setNewSupplier] = useState('');
  const [vatShown, setVatShown] = useState(expense?.vat_amount != null);
  useEffect(() => {
    if (!branch) { setAccounts([]); return; }
    // only once expenses can name an account (094)
    Promise.all([supabase.from('payment_accounts').select('id, name, kind, status').eq('branch_id', branch).order('display_order'),
      supabase.from('expenses').select('account_id').limit(1)])
      .then(([acc, probe]) => setAccounts(probe.error ? [] : (acc.data || []).filter(a => a.status === 'active' || a.id === accountId)));
  }, [branch]); // eslint-disable-line react-hooks/exhaustive-deps
  const [paid,     setPaid]     = useState(expense ? String(expense.amount_paid) : '');
  const [method,   setMethod]   = useState(expense?.payment_method ?? '');
  const [accountId, setAccountId] = useState(expense?.account_id ?? '');   // paid from (094)
  const [weekly, setWeekly] = useState(expense ? (expense.from_weekly_cash ?? null) : null);   // money from the weekly cash? (121)
  const [accounts, setAccounts] = useState([]);
  const account = accounts.find(a => a.id === accountId);
  const [paidOn,   setPaidOn]   = useState(expense?.paid_on ?? expense?.expense_date ?? today);
  const [paidOnSet, setPaidOnSet] = useState(!!expense?.paid_on);
  const [notes,    setNotes]    = useState(expense?.notes ?? '');
  const [voiding,  setVoiding]  = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [busy,  setBusy]  = useState(false);
  const [error, setError] = useState('');
  // LUKU (072): an Electricity expense names its meter and units; it is recorded as the meter's token
  const [meters, setMeters] = useState([]);
  const [meterId, setMeterId] = useState(prefill?.meter_id ?? '');
  const [sent, setSent] = useState(false);   // a secretary's edit sent to the branch manager (158)   // a top-up started from a meter (2026-12-09)
  const [loadedTime, setLoadedTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [token, setToken] = useState(null);     // the token this expense came from
  // production overheads (076): the machine/line an expense is for; none = the whole branch
  const [machines, setMachines] = useState([]);
  const [machineId, setMachineId] = useState(expense?.machine_id ?? '');
  useEffect(() => {
    if (!branch) return;
    supabase.from('machines').select('id, name, status').eq('branch_id', branch).order('name').then(({ data }) => setMachines((data || []).filter(m => m.status === 'active' || m.id === expense?.machine_id)));
  }, [branch]); // eslint-disable-line react-hooks/exhaustive-deps
  const [receipt, setReceipt] = useState({ vat: '', ewura: '', rea: '', debt: '', ref: '' });   // from the token's receipt (074)
  const [pasted, setPasted] = useState('');
  // the LUKU message pasted in fills the token's fields (editable)
  const fromMessage = text => {
    setPasted(text);
    const r = parseLukuReceipt(text);
    if (!r) return;
    if (r.units != null) setQty(String(r.units));
    if (r.total != null) { setAmount(String(r.total)); setPrice(''); }
    if (r.token) setNotes(r.token);
    if (r.date && r.date <= today) setDate(r.date);
    if (r.time) setLoadedTime(r.time);
    setReceipt(x => ({ vat: r.vat != null ? String(r.vat) : x.vat, ewura: r.ewura != null ? String(r.ewura) : x.ewura, rea: r.rea != null ? String(r.rea) : x.rea,
      debt: r.debt != null ? String(r.debt) : x.debt, ref: r.ref ?? x.ref }));
    if (r.total != null) { setPaid(String(r.total)); }
  };
  useEffect(() => {
    if (!branch) return;
    supabase.from('power_meters').select('id, name, status').eq('branch_id', branch).eq('status', 'active').order('name')
      .then(({ data, error: err }) => { if (!err) { setMeters(data || []); if ((data || []).length === 1) setMeterId(data[0].id); } });
  }, [branch]);
  useEffect(() => {
    if (!expense?.id) return;
    supabase.from('power_tokens').select('*').eq('expense_id', expense.id).maybeSingle().then(({ data }) => setToken(data || null));
  }, [expense?.id]);

  // The payment date follows the expense date until the user sets it
  useEffect(() => { if (!paidOnSet) setPaidOn(date); }, [date, paidOnSet]);

  const rate = vatRateOf(branch);
  const computed = num(qty) != null && num(price) != null ? round2(num(qty) * num(price)) : null;
  const total = computed ?? num(amount);
  const vat = vatShown && total != null ? round2(total * rate / (100 + rate)) : null;
  const activeCats = categories.filter(c => c.status === 'active' || c.id === expense?.category_id);
  const isOverhead = !!categories.find(c => c.id === category)?.in_production_cost;
  const isElectricity = isNew && meters.length > 0 && /^\s*electricity\b/i.test(categories.find(c => c.id === category)?.name ?? '');
  const activeSuppliers = suppliers.filter(s => s.status === 'active' || s.id === expense?.supplier_id);

  async function save(e) {
    e.preventDefault();
    setError('');
    if (!branch) { setError('Choose the branch.'); return; }
    if (!category) { setError('Choose the category.'); return; }
    if (isElectricity) {
      if (!meterId) { setError('Choose the meter the token went on.'); return; }
      if (!(num(qty) > 0)) { setError('Enter the units bought.'); return; }
      if (total == null || !(total >= 0)) { setError('Enter what was paid.'); return; }
      setBusy(true);
      const { data: tokenId, error: err } = await supabase.rpc('record_power_token', { p: {
        meter_id: meterId, units: num(qty), amount: total, loaded_at: new Date(`${date}T${loadedTime || '12:00'}`).toISOString(),
        token_no: notes.trim() || null, paid_from: method.trim() || 'cash',
        vat_amount: num(receipt.vat), ewura_levy: num(receipt.ewura), rea_levy: num(receipt.rea), debt_deducted: num(receipt.debt), receipt_ref: receipt.ref.trim() || null } });
      setBusy(false);
      if (err) { setError(dbErrorMessage(err, "We couldn't save this token. Please try again.")); return; }
      if ((prefill?.order_line_id || prefill?.request_line_id) && tokenId) {
        const { data: tk } = await supabase.from('power_tokens').select('expense_id').eq('id', tokenId).maybeSingle();
        if (tk?.expense_id) await (prefill.order_line_id
          ? supabase.rpc('link_expense_to_order_line', { p_expense: tk.expense_id, p_line: prefill.order_line_id })
          : supabase.rpc('link_expense_to_request', { p_expense: tk.expense_id, p_line: prefill.request_line_id }));
      }
      onSaved();
      return;
    }
    if (!what.trim()) { setError('Say what was bought or paid for.'); return; }
    if (num(qty) != null && !(num(qty) > 0)) { setError('Quantity must be above zero, or leave it blank.'); return; }
    if (total == null || !(total >= 0)) { setError('Enter the amount, or the quantity and price.'); return; }
    if ((num(paid) ?? 0) > total) { setError('Paid is more than the amount.'); return; }
    if (num(paid) > 0 && weekly == null) { setError('Say where the money came from: the weekly cash, or the directors · bank.'); return; }
    if (supplierId === '__new' && !newSupplier.trim()) { setError("Type the new supplier's name, or choose none."); return; }
    const p = {
      branch_id: branch, expense_date: date, category_id: category, description: what.trim(),
      quantity: num(qty), unit_price: num(qty) != null ? num(price) : null, amount: total,
      ...(supplierId === '__new' ? { new_supplier_name: newSupplier.trim() } : supplierId ? { supplier_id: supplierId } : {}),
      vat_amount: vat, amount_paid: num(paid) ?? 0, payment_method: account ? account.kind : method.trim() || null,
      ...(accounts.length ? { account_id: num(paid) > 0 ? accountId || null : null } : {}),
      paid_on: num(paid) > 0 ? paidOn || null : null, notes: notes.trim() || null,
    };
    setBusy(true);
    const res = isNew
      ? await supabase.rpc('record_expense', { p })
      // 158: a BM / director edit applies; a secretary's waits for the branch manager
      : await supabase.rpc('edit_expense', { p_id: expense.id, p, p_summary: `Change expense: ${what.trim()} (${expense.expense_date})` });
    if (!res.error && !isNew && res.data?.queued) { setBusy(false); setSent(true); return; }
    if (!res.error && isNew && prefill?.order_line_id && res.data) await supabase.rpc('link_expense_to_order_line', { p_expense: res.data, p_line: prefill.order_line_id });
    else if (!res.error && isNew && prefill?.request_line_id && res.data) await supabase.rpc('link_expense_to_request', { p_expense: res.data, p_line: prefill.request_line_id });
    if (!res.error && (isOverhead || expense?.machine_id) && (machineId || null) !== (expense?.machine_id ?? null)) {
      const r2 = await supabase.rpc('set_expense_machine', { p_id: isNew ? res.data : expense.id, p_machine: isOverhead ? machineId || null : null });
      if (r2.error) res.error = r2.error;
    }
    if (!res.error && num(paid) > 0) await saveWeeklyCash('expense', isNew ? res.data : expense.id, weekly);
    setBusy(false);
    if (res.error) { setError(dbErrorMessage(res.error, "We couldn't save this expense. Please try again.")); return; }
    onSaved();
  }

  async function voidIt() {
    setError('');
    if (!voidReason.trim()) { setError('Give a reason.'); return; }
    setBusy(true);
    const { error: err } = token
      ? await supabase.rpc('void_power_token', { p_id: token.id, p_reason: voidReason.trim() })   // voids its expense too
      : await supabase.rpc('void_expense', { p_id: expense.id, p_reason: voidReason.trim() });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }

  if (sent) return (
    <Modal title="Expense" onClose={onSaved} footer={<button type="button" className="btn btn-primary" onClick={onSaved}>Done</button>}>
      <p className="text-sm">Your change was sent to the branch manager. It applies once approved — follow it under <strong>Approvals</strong>.</p>
    </Modal>
  );
  return (
    <Modal title={isNew ? 'Record expense' : 'Expense'} onClose={onClose} size="lg"
      footer={<>
        {error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="submit" form="expense-form" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy}>
          {isNew ? 'Record expense' : 'Save changes'}
        </button>
      </>}>
      <form id="expense-form" className="modal-form" onSubmit={save}>
        <p className="text-sm text-muted">Not stock: LUKU, water, tools…</p>
        <div className="form-row">
          {isNew && !branchId && (
            <div className="form-group">
              <label className="form-label" htmlFor="ex-branch">Branch</label>
              <select id="ex-branch" className="form-input" value={branch} onChange={e => setBranch(e.target.value)}>
                {myBranches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <div className="form-group">
            <label className="form-label" htmlFor="ex-date">Date</label>
            <DateInput id="ex-date" className="form-input" max={today} value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="ex-cat">Category</label>
            <select id="ex-cat" className="form-input" value={category} onChange={e => setCategory(e.target.value)}>
              <option value="" disabled>Choose…</option>
              {activeCats.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        </div>
        {isElectricity && (
          <div className="form-group">
            <label className="form-label" htmlFor="ex-luku-msg">Paste the LUKU message (optional — fills the form)</label>
            <textarea id="ex-luku-msg" className="form-input" rows={3} placeholder="Malipo yamekamilika… TOKEN … KWH Cost … VAT … TOTAL TZS …" value={pasted} onChange={e => fromMessage(e.target.value)} />
          </div>
        )}
        {isElectricity && (
          <div className="form-row">
            <div className="form-group">
              <label className="form-label" htmlFor="ex-meter">LUKU meter</label>
              <select id="ex-meter" className="form-input" value={meterId} onChange={e => { setMeterId(e.target.value); if (!what.trim()) setWhat('LUKU token'); }}>
                <option value="" disabled>Choose…</option>{meters.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="ex-time">Loaded at</label>
              <input id="ex-time" type="time" className="form-input" value={loadedTime} onChange={e => setLoadedTime(e.target.value)} />
              <span className="form-hint">Before the next meter reading.</span>
            </div>
          </div>
        )}
        {isElectricity && (
          <div className="form-row">
            {[['vat', 'VAT'], ['ewura', 'EWURA levy'], ['rea', 'REA levy'], ['debt', 'Old debt taken off']].map(([k, label]) => (
              <div key={k} className="form-group">
                <label className="form-label" htmlFor={`ex-r-${k}`}>{label}</label>
                <NumberInput id={`ex-r-${k}`} step="any" min="0" className="form-input" placeholder="—" value={receipt[k]} onChange={e => setReceipt(r => ({ ...r, [k]: e.target.value }))} />
              </div>
            ))}
            <div className="form-group">
              <label className="form-label" htmlFor="ex-r-ref">Receipt / transaction ref.</label>
              <input id="ex-r-ref" className="form-input" value={receipt.ref} onChange={e => setReceipt(r => ({ ...r, ref: e.target.value }))} />
            </div>
          </div>
        )}
        {isElectricity && <span className="form-hint" title={"As printed on the token receipt. An old debt taken off is not part of these units' price."}>As on the token receipt.</span>}
        {token && <div className="alert alert-info">LUKU token: {Number(token.units)} units on its meter. To change it, void it and enter it again.</div>}
        <div className="form-group">
          <label className="form-label" htmlFor="ex-what">What was it?</label>
          {/* typed each time: names of tools and items are not kept as a list */}
          <input id="ex-what" className="form-input" autoComplete="off" placeholder="e.g. LUKU token, hammer, printer paper"
            value={what} onChange={e => setWhat(e.target.value)} />
        </div>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label" htmlFor="ex-qty">{isElectricity ? 'Units bought' : 'Quantity (optional)'}</label>
            <NumberInput id="ex-qty" step="any" min="0" className="form-input" placeholder="—" value={qty} onChange={e => setQty(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="ex-price">{isElectricity ? 'Price a unit (optional)' : 'Price each (optional)'}</label>
            <NumberInput id="ex-price" step="any" min="0" className="form-input" placeholder="—" value={price} onChange={e => setPrice(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="ex-amount">Amount</label>
            <NumberInput id="ex-amount" step="any" min="0" className="form-input" disabled={computed != null}
              value={computed != null ? String(computed) : amount} onChange={e => setAmount(e.target.value)} />
            {computed != null && <span className="form-hint">Quantity × price.</span>}
          </div>
        </div>
        {isOverhead && !isElectricity && (
          <div className="form-group">
            <label className="form-label" htmlFor="ex-machine">For machine / line</label>
            <select id="ex-machine" className="form-input" value={machineId} onChange={e => setMachineId(e.target.value)}>
              <option value="">The whole branch</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <span className="form-hint" title={"A production cost: Costing shares it over this month's batches on the machine (or all the branch's), by cement bags."}>Production cost.</span>
          </div>
        )}
        <div className="form-row">
          <div className="form-group">
            <label className="form-label" htmlFor="ex-sup">Supplier (optional)</label>
            <select id="ex-sup" className="form-input" value={supplierId} onChange={e => setSupplierId(e.target.value)}>
              <option value="">None</option>
              {activeSuppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="__new">New supplier…</option>
            </select>
            {supplierId === '__new' && (
              <input className="form-input mt-4" aria-label="New supplier name" placeholder="Supplier's name" value={newSupplier} onChange={e => setNewSupplier(e.target.value)} />
            )}
          </div>
          <div className="form-group">
            {(rate > 0 || vatShown) && (
              <>
                <label className="text-sm flex items-center gap-8">
                  <input type="checkbox" checked={vatShown} onChange={e => setVatShown(e.target.checked)} /> VAT ({rate}%) is included in the amount
                </label>
                {vatShown && total != null && <span className="form-hint">VAT: {money(vat)} = {money(total)} × {rate}/{100 + rate}</span>}
              </>
            )}
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label className="form-label" htmlFor="ex-paid">Paid</label>
            <NumberInput id="ex-paid" step="any" min="0" className="form-input" placeholder="0 = not paid yet" value={paid} onChange={e => setPaid(e.target.value)} />
          </div>
          {accounts.length > 0 ? (
            <div className="form-group">
              <label className="form-label" htmlFor="ex-account">Paid from</label>
              <select id="ex-account" className="form-input" value={accountId} onChange={e => setAccountId(e.target.value)}>
                <option value="">Choose the account…</option>
                {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
          ) : (
            <div className="form-group">
              <label className="form-label" htmlFor="ex-method">How</label>
              {/* a real dropdown (2026-11-22, the user): a typed box with suggestions hid them once filled */}
              <select id="ex-method" className="form-input" value={method} onChange={e => setMethod(e.target.value)}>
                <option value="">Choose…</option>
                {[...(PAYMENT_METHODS.includes(method) || !method ? [] : [method]), ...PAYMENT_METHODS].map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
          )}
          {num(paid) > 0 && (
            <div className="form-group">
              <label className="form-label" htmlFor="ex-paidon">Paid on</label>
              <DateInput id="ex-paidon" className="form-input" max={today} value={paidOn}
                onChange={e => { setPaidOn(e.target.value); setPaidOnSet(true); }} />
            </div>
          )}
        </div>
        {num(paid) > 0 && <PaidFrom value={weekly} onChange={setWeekly} />}
        <div className="form-group">
          <label className="form-label" htmlFor="ex-notes">{isElectricity ? 'Token number (optional)' : 'Notes (optional)'}</label>
          <input id="ex-notes" className="form-input" value={notes} onChange={e => setNotes(e.target.value)} />
        </div>

        {!isNew && (
          <section>
            <h3 className="modal-section-title">Entered wrongly?</h3>
            {voiding ? (
              <div className="confirm-box">
                <p className="text-sm">Voiding keeps it on record, marked void.</p>
                <input className="form-input" placeholder="Reason" aria-label="Reason for voiding" value={voidReason} onChange={e => setVoidReason(e.target.value)} />
                <div className="flex gap-8">
                  <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={voidIt}>Void expense</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setVoiding(false)}>Keep it</button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setVoiding(true)}>Void this expense…</button>
            )}
          </section>
        )}
      </form>
    </Modal>
  );
}
