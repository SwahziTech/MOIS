import { useEffect, useMemo, useState } from 'react';
import { Zap } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../hooks/useAuth';
import { tableDateTime, formatMoney, formatAmount, dateText, tableDate } from '../../lib/format';
import { dbErrorMessage } from '../../lib/masterData';
import { orgToday } from '../../lib/inventory';
import { parseLukuReceipt } from '../../lib/lukuReceipt';
import { PageTabs } from '../ListControls';
import EmptyState from '../EmptyState';
import ErrorState from '../ErrorState';
import Modal from '../Modal';
import NumberInput from '../NumberInput';
import DateInput from '../DateInput';

const units = v => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(v);
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const when = t => tableDateTime(t);
const avg = xs => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : null);
const TOPUP = { waiting: ['Waiting for the branch manager', 'badge-warning'], approved: ['Approved — to order', 'badge-info'], ordered: ['Ordered — to buy', 'badge-info'], done: ['Bought', 'badge-success'], rejected: ['Turned down', 'badge-error'], cancelled: ['Cancelled', 'badge-neutral'] };

/*
 * Electricity under Expenses (1e, migration 072): each LUKU meter read in
 * the morning and the evening, as in the daily report — day use (working
 * hours) and night use (lights); tokens are Electricity expenses. Over time
 * each meter's days show what its use is made of: production days against
 * idle days, nights, and units per cement bag on its machines. Costing
 * charges day use to the batches on the meter's machines (073).
 */
export default function ElectricityPanel({ branchId, tabs, onOrder, onTopUp }) {
  const { organization, canAt } = useAuth();
  const money = v => formatMoney(v, organization?.currency_code);
  const today = orgToday(organization?.timezone);
  const [tab, setTab] = useState('days');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [asking, setAsking] = useState(false);     // a LUKU top-up for a meter (081)
  const [buying, setBuying] = useState(null);      // a top-up the directors are recording
  const [meterOpen, setMeterOpen] = useState(null);   // a meter's settings (2026-11-11)
  const [deciding, setDeciding] = useState(null);  // { q, decision }
  const [voiding, setVoiding] = useState(null);
  const [fixing, setFixing] = useState(null);   // a reading the technical admin corrects (144)
  const canFix = !!branchId && canAt('system.manage', branchId);
  const canRecord = !!branchId && (canAt('procurement.receive', branchId) || canAt('production.create', branchId));

  async function load() {
    setError('');
    if (!branchId) { setData(null); return; }
    const [m, d, r, t, up] = await Promise.all([
      supabase.from('power_meters').select('*').eq('branch_id', branchId).order('name'),
      supabase.from('power_daily').select('*').eq('branch_id', branchId).order('day', { ascending: false }).limit(400),
      supabase.from('power_readings').select('*').eq('branch_id', branchId).order('read_at', { ascending: false }).limit(400),
      supabase.from('power_tokens').select('*').eq('branch_id', branchId).order('loaded_at', { ascending: false }).limit(200),
      supabase.from('purchase_requests').select('*, lines:purchase_request_lines!inner(*)').eq('branch_id', branchId).not('lines.meter_id', 'is', null).order('requested_on', { ascending: false }).limit(100),
    ]);
    if (m.error) { console.error(m.error); setError("We couldn't load electricity. Please try again."); return; }
    setData({ meters: m.data || [], days: d.data || [], readings: r.data || [], tokens: t.data || [], topups: up.error ? [] : up.data || [] });
  }
  useEffect(() => { load(); }, [branchId]); // eslint-disable-line react-hooks/exhaustive-deps

  // what each meter's days show so far (the last 60 days)
  const learnt = useMemo(() => {
    if (!data) return [];
    const since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    return data.meters.filter(m => m.status === 'active').map(m => {
      const ds = data.days.filter(d => d.meter_id === m.id && d.day >= since);
      const working = ds.filter(d => d.day_units != null && Number(d.cement_bags) > 0);
      const idle = ds.filter(d => d.day_units != null && !(Number(d.cement_bags) > 0));
      return {
        m, days: ds.length,
        workDay: avg(working.map(d => Number(d.day_units))), idleDay: avg(idle.map(d => Number(d.day_units))),
        night: avg(ds.filter(d => d.night_units != null).map(d => Number(d.night_units))),
        perBag: working.length ? working.reduce((t, d) => t + Number(d.day_units), 0) / working.reduce((t, d) => t + Number(d.cement_bags), 0) : null,
        workN: working.length, idleN: idle.length,
        last: data.readings.find(r => r.meter_id === m.id && r.status === 'recorded'),
        loadedSince: (() => { const l = data.readings.find(r => r.meter_id === m.id && r.status === 'recorded'); return data.tokens.filter(t => t.meter_id === m.id && t.status === 'recorded' && (!l || t.loaded_at > l.read_at)).reduce((t, k) => t + Number(k.units), 0); })(),
      };
    });
  }, [data]);

  if (!branchId) return <>{tabs}<div className="card"><EmptyState icon={Zap} title="Pick a branch" description="Meters are per branch — pick one in the sidebar." /></div></>;
  if (error) return <>{tabs}<div className="card"><ErrorState message={error} onRetry={load} /></div></>;
  if (data === null) return <>{tabs}<div className="card"><span className="skeleton" /></div></>;
  if (data.meters.length === 0) return <>{tabs}<div className="card"><EmptyState icon={Zap} title="No meters yet" description="Add the branch's LUKU meters under ⚙ (beside the heading), with the machines each one feeds." /></div></>;
  const meterName = id => data.meters.find(m => m.id === id)?.name ?? '';

  return (
    <>
      {/* each meter a summary card, side by side: units a cement bag, its working and idle days, nights */}
      <div className="mm-stats">
        {learnt.map(x => (
          <button key={x.m.id} type="button" className="mm-stat el-meter" title="Meter settings: number, machines it feeds" onClick={() => setMeterOpen(x.m)}>
            <span className="pl-label">{x.m.name}</span>
            <strong>{x.last ? `${units(Number(x.last.reading))} units left` : 'no reading yet'}</strong>
            <span className="pl-help" title={`Last 60 days: ${x.workN} working, ${x.idleN} idle days${x.workDay != null ? ` · ${units(x.workDay)} a working day` : ''}${x.idleDay != null ? ` · ${units(x.idleDay)} an idle day` : ''}${x.night != null ? ` · ${units(x.night)} a night` : ''}`}>
              {x.last ? `${dateText(x.last.read_on)} ${x.last.slot === 'morning' ? 'morning' : 'evening'}` : ''}{x.loadedSince > 0 ? ` · +${units(x.loadedSince)} token since` : ''}{x.perBag != null ? ` · ${units(x.perBag)} units/bag` : ''}</span>
          </button>
        ))}
      </div>
      {tabs}
      <div className="flex items-center gap-8" style={{ margin: '4px 0 12px', flexWrap: 'wrap' }}>
        {canRecord && <button type="button" className="btn btn-primary btn-sm" onClick={() => setReading(true)}>Record readings</button>}
        {canAt('procurement.request', branchId) && <button type="button" className="btn btn-outline btn-sm" onClick={() => setAsking(true)}>Request top-up</button>}
        <span className="pl-help" title={"Readings morning (asubuhi) and evening (jioni). A top-up: ask for a meter → the branch manager approves → an order → when bought, the token is recorded (directors, or the secretary or branch manager) and the meter is topped up."}>Morning (asubuhi) and evening (jioni).</span>
      </div>
      <PageTabs nested tabs={[['days', 'Days'], ['topups', `Top-ups${data.topups.some(q => ['waiting', 'approved', 'ordered'].includes(q.status)) ? ` (${data.topups.filter(q => ['waiting', 'approved', 'ordered'].includes(q.status)).length})` : ''}`], ['readings', 'Readings'], ['tokens', 'Tokens']]} value={tab} onChange={setTab} />
      <div className="card"><div className="table-container">
        {tab === 'topups' ? (
          <table>
            <thead><tr><th>Asked</th><th>Meter</th><th className="num">Amount (TZS)</th><th className="num">Units</th><th /><th>Status</th></tr></thead>
            <tbody>
              {data.topups.length === 0 ? <tr><td colSpan={6} className="text-muted">No top-ups yet — Request top-up when a meter runs low.</td></tr>
              : data.topups.map(q => {
                const l = q.lines[0];
                const tok = data.tokens.find(t => t.expense_id && q.status === 'done' && t.meter_id === l.meter_id && t.loaded_at.slice(0, 10) >= q.requested_on);
                return (
                  <tr key={q.id}>
                    <td>{tableDate(q.requested_on)}{q.notes && <div className="pl-help">{q.notes}</div>}</td>
                    <td>{meterName(l.meter_id)}</td>
                    <td className="num">{l.amount != null ? formatAmount(Number(l.amount)) : ''}</td>
                    <td className="num">{l.quantity != null ? units(Number(l.quantity)) : ''}{tok && <div className="pl-help">got {units(Number(tok.units))}</div>}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {q.status === 'waiting' && canAt('procurement.approve', q.branch_id) && <>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => setDeciding({ q, decision: 'approved' })}>Approve</button>{' '}
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeciding({ q, decision: 'rejected' })}>Turn down…</button></>}
                      {q.status === 'approved' && onOrder && canAt('procurement.order', q.branch_id) && <button type="button" className="btn btn-primary btn-sm" onClick={() => onOrder(q)}>Make order</button>}{' '}
                      {['approved', 'ordered'].includes(q.status) && (canAt('cash.approve', q.branch_id) || canAt('procurement.receive', q.branch_id)) && <button type="button" className={`btn ${q.status === 'ordered' ? 'btn-primary' : 'btn-ghost'} btn-sm`} onClick={() => setBuying(q)}>Bought — record token</button>}
                    </td>
                    <td><span className={`badge ${TOPUP[q.status]?.[1] ?? 'badge-neutral'}`}>{TOPUP[q.status]?.[0] ?? q.status}</span>{q.decision_note && <div className="pl-help">{q.decision_note}</div>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : tab === 'days' ? (
          <table>
            <thead><tr><th>Day</th><th>Meter</th><th className="num" title="Units left in the morning (asubuhi)">Morning</th><th className="num" title="Units left in the evening (jioni)">Evening</th><th className="num">Day use</th><th className="num">Day (TZS)</th><th className="num">Night use</th><th className="num">Night (TZS)</th><th className="num">Batches</th><th className="num">Cement bags</th><th className="num">Units a bag</th></tr></thead>
            <tbody>
              {data.days.length === 0 ? <tr><td colSpan={11} className="text-muted">Days show once a meter has two readings.</td></tr>
              : data.days.map(d => (
                <tr key={`${d.meter_id}|${d.day}`}>
                  <td>{tableDate(d.day)}{d.gap_units != null && <div className="pl-help text-warning">a reading missing: {units(Number(d.gap_units))} units not split</div>}
                    {d.token_missing && <div className="pl-help text-warning">the meter went up — a token not recorded yet</div>}</td>
                  <td>{d.meter_name}</td>
                  {/* the day's readings (2026-11-11, the user) */}
                  {['morning', 'evening'].map(slot => { const r = data.readings.find(x => x.meter_id === d.meter_id && x.read_on === d.day && x.slot === slot && x.status === 'recorded'); return <td key={slot} className="num">{r ? units(Number(r.reading)) : ''}</td>; })}
                  <td className="num"><strong>{d.day_units != null ? units(Number(d.day_units)) : ''}</strong></td>
                  <td className="num">{d.day_cost != null ? formatAmount(Number(d.day_cost)) : ''}</td>
                  <td className="num">{d.night_units != null ? units(Number(d.night_units)) : ''}</td>
                  <td className="num">{d.night_cost != null ? formatAmount(Number(d.night_cost)) : ''}</td>
                  <td className="num">{Number(d.batches) || ''}</td>
                  <td className="num">{Number(d.cement_bags) ? units(Number(d.cement_bags)) : ''}</td>
                  <td className="num">{d.units_per_bag != null ? units(Number(d.units_per_bag)) : Number(d.cement_bags) ? '' : <span className="pl-help">idle</span>}</td>
                </tr>
              ))}
            </tbody>
            {data.days.length > 0 && (
              <tfoot><tr><td colSpan={4}><strong>Total</strong></td>
                <td className="num"><strong>{units(data.days.reduce((t, d) => t + Number(d.day_units || 0), 0))}</strong></td>
                <td className="num"><strong>{money(data.days.reduce((t, d) => t + Number(d.day_cost || 0), 0))}</strong></td>
                <td className="num"><strong>{units(data.days.reduce((t, d) => t + Number(d.night_units || 0), 0))}</strong></td>
                <td className="num"><strong>{money(data.days.reduce((t, d) => t + Number(d.night_cost || 0), 0))}</strong></td>
                <td colSpan={3} /></tr></tfoot>
            )}
          </table>
        ) : tab === 'readings' ? (
          <table>
            <thead><tr><th>Day</th><th></th><th>Meter</th><th className="num">Units left</th><th>Note</th><th /></tr></thead>
            <tbody>
              {data.readings.length === 0 ? <tr><td colSpan={6} className="text-muted">No readings yet.</td></tr>
              : data.readings.map(r => (
                <tr key={r.id} className={r.status === 'void' ? 'is-inactive' : ''}>
                  <td>{tableDate(r.read_on)}</td><td>{r.slot === 'morning' ? 'Morning' : 'Evening'}</td><td>{meterName(r.meter_id)}</td><td className="num">{units(Number(r.reading))}</td>
                  <td>{r.status === 'void' ? <span className="text-muted">Void — {r.void_reason}</span> : r.note || ''}</td>
                  <td>{r.status === 'recorded' && canFix && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFixing(r)} title="Correct the day, morning/evening or units — the old one stays as void">Edit…</button>}
                    {r.status === 'recorded' && canRecord && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setVoiding(r)}>Void…</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table>
            <thead><tr><th>Loaded</th><th>Meter</th><th className="num">Units</th><th className="num">Paid (TZS)</th><th className="num">VAT (TZS)</th><th className="num">EWURA (TZS)</th><th className="num">REA (TZS)</th><th className="num">Old debt (TZS)</th><th className="num">A unit (TZS)</th><th>Token no.</th></tr></thead>
            <tbody>
              {data.tokens.length === 0 ? <tr><td colSpan={10} className="text-muted">No tokens yet — Record expense → Electricity.</td></tr>
              : data.tokens.map(t => (
                <tr key={t.id} className={t.status === 'void' ? 'is-inactive' : ''}>
                  <td>{when(t.loaded_at)}</td><td>{meterName(t.meter_id)}</td><td className="num">{units(Number(t.units))}</td>
                  <td className="num">{formatAmount(Number(t.amount))}</td>
                  {['vat_amount', 'ewura_levy', 'rea_levy', 'debt_deducted'].map(k => <td key={k} className="num">{t[k] != null ? formatAmount(Number(t[k])) : ''}</td>)}
                  <td className="num">{formatAmount((Number(t.amount) - Number(t.debt_deducted || 0)) / Number(t.units))}</td>
                  <td>{t.status === 'void' ? <span className="text-muted">Void — {t.void_reason}</span> : [t.token_no, t.receipt_ref].filter(Boolean).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div></div>
      <p className="pl-help" style={{ marginTop: 8 }} title={"Day use = morning − evening; night use = evening − next morning (lights). Tokens loaded in between are added. Units are priced oldest token first. Costing charges day use to that day's batches on the meter's machines, by cement bags; nights are a running cost."}>Day = morning − evening.</p>
      {reading && <ReadingsModal meters={data.meters.filter(m => m.status === 'active')} readings={data.readings} today={today}
        onClose={() => setReading(false)} onSaved={async () => { setReading(false); await load(); }} />}
      {asking && <TopupModal meters={data.meters.filter(m => m.status === 'active')} onClose={() => setAsking(false)} onSaved={async () => { setAsking(false); setTab('topups'); await load(); }} />}
      {meterOpen && <MeterSettings meter={meterOpen} branchId={branchId} onClose={() => setMeterOpen(null)} onChanged={load}
        onTopUp={onTopUp && meterOpen.status === 'active' ? () => { const m = meterOpen; setMeterOpen(null); onTopUp(m); } : null} />}
      {buying && <BuyModal q={buying} meterName={meterName(buying.lines[0].meter_id)} today={today} money={money} onClose={() => setBuying(null)} onSaved={async () => { setBuying(null); await load(); }} />}
      {deciding && <TopupDecision {...deciding} onClose={() => setDeciding(null)} onDone={async () => { setDeciding(null); await load(); }} />}
      {fixing && <FixModal row={fixing} name={meterName(fixing.meter_id)} today={today} onClose={() => setFixing(null)} onDone={async () => { setFixing(null); await load(); }} />}
      {voiding && <VoidModal row={voiding} onClose={() => setVoiding(null)} onDone={async () => { setVoiding(null); await load(); }} />}
    </>
  );
}

/* A day's readings: morning and evening for each meter (either can wait until later) */
export function ReadingsModal({ meters, readings, today, onClose, onSaved }) {
  const { canAt } = useAuth();
  const canFix = meters.length > 0 && canAt('system.manage', meters[0].branch_id);   // a recorded reading corrected (144)
  const [day, setDay] = useState(today);
  const [vals, setVals] = useState({});       // `${meter}|${slot}` → text
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const had = (m, slot) => readings.find(r => r.meter_id === m && r.read_on === day && r.slot === slot && r.status === 'recorded');
  const val = (m, slot) => vals[`${m}|${slot}`] ?? (had(m, slot) ? String(Number(had(m, slot).reading)) : '');
  async function save() {
    setError('');
    const list = meters.flatMap(m => ['morning', 'evening'].filter(s => !had(m.id, s) && num(vals[`${m.id}|${s}`]) !== null)
      .map(s => ({ meter_id: m.id, slot: s, reading: num(vals[`${m.id}|${s}`]) })));
    const fixes = canFix ? meters.flatMap(m => ['morning', 'evening'].map(s => had(m.id, s)).filter(Boolean)
      .filter(r => vals[`${r.meter_id}|${r.slot}`] != null && num(vals[`${r.meter_id}|${r.slot}`]) !== null && num(vals[`${r.meter_id}|${r.slot}`]) !== Number(r.reading))) : [];
    if (!list.length && !fixes.length) { setError('Enter a reading.'); return; }
    setBusy(true);
    for (const r of fixes) {
      const { error: err } = await supabase.rpc('correct_power_reading', { p_id: r.id, p: { reading: num(vals[`${r.meter_id}|${r.slot}`]) } });
      if (err) { setBusy(false); setError(dbErrorMessage(err)); return; }
    }
    const { error: err } = list.length ? await supabase.rpc('record_power_readings', { p: { read_on: day, readings: list } }) : { error: null };
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }
  return (
    <Modal title="Meter readings" onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={save}>Save</button></>}>
      <div className="modal-form">
        <label className="pe-field" style={{ maxWidth: 200 }}><span>Day</span><DateInput className="form-input" max={today} value={day} onChange={e => { setDay(e.target.value); setVals({}); }} /></label>
        <table className="rd-table">
          <thead><tr><th>Meter</th><th className="num">Morning (asubuhi)</th><th className="num">Evening (jioni)</th><th className="num">Used</th></tr></thead>
          <tbody>
            {meters.map(m => {
              const a = num(val(m.id, 'morning')), b = num(val(m.id, 'evening'));
              return (
                <tr key={m.id}>
                  <td><strong>{m.name}</strong></td>
                  {['morning', 'evening'].map(s => (
                    <td key={s} className="num">
                      <NumberInput step="any" min="0" className="form-input" style={{ width: 100 }} disabled={!!had(m.id, s) && !canFix} title={had(m.id, s) && canFix ? 'Recorded — change it to correct it' : undefined}
                        value={val(m.id, s)} onChange={e => setVals(v => ({ ...v, [`${m.id}|${s}`]: e.target.value }))} />
                    </td>
                  ))}
                  <td className="num">{a !== null && b !== null ? <strong>{units(a - b)}</strong> : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="pl-help" title={"The units left on each meter. Read in the morning before work and in the evening after — the evening can be added later. A token loaded during the day: enter it first (Record expense → Electricity)."}>Units left on each meter.</p>
      </div>
    </Modal>
  );
}

/* The technical admin corrects a reading (144): day, morning/evening, units — the old one stays, void "Corrected" */
function FixModal({ row, name, today, onClose, onDone }) {
  const [f, setF] = useState({ read_on: row.read_on, slot: row.slot, reading: String(Number(row.reading)) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    setError(''); setBusy(true);
    const { error: err } = await supabase.rpc('correct_power_reading', { p_id: row.id, p: { read_on: f.read_on, slot: f.slot, reading: num(f.reading) } });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onDone();
  }
  return (
    <Modal title={`Correct reading — ${name}`} onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy || num(f.reading) === null || !f.read_on} onClick={go}>Save</button></>}>
      <div className="modal-form">
        <div className="form-row">
          <label className="pe-field"><span>Day</span><DateInput className="form-input" max={today} value={f.read_on} onChange={e => setF({ ...f, read_on: e.target.value })} /></label>
          <label className="pe-field"><span>When</span>
            <select className="form-input" value={f.slot} onChange={e => setF({ ...f, slot: e.target.value })}>
              <option value="morning">Morning (asubuhi)</option><option value="evening">Evening (jioni)</option>
            </select></label>
          <label className="pe-field"><span>Units left</span><NumberInput step="any" min="0" className="form-input" value={f.reading} onChange={e => setF({ ...f, reading: e.target.value })} /></label>
        </div>
        <p className="pl-help">Was {tableDate(row.read_on)} {row.slot === 'morning' ? 'morning' : 'evening'}: {units(Number(row.reading))}. The old one stays in the list as void.</p>
      </div>
    </Modal>
  );
}

function VoidModal({ row, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    setError(''); setBusy(true);
    const { error: err } = await supabase.rpc('void_power_reading', { p_id: row.id, p_reason: reason });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onDone();
  }
  return (
    <Modal title="Void reading" onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={busy || !reason.trim()} onClick={go}>Void</button></>}>
      <label className="pe-field"><span>Why?</span><input className="form-input" autoFocus value={reason} onChange={e => setReason(e.target.value)} /></label>
    </Modal>
  );
}

/* Ask for a LUKU top-up for a meter (081) */
function TopupModal({ meters, onClose, onSaved }) {
  const [f, setF] = useState({ meter_id: meters.length === 1 ? meters[0].id : '', amount: '', units: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setError('');
    if (!f.meter_id) { setError('Choose the meter.'); return; }
    if (!(num(f.amount) > 0)) { setError('Enter how much LUKU to buy.'); return; }
    setBusy(true);
    const { error: err } = await supabase.rpc('request_power_topup', { p: { meter_id: f.meter_id, amount: num(f.amount), units: num(f.units), note: f.note } });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }
  return (
    <Modal title="Request a LUKU top-up" onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={save}>Send for approval</button></>}>
      <div className="modal-form">
        <label className="pe-field"><span>Meter</span>
          <select className="form-input" autoFocus value={f.meter_id} onChange={e => setF({ ...f, meter_id: e.target.value })}>
            <option value="">Choose…</option>{meters.map(m => <option key={m.id} value={m.id}>{m.name}{m.meter_no ? ` · ${m.meter_no}` : ''}</option>)}
          </select></label>
        <div className="form-row">
          <label className="pe-field"><span>Amount (TZS)</span><NumberInput step="any" min="0" className="form-input" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></label>
          <label className="pe-field"><span>About how many units (optional)</span><NumberInput step="any" min="0" className="form-input" value={f.units} onChange={e => setF({ ...f, units: e.target.value })} /></label>
        </div>
        <label className="pe-field"><span>Note (optional)</span><input className="form-input" placeholder="e.g. units left this morning" value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></label>
      </div>
    </Modal>
  );
}

function TopupDecision({ q, decision, onClose, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    setError(''); setBusy(true);
    const { error: err } = await supabase.rpc('decide_purchase_request', { p_id: q.id, p_decision: decision, p_note: note || null });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onDone();
  }
  return (
    <Modal title={decision === 'approved' ? 'Approve the top-up' : 'Turn down the top-up'} onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={decision === 'approved' ? 'btn btn-primary' : 'btn btn-danger'} disabled={busy || (decision === 'rejected' && !note.trim())} onClick={go}>{decision === 'approved' ? 'Approve' : 'Turn down'}</button></>}>
      <label className="pe-field"><span>{decision === 'approved' ? 'Note (optional)' : 'Why?'}</span><input className="form-input" autoFocus value={note} onChange={e => setNote(e.target.value)} /></label>
    </Modal>
  );
}

/* The directors bought the token: record it — the meter is topped up and the expense made (081) */
export function BuyModal({ q, meterName, today, money, onClose, onSaved }) {
  const l = q.lines[0];
  const [f, setF] = useState({ units: l.quantity != null ? String(Number(l.quantity)) : '', amount: l.amount != null ? String(Number(l.amount)) : '', token_no: '', vat: '', ewura: '', rea: '', debt: '', ref: '',
    date: today, time: new Date().toTimeString().slice(0, 5) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setError('');
    if (!(num(f.units) > 0)) { setError('Enter the units bought.'); return; }
    if (!(num(f.amount) >= 0)) { setError('Enter what was paid.'); return; }
    setBusy(true);
    const { error: err } = await supabase.rpc('buy_power_topup', { p_request: q.id, p: { units: num(f.units), amount: num(f.amount), token_no: f.token_no,
      vat_amount: num(f.vat), ewura_levy: num(f.ewura), rea_levy: num(f.rea), debt_deducted: num(f.debt), receipt_ref: f.ref,
      loaded_at: new Date(`${f.date}T${f.time || '12:00'}`).toISOString() } });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }
  const field = (k, label, extra = {}) => <label className="pe-field"><span>{label}</span><NumberInput step="any" min="0" className="form-input" value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} {...extra} /></label>;
  // the LUKU message pasted in fills the fields; all stay editable
  const [pasted, setPasted] = useState('');
  const fromMessage = text => {
    setPasted(text);
    const r = parseLukuReceipt(text);
    if (!r) return;
    const v = x => (x == null ? undefined : String(x));
    setF(old => ({ ...old, ...Object.fromEntries(Object.entries({ units: v(r.units), amount: v(r.total), token_no: r.token ?? undefined, vat: v(r.vat), ewura: v(r.ewura),
      rea: v(r.rea), debt: v(r.debt), ref: r.ref ?? undefined, date: r.date && r.date <= today ? r.date : undefined, time: r.time ?? undefined }).filter(([, x]) => x !== undefined)) }));
  };
  return (
    <Modal title={`LUKU bought — ${meterName}`} onClose={onClose} size="lg"
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy} onClick={save}>Record and top up</button></>}>
      <div className="modal-form">
        <p className="pl-help">Asked {dateText(q.requested_on)}{l.amount != null ? ` · ${money(Number(l.amount))}` : ''}</p>
        <label className="pe-field"><span>Paste the LUKU message (optional — fills the form)</span>
          <textarea className="form-input" rows={3} placeholder="Malipo yamekamilika… TOKEN … KWH Cost … VAT … TOTAL TZS …" value={pasted} onChange={e => fromMessage(e.target.value)} /></label>
        <div className="form-row">{field('units', 'Units bought (kWh)', { autoFocus: true })}{field('amount', 'Paid (TZS)')}
          <label className="pe-field"><span>Token number</span><input className="form-input" value={f.token_no} onChange={e => setF({ ...f, token_no: e.target.value })} /></label></div>
        <div className="form-row">{field('vat', 'VAT')}{field('ewura', 'EWURA levy')}{field('rea', 'REA levy')}{field('debt', 'Old debt taken off')}</div>
        <div className="form-row">
          <label className="pe-field"><span>Bought on</span><DateInput className="form-input" max={today} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></label>
          <label className="pe-field"><span>At</span><input type="time" className="form-input" value={f.time} onChange={e => setF({ ...f, time: e.target.value })} /></label>
          <label className="pe-field"><span>Receipt / transaction ref.</span><input className="form-input" value={f.ref} onChange={e => setF({ ...f, ref: e.target.value })} /></label>
        </div>
      </div>
    </Modal>
  );
}

/*
 * A meter's settings, opened from its card (2026-11-11, the user): its name, LUKU number, retire or bring
 * back, and the machines it feeds — tick them. A meter can feed several machines; a machine is on one
 * meter only (taken ones show which meter has them). Batches and cement bags follow these machines.
 */
function MeterSettings({ meter, branchId, onClose, onChanged, onTopUp = null }) {
  const { organization, canAt } = useAuth();
  const canEdit = canAt('procurement.receive', branchId, null) || canAt('production.create', branchId, null) || canAt('products.manage', branchId, null);
  const [m, setM] = useState(meter);
  const [name, setName] = useState(meter.name);
  const [no, setNo] = useState(meter.meter_no ?? '');
  const [links, setLinks] = useState(null);
  const [machines, setMachines] = useState([]);
  const [meters, setMeters] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    const [mm, x, ms, me] = await Promise.all([
      supabase.from('power_meter_machines').select('meter_id, machine_id'),
      supabase.from('machines').select('id, name, status').eq('branch_id', branchId).order('name'),
      supabase.from('power_meters').select('id, name').eq('branch_id', branchId),
      supabase.from('power_meters').select('*').eq('id', meter.id).single(),
    ]);
    setLinks(mm.data || []); setMachines(x.data || []); setMeters(ms.data || []); if (me.data) setM(me.data);
  }
  useEffect(() => { load(); }, [meter.id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(q) {
    setError(''); setBusy(true);
    const { error: err } = await q;
    setBusy(false);
    if (err) { setError(err.code === '23505' ? 'That name is already used, or the machine is already on another meter.' : dbErrorMessage(err)); return false; }
    await load(); onChanged?.();
    return true;
  }
  const onThis = id => links?.some(l => l.meter_id === m.id && l.machine_id === id);
  const elsewhere = id => { const l = links?.find(k => k.machine_id === id && k.meter_id !== m.id); return l ? meters.find(x => x.id === l.meter_id)?.name ?? 'another meter' : null; };
  const toggle = (id, on) => run(on
    ? supabase.from('power_meter_machines').insert({ meter_id: m.id, machine_id: id, organization_id: organization?.id })
    : supabase.from('power_meter_machines').delete().eq('meter_id', m.id).eq('machine_id', id));
  const saveDetails = () => run(supabase.from('power_meters').update({ name: name.trim(), meter_no: no.trim() || null }).eq('id', m.id));
  const changed = name.trim() !== m.name || (no.trim() || null) !== (m.meter_no ?? null);
  return (
    <Modal title={`Meter · ${m.name}`} onClose={onClose}
      footer={<>{error && <span className="modal-footer-error" role="alert">{error}</span>}
        {canEdit && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(supabase.from('power_meters').update({ status: m.status === 'active' ? 'inactive' : 'active' }).eq('id', m.id))}>{m.status === 'active' ? 'Retire' : 'Bring back'}</button>}
        {canEdit && changed && <button type="button" className="btn btn-outline" disabled={busy || !name.trim()} onClick={saveDetails}>Save</button>}
        {/* a LUKU top-up for this meter, straight from here (2026-12-09, the user) */}
        {onTopUp && <button type="button" className="btn btn-primary" onClick={onTopUp}><Zap size={14} /> Top up</button>}
        <button type="button" className={onTopUp ? 'btn btn-outline' : 'btn btn-primary'} onClick={onClose}>Done</button></>}>
      <div className="modal-form">
        <div className="form-row">
          <label className="pe-field"><span>Name</span><input className="form-input" disabled={!canEdit} value={name} onChange={e => setName(e.target.value)} /></label>
          <label className="pe-field"><span>LUKU meter number</span><input className="form-input" disabled={!canEdit} value={no} placeholder="—" onChange={e => setNo(e.target.value)} /></label>
        </div>
        {m.status !== 'active' && <p className="pl-help text-warning">Retired — not read any more.</p>}
        <div>
          <h3 className="modal-section-title">Machines it feeds</h3>
          <p className="pl-help" style={{ marginTop: 0 }}>Its day use is charged to that day's batches on these machines. A machine can be on one meter only.</p>
          {links === null ? <span className="skeleton" /> : machines.length === 0 ? <p className="pl-help">No machines at this branch yet (Production ⚙).</p> : (
            <ul className="el-machines">
              {machines.filter(x => x.status === 'active' || onThis(x.id)).map(x => {
                const other = elsewhere(x.id);
                return (
                  <li key={x.id} className={other ? 'is-taken' : ''}>
                    <label><input type="checkbox" checked={!!onThis(x.id)} disabled={!canEdit || busy || !!other || m.status !== 'active'} onChange={e => toggle(x.id, e.target.checked)} /> {x.name}</label>
                    {other && <span className="pl-help">on {other}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
