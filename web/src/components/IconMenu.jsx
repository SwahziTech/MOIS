import { useEffect, useRef, useState } from 'react';
import IconAction from './IconAction';

/*
 * An icon at the end of a table row that opens a short list (2026-12-19, the
 * user): "More", or one thing there are several of. A single item with
 * `direct` is done at once, with no list.
 * items: [{ key, label, run, danger? }]
 */
export default function IconMenu({ label, icon, items, direct = false }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = e => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [open]);
  if (!items.length) return null;
  if (direct && items.length === 1) return <IconAction label={label} icon={icon} onClick={items[0].run} />;
  return (
    <span className={`ra-menu${open ? ' is-open' : ''}`} ref={box}>
      <IconAction label={label} icon={icon} onClick={() => setOpen(o => !o)} />
      {open && (
        <span className="ra-list" role="menu">
          {items.map(x => <button key={x.key} type="button" role="menuitem" className={x.danger ? 'is-danger' : ''} onClick={() => { setOpen(false); x.run(); }}>{x.label}</button>)}
        </span>
      )}
    </span>
  );
}
