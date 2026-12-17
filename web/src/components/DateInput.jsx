import { useRef, useState } from 'react';
import { Calendar } from 'lucide-react';

/*
 * The MOIS date box (2026-12-17, the user: dates are date/month/year everywhere — the browser's own date box
 * showed 2026-12-10). Shows and takes "10/12/2026"; the calendar button opens the browser's picker. Gives and
 * takes the value as 'YYYY-MM-DD', the same as <input type="date">, so pages don't change: onChange gets an
 * event-like { target: { value } }.
 */
const show = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? `${v.slice(8)}/${v.slice(5, 7)}/${v.slice(0, 4)}` : '');
function parse(t) {
  const s = String(t).trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  return null;   // not a whole date yet
}
function valid(y, mo, d) {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export default function DateInput({ value, onChange, min, max, className = 'form-input', disabled, required, style, ...rest }) {
  // while typing the box keeps what was typed; otherwise it shows the value
  const [typed, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const text = typing ? typed : show(value);
  const picker = useRef(null);
  const emit = v => onChange?.({ target: { value: v }, currentTarget: { value: v } });
  const out = parse(text);
  const outside = out && ((min && out < min) || (max && out > max));
  return (
    <span className="date-input" style={style}>
      <input {...rest} type="text" inputMode="numeric" autoComplete="off" placeholder="dd/mm/yyyy" disabled={disabled} required={required}
        className={`${className}${text && (out === null || outside) ? ' is-invalid' : ''}`} value={text}
        title={rest.title || (outside ? `From ${show(min) || '…'} to ${show(max) || '…'}` : undefined)}
        onFocus={() => { setText(show(value)); setTyping(true); }}
        onBlur={() => setTyping(false)}
        onChange={e => { const t = e.target.value; setText(t); const v = parse(t); if (v !== null) emit(v); }} />
      <button type="button" className="date-input-btn" tabIndex={-1} aria-label="Open calendar" disabled={disabled}
        onClick={() => { const p = picker.current; if (!p) return; try { p.showPicker(); } catch { p.focus(); p.click(); } }}>
        <Calendar size={14} aria-hidden="true" />
      </button>
      <input ref={picker} type="date" className="date-input-native" tabIndex={-1} aria-hidden="true" value={value || ''} min={min} max={max}
        onChange={e => { setTyping(false); emit(e.target.value); }} />
    </span>
  );
}
