/*
 * Reading uploaded files into rows (2026-12-17, the user: "MOIS should read almost all document types").
 * Excel / CSV, Word (.docx) and PDFs typed on a computer are read here, without AI: each gives rows of
 * cells (a table) and its plain text. Photos, scans and handwriting wait for the AI reader.
 * The libraries load only when such a file is picked.
 */

const ext = f => (f.name.split('.').pop() || '').toLowerCase();
export const canRead = f => ['xlsx', 'csv', 'docx', 'pdf'].includes(ext(f))
  || /spreadsheetml|text\/csv|wordprocessingml|application\/pdf/.test(f.type || '');

const iso = d => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

async function readExcel(file) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const rows = [];
  wb.eachSheet(ws => {
    ws.eachRow({ includeEmpty: false }, row => {
      const cells = [];
      row.eachCell({ includeEmpty: true }, (c, i) => {
        const v = c.value;
        cells[i - 1] = v instanceof Date ? iso(v) : clean(v && typeof v === 'object' ? (v.result ?? v.text ?? (v.richText ? v.richText.map(t => t.text).join('') : c.text)) : v);
      });
      rows.push(Array.from(cells, x => x ?? ''));
    });
  });
  return rows;
}

function readCsv(text) {
  const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  return text.split(/\r?\n/).filter(l => l.trim()).map(line => {
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (ch === sep && !q) { out.push(clean(cur)); cur = ''; }
      else cur += ch;
    }
    out.push(clean(cur));
    return out;
  });
}

async function readWord(file) {
  const mammoth = (await import('mammoth/mammoth.browser')).default;
  const buf = await file.arrayBuffer();
  const [{ value: html }, { value: text }] = await Promise.all([mammoth.convertToHtml({ arrayBuffer: buf }), mammoth.extractRawText({ arrayBuffer: buf })]);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows = [...doc.querySelectorAll('tr')].map(tr => [...tr.querySelectorAll('td, th')].map(td => clean(td.textContent)));
  // no table: each line of text is a row, cells split on tabs or wide gaps
  return { rows: rows.length ? rows : text.split(/\r?\n/).filter(l => l.trim()).map(l => l.split(/\t| {2,}/).map(clean)), text };
}

async function readPdf(file) {
  const pdfjs = await import('pdfjs-dist');
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const rows = []; const lines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const { items } = await page.getTextContent();
    // group the words by their line (same height on the page), left to right
    const byLine = [];
    for (const it of items) {
      if (!it.str?.trim()) continue;
      const y = it.transform[5]; const x = it.transform[4];
      let line = byLine.find(l => Math.abs(l.y - y) < 3);
      if (!line) { line = { y, parts: [] }; byLine.push(line); }
      line.parts.push({ x, end: x + (it.width || 0), s: it.str });
    }
    byLine.sort((a, b) => b.y - a.y);
    // each line's cells: words with a wide gap between them start a new cell
    const cellLines = byLine.map(l => {
      l.parts.sort((a, b) => a.x - b.x);
      const cells = []; let cur = null;
      for (const pt of l.parts) {
        if (cur && pt.x - cur.end <= 8) { cur.s += (pt.x - cur.end > 1 ? ' ' : '') + pt.s; cur.end = pt.end; }
        else { cur = { x: pt.x, end: pt.end, s: pt.s }; cells.push(cur); }
      }
      return cells;
    });
    // columns from the line with most cells (usually the headings): a blank cell keeps its place, so a date
    // written once doesn't slide the row left (2026-12-17)
    const widest = cellLines.reduce((w, c) => (c.length > w.length ? c : w), []);
    const starts = widest.map(c => c.x);
    for (const cells of cellLines) {
      let row;
      if (starts.length >= 3 && cells.length <= starts.length) {
        row = Array(starts.length).fill('');
        for (const c of cells) {
          // the column whose heading starts nearest this cell (left edges, or overlap for right-aligned figures)
          let best = 0; let d = Infinity;
          starts.forEach((x, i) => { const next = starts[i + 1] ?? Infinity; const dd = c.x >= x - 4 && c.x < next - 4 ? 0 : Math.min(Math.abs(c.x - x), Math.abs(c.end - (next - 6))); if (dd < d) { d = dd; best = i; } });
          row[best] = clean(row[best] ? `${row[best]} ${c.s}` : c.s);
        }
      } else row = cells.map(c => clean(c.s));
      rows.push(row);
      lines.push(cells.map(c => c.s).join(' '));
    }
  }
  return { rows, text: lines.join('\n') };
}

/** { rows: string[][], text } from a file MOIS can read; null for photos and scans */
export async function readFileRows(file) {
  const e = ext(file);
  if (e === 'xlsx' || /spreadsheetml/.test(file.type)) { const rows = await readExcel(file); return { rows, text: rows.map(r => r.join(' ')).join('\n') }; }
  if (e === 'csv' || file.type === 'text/csv') { const t = await file.text(); const rows = readCsv(t); return { rows, text: rows.map(r => r.join(' ')).join('\n') }; }
  if (e === 'docx' || /wordprocessingml/.test(file.type)) return readWord(file);
  if (e === 'pdf' || file.type === 'application/pdf') {
    const r = await readPdf(file);
    return r.text.trim() ? r : null;   // a scanned PDF has no text to read
  }
  return null;
}

/*
 * The table's heading row: the first of the top rows naming at least two of the fields. `fields` maps a
 * field to words its heading may use (English and Swahili). Returns { at, col: { field: index } } or null.
 */
export function findColumns(rows, fields) {
  const norm = s => clean(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const col = {};
    rows[i].forEach((cell, j) => {
      const c = norm(cell);
      if (!c) return;
      for (const [f, names] of Object.entries(fields)) {
        if (col[f] != null) continue;
        if (names.some(n => c === n || c.startsWith(`${n} `) || c.endsWith(` ${n}`) || c.includes(` ${n} `))) { col[f] = j; break; }
      }
    });
    if (Object.keys(col).length >= 2) return { at: i, col };
  }
  return null;
}

/** A date in a cell: 2026-11-05, 05/11/2026, 5.11.26, 5-11-2026 → 'YYYY-MM-DD' (day first), else '' */
export function cellDate(v) {
  const s = clean(v);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return '';
}

/** A number in a cell: "1,250", "Tsh 10,000", "8 000" → 1250 / 10000 / 8000, else '' */
export function cellNumber(v) {
  const s = clean(v).replace(/tsh|tzs|\/=|=/gi, '').replace(/[\s,]/g, '');
  const m = s.match(/-?\d+(\.\d+)?/);
  return m ? String(Number(m[0])) : '';
}
