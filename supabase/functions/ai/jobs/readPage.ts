// read_page: a photo / scan of a sheet → its table, copied faithfully (2026-12-18).
// The app's existing grids turn the table into drafts (same path as an Excel file), so the AI only copies —
// it never decides products, prices or accounts. The user checks every row before saving.
import { askForJson, type Part, type Usage } from '../provider.ts';

const KINDS: Record<string, string> = {
  sales: 'a daily sales sheet (one row a sale line: date, customer, item, quantity, price, amounts per payment account)',
  past_sales: 'a sales book / sales sheet covering past days',
  stock_count: 'a stock count sheet (store, item, colour, quantity counted)',
  production: 'a production report (often a WhatsApp-style daily report: products made, pieces, cement bags, leftovers, team)',
};

const SYSTEM = `You copy business sheets from photos for MOIS, a business management app used in Tanzania.
Sheets are often handwritten, photographed sideways or at an angle, in English and Swahili.
Rules:
- Copy exactly what is written. Never invent, guess or correct figures. If a cell can't be read, leave it "" and add the row number to "unclear_rows".
- "headings": the sheet's column headings as written (e.g. DATE, ITEM, QTY, CRDB, M-PESA). Use them as printed, in order.
- "rows": one array per written row, cells in the same order as the headings. Skip empty ruled rows.
- Ditto marks (", —, -11-, -u-, 〃, "do") mean "same as the row above": write the value from the row above instead.
- Numbers: digits only, no thousands separators or currency (1,260,000 → 1260000). Keep a decimal point only if written.
- Dates: write as written but complete, day first (16/12/26 → 16/12/2026). A month written at the top applies to rows without one.
- Totals rows (TOTAL, JUMLA) are copied as rows too; the app skips them.
- "text": for a production report or any free text, the full text as written, line by line; otherwise "".
- "notes": anything the user should check (a crossed-out figure, a figure written over another), short, or "".`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headings', 'rows', 'text', 'unclear_rows', 'notes'],
  properties: {
    headings: { type: 'array', items: { type: 'string' } },
    rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    text: { type: 'string' },
    unclear_rows: { type: 'array', items: { type: 'integer' } },
    notes: { type: 'string' },
  },
};

export type PageResult = { headings: string[]; rows: string[][]; text: string; unclear_rows: number[]; notes: string };

export async function readPage(p: { kind: string; images: string[] }): Promise<{ result: PageResult; usage: Usage }> {
  const images = (p.images ?? []).filter(s => typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(s));
  if (!images.length) throw new Error('No page picture was sent.');
  if (images.length > 6) throw new Error('At most 6 pages at a time.');
  const parts: Part[] = [
    { type: 'text', text: `This is ${KINDS[p.kind] ?? 'a business sheet'}. ${images.length > 1 ? `${images.length} pages, in order — copy them as one table.` : ''}` },
    ...images.map(dataUrl => ({ type: 'image' as const, dataUrl })),
  ];
  const { data, usage } = await askForJson<PageResult>({ system: SYSTEM, parts, schemaName: 'sheet', schema: SCHEMA, effort: 'medium' });
  return { result: data, usage };
}
