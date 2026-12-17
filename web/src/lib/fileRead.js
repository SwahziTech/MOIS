/*
 * Reading uploaded files into rows (2026-12-17, the user: "MOIS should read almost all document types").
 * Excel / CSV, Word (.docx) and PDFs typed on a computer are read here, without AI: each gives rows of
 * cells (a table) and its plain text. Photos and scans are read by the free in-browser reader (clear print best).
 * The libraries load only when such a file is picked.
 */

const ext = f => (f.name.split('.').pop() || '').toLowerCase();
const isPicture = f => /^image\//.test(f.type || '') || ['jpg', 'jpeg', 'png', 'webp', 'bmp'].includes(ext(f));
export const canRead = f => isPicture(f) || ['xlsx', 'csv', 'docx', 'pdf'].includes(ext(f))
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

// words with a place on the page → rows of cells. parts: { x, end, y (down the page), h, s }. Words on the same
// height make a line; a wide gap starts a new cell; cells are put under the heading columns (the line with most
// cells), so a blank cell (a date written once) doesn't slide the row left
function wordsToRows(parts, { yTol = 3, gap = 8 } = {}) {
  const byLine = [];
  for (const pt of [...parts].sort((p, q) => p.y - q.y)) {
    const tol = pt.h ? Math.max(yTol, pt.h * 0.5) : yTol;
    let line = byLine.find(l => Math.abs(l.y - pt.y) < tol);
    if (!line) { line = { y: pt.y, parts: [] }; byLine.push(line); }
    line.parts.push(pt);
  }
  byLine.sort((p, q) => p.y - q.y);
  const cellLines = byLine.map(l => {
    l.parts.sort((p, q) => p.x - q.x);
    const g = Math.max(gap, ...l.parts.map(p => (p.h || 0) * 1.2));
    const cells = []; let cur = null;
    for (const pt of l.parts) {
      if (cur && pt.x - cur.end <= g) { cur.s += (pt.x - cur.end > 1 ? ' ' : '') + pt.s; cur.end = pt.end; }
      else { cur = { x: pt.x, end: pt.end, s: pt.s }; cells.push(cur); }
    }
    return cells;
  });
  const widest = cellLines.reduce((w, c) => (c.length > w.length ? c : w), []);
  const starts = widest.map(c => c.x);
  const rows = []; const lines = [];
  for (const cells of cellLines) {
    let row;
    if (starts.length >= 3 && cells.length <= starts.length) {
      row = Array(starts.length).fill('');
      for (const c of cells) {
        let best = 0; let d = Infinity;
        starts.forEach((x, i) => { const next = starts[i + 1] ?? Infinity; const dd = c.x >= x - 4 && c.x < next - 4 ? 0 : Math.min(Math.abs(c.x - x), Math.abs(c.end - (next - 6))); if (dd < d) { d = dd; best = i; } });
        row[best] = clean(row[best] ? `${row[best]} ${c.s}` : c.s);
      }
    } else row = cells.map(c => clean(c.s));
    rows.push(row);
    lines.push(cells.map(c => c.s).join(' '));
  }
  return { rows, lines };
}

async function pdfLib() {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  return pdfjs;
}

async function readPdf(file, onStep) {
  const pdfjs = await pdfLib();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const rows = []; const lines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const { items } = await (await pdf.getPage(p)).getTextContent();
    const parts = items.filter(it => it.str?.trim()).map(it => ({ x: it.transform[4], end: it.transform[4] + (it.width || 0), y: -it.transform[5], s: it.str }));
    const r = wordsToRows(parts); rows.push(...r.rows); lines.push(...r.lines);
  }
  // typed text: a real typed page has plenty; a scan holds at most a stamp like 'CamScanner'
  if (lines.join('').replace(/\s/g, '').length >= 40 * pdf.numPages) return { rows, text: lines.join('\n') };
  // a scan: no typed text in it — draw each page and read it like a photo
  const out = { rows: [], text: '' };
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: Math.min(3, 2400 / Math.max(page.getViewport({ scale: 1 }).width, page.getViewport({ scale: 1 }).height)) });
    const canvas = document.createElement('canvas'); canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    onStep?.(`page ${p} of ${pdf.numPages}`);
    const r = await readPicture(canvas);
    if (r.weak) out.weak = true;
    out.rows.push(...r.rows); out.text += (out.text ? '\n' : '') + r.text;
  }
  return out;
}

/*
 * Photos and scans (2026-12-17, the user chose the free reader that runs in the browser: the picture never leaves
 * the computer; only the reader's English word list is fetched once). Good on clear print, weak on handwriting —
 * whatever it reads fills the form as drafts to check. A page photographed sideways is turned until it reads best.
 */
let ocrWorker = null;
async function ocr() {
  if (!ocrWorker) { const { createWorker } = await import('tesseract.js'); ocrWorker = await createWorker('eng'); }
  return ocrWorker;
}
function turned(src, deg) {
  const w = src.width; const h = src.height; const c = document.createElement('canvas');
  c.width = deg % 180 ? h : w; c.height = deg % 180 ? w : h;
  const g = c.getContext('2d'); g.translate(c.width / 2, c.height / 2); g.rotate(deg * Math.PI / 180); g.drawImage(src, -w / 2, -h / 2);
  return c;
}
async function toCanvas(src) {
  if (src instanceof HTMLCanvasElement) return src;
  const bmp = await createImageBitmap(src);
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
async function readPicture(src) {
  const w = await ocr(); const base = await toCanvas(src);
  let best = null;
  for (const deg of [0, 90, 270, 180]) {
    const { data } = await w.recognize(deg ? turned(base, deg) : base, {}, { blocks: true, text: true });
    const words = (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words))).filter(x => x.text.trim() && x.confidence > 30);
    // the right way up gives clear words (3+ letters or figures, read with confidence), not just a high average
    const clear = words.filter(x => x.confidence >= 70 && /[a-z0-9]{3,}/i.test(x.text));
    const score = clear.reduce((t, x) => t + x.confidence, 0);
    if (!best || score > best.score) best = { score, words, clear: clear.length, all: words.length };
    if (clear.length >= 25 && clear.length >= words.length * 0.6) break;   // reads well this way up
  }
  const parts = best.words.map(x => ({ x: x.bbox.x0, end: x.bbox.x1, y: (x.bbox.y0 + x.bbox.y1) / 2, h: x.bbox.y1 - x.bbox.y0, s: x.text }));
  const r = wordsToRows(parts, { yTol: 6, gap: 14 });
  // too few clear words (handwriting, blur): nothing is filled — junk rows are worse than typing
  const weak = best.all < 5 || best.clear < best.all * 0.5;
  return weak ? { rows: [], text: '', weak: true } : { rows: r.rows, text: r.lines.join('\n') };
}

/** { rows: string[][], text } from a file; null when nothing could be read. onStep(label) reports slow reading */
export async function readFileRows(file, onStep) {
  const e = ext(file);
  if (e === 'xlsx' || /spreadsheetml/.test(file.type)) { const rows = await readExcel(file); return { rows, text: rows.map(r => r.join(' ')).join('\n') }; }
  if (e === 'csv' || file.type === 'text/csv') { const t = await file.text(); const rows = readCsv(t); return { rows, text: rows.map(r => r.join(' ')).join('\n') }; }
  if (e === 'docx' || /wordprocessingml/.test(file.type)) return readWord(file);
  if (e === 'pdf' || file.type === 'application/pdf') {
    const r = await readPdf(file, onStep);
    return r.text.trim() ? r : (r.weak ? { weak: true, rows: [], text: '' } : null);
  }
  if (isPicture(file)) { onStep?.('photo'); const r = await readPicture(file); return r.text.trim() || r.weak ? r : null; }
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
