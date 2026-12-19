import { tableDate, tableDateTime } from '../../lib/format';

/*
 * Where a weekly cash request is (169, 2026-12-19): Submitted (secretary) → Posted (branch
 * manager) → Approved → Paid (directors). `full` names each step with who and when; without it,
 * a small bar for the list. A request the branch manager posts directly has no Submitted step.
 */
const FLOW = ['submitted', 'with_directors', 'approved', 'paid'];

export default function CashProgress({ request: r, people = {}, full = false }) {
  const at = FLOW.indexOf(r.status);
  if (at < 0) return null;
  const steps = [
    { label: 'Submitted', by: r.submitted_by, when: r.submitted_at && tableDateTime(r.submitted_at) },
    { label: 'Posted', by: r.sent_by, when: r.sent_at && tableDateTime(r.sent_at) },
    { label: 'Approved', by: r.decided_by, when: r.decided_at && tableDateTime(r.decided_at) },
    { label: 'Paid', by: r.paid_by, when: r.paid_on && tableDate(r.paid_on) },
  ].map((s, i) => ({ ...s, done: i <= at })).filter((s, i) => i > 0 || r.submitted_at);
  if (!full) return (
    <span className="cp-bar" title={steps.map(s => `${s.label}: ${s.done ? s.when || 'done' : 'not yet'}`).join('\n')}
      aria-label={`${steps.filter(s => s.done).length} of ${steps.length} steps done`}>
      {steps.map(s => <i key={s.label} className={s.done ? 'is-done' : ''} />)}
    </span>
  );
  return (
    <ol className="cp-steps" aria-label="Progress">
      {steps.map(s => (
        <li key={s.label} className={s.done ? 'is-done' : ''}>
          <strong>{s.label}</strong>
          {s.done && <span className="pl-help">{[people[s.by], s.when].filter(Boolean).join(' · ')}</span>}
        </li>
      ))}
    </ol>
  );
}
