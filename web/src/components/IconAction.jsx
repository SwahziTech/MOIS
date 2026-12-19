/*
 * An icon button at the end of a table row, with its one word in a dark label
 * on hover (2026-12-19, the user). For the computer: a phone has no hover.
 */
export default function IconAction({ label, icon: Icon, onClick }) {
  return <button type="button" className="icon-btn ra-icon" aria-label={label} data-tip={label} onClick={onClick}><Icon size={16} /></button>;
}
