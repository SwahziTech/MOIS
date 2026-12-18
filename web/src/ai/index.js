/*
 * MOIS AI — the app's ONE entry to the AI (2026-12-18, Google Gemini free tier behind the `ai` server function; names coded on the server).
 * Pages import only from 'src/ai'. The AI company, key and prompts live in supabase/functions/ai, so
 * refactoring pages never touches the AI, and changing the AI never touches pages.
 *
 *   aiStatus()                       → { ready, photos, teach, allowed, analysis }   (cached for the session)
 *   aiReadFile(file, kind, onStep)   → { rows, text, notes } | null   (photos + scanned PDFs; null = not for the AI)
 *   aiAsk(question, history)         → answer text
 *   aiReadCatalogue(url)             → { catalogue, read_at }   (reads the company catalogue link once, saves the summary)
 *   aiDailyReport({branch_id, day, sent})   → { report, differences }   (figures read on the server as you)
 */
import { supabase } from '../lib/supabase';

async function call(body) {
  const { data, error } = await supabase.functions.invoke('ai', { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch { /* keep message */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

let statusOnce = null;
export function aiStatus() {
  if (!statusOnce) statusOnce = call({ job: 'status' }).catch(() => ({ ready: false, allowed: false, analysis: false }));
  return statusOnce;
}

// ---------- pictures → small JPEGs the AI can read ----------
const isPicture = f => /^image\//.test(f.type || '') || /\.(jpe?g|png|webp|bmp|heic)$/i.test(f.name || '');
const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');

function canvasToJpeg(c, max = 2000) {
  const k = Math.min(1, max / Math.max(c.width, c.height));
  const out = document.createElement('canvas'); out.width = Math.round(c.width * k); out.height = Math.round(c.height * k);
  out.getContext('2d').drawImage(c, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.85);
}

async function pictureToJpeg(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  return canvasToJpeg(c);
}

// a PDF with typed text is read for free in the browser (lib/fileRead); only scans go to the AI
async function scannedPdfPages(file) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  let typed = 0;
  for (let p = 1; p <= pdf.numPages; p++) {
    const { items } = await (await pdf.getPage(p)).getTextContent();
    typed += items.map(i => i.str || '').join('').replace(/\s/g, '').length;
  }
  if (typed >= 40 * pdf.numPages) return null;   // typed — not for the AI
  const pages = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 6); p++) {
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(3, 2000 / Math.max(base.width, base.height)) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    pages.push(canvasToJpeg(c));
  }
  return pages;
}

/** Reads a photo or scanned PDF with the AI. Returns null when the file isn't one (or the AI isn't open). */
export async function aiReadFile(file, kind, onStep) {
  if (!isPicture(file) && !isPdf(file)) return null;
  const st = await aiStatus();
  if (!st.ready || !st.allowed || !st.photos) return null;   // photo reading can be switched off on the server (AI_PHOTOS = off)
  const images = isPicture(file) ? [await pictureToJpeg(file)] : await scannedPdfPages(file);
  if (!images) return null;
  onStep?.(`AI reading ${images.length} page${images.length === 1 ? '' : 's'}`);
  const r = await call({ job: 'read_page', kind, images });
  const rows = [r.headings ?? [], ...(r.rows ?? [])].filter(x => x.length);
  const unclear = r.unclear_rows?.length ? `Row${r.unclear_rows.length === 1 ? '' : 's'} ${r.unclear_rows.join(', ')} hard to read — check against the picture.` : '';
  return { rows, text: r.text || rows.map(x => x.join(' ')).join('\n'), notes: [unclear, r.notes].filter(Boolean).join(' '), ai: true };
}

export async function aiAsk(question, history = []) {
  const r = await call({ job: 'ask', question, history });
  return r.answer;
}

export async function aiReadCatalogue(url) {
  return call({ job: 'catalogue', url });
}

export async function aiDailyReport({ branch_id, day, sent }) {
  return call({ job: 'daily_report', branch_id, day, sent });
}
