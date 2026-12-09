/*
 * A date written once (2026-12-09, the user: "throughout the app do not repeat same date twice, just write one and
 * others will use the same date"). In any table with a Date column, a row whose date is the same as the row above
 * shows it blank (class date-repeat — the text stays for copying and searching). Rows with no date (totals) don't
 * break the run. A date cell being typed in (an input) is left alone. Lists shown as cards on a phone keep the date
 * on every card (styles/index.css). A table can opt out with data-date-once="off".
 */
const dateCol = t => {
  for (const tr of t.querySelectorAll('thead tr')) {
    let i = 0;
    for (const th of tr.children) {
      if (/^\s*date\s*$/i.test(th.textContent || '')) return i;
      i += th.colSpan || 1;
    }
  }
  return -1;
};

const cellAt = (tr, col) => {
  let i = 0;
  for (const td of tr.children) {
    if (i === col) return td;
    i += td.colSpan || 1;
    if (i > col) return null;
  }
  return null;
};

export function installDateOnce() {
  let queued = false;
  const run = () => {
    queued = false;
    for (const t of document.querySelectorAll('table')) {
      if (t.dataset.dateOnce === 'off') continue;
      const col = dateCol(t);
      if (col < 0 || t.querySelector('tbody td[rowspan]')) continue;
      let prev = '';
      for (const tr of t.querySelectorAll('tbody tr')) {
        const td = cellAt(tr, col);
        if (!td) continue;
        if (td.querySelector('input, select, textarea')) { td.classList.remove('date-repeat'); prev = ''; continue; }
        const text = (td.textContent || '').trim();
        const repeat = !!text && text === prev;
        if (td.classList.contains('date-repeat') !== repeat) td.classList.toggle('date-repeat', repeat);
        if (text) prev = text;
      }
    }
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };
  new MutationObserver(queue).observe(document.body, { childList: true, subtree: true, characterData: true });
  queue();
}
