// daily_report: writes the day's report from what MOIS recorded, and (optionally) explains how a report sent
// on WhatsApp differs (2026-12-18). The day's figures are read here with the asker's OWN sign-in (their read
// rules apply). The model writes words; it never changes figures.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import { askForJson, type Usage } from '../provider.ts';
import { Coder, CODE_NOTE } from '../coding.ts';
import { teachNotes } from '../notes.ts';

/** The branch's day as recorded: production, sales, payments, expenses — names, not ids. */
async function dayFacts(db: SupabaseClient, branchId: string, day: string, coder: Coder) {
  const [prod, sales, pays, exps, products, colors, accounts, cats] = await Promise.all([
    db.from('production_batches').select('cement_bags, status, outputs:production_batch_outputs(product_id, color_id, pieces_cast, pieces_passed)').eq('branch_id', branchId).eq('batch_date', day).neq('status', 'void'),
    db.from('sales').select('sale_no, stage, walk_in_name, customer:customers(name), total, lines:sale_lines(product_id, color_id, item_name, quantity, price, total)').eq('branch_id', branchId).eq('sale_date', day).in('stage', ['order', 'invoice']),
    db.from('sale_payments').select('amount, account_id, sale:sales!inner(branch_id)').eq('sale.branch_id', branchId).eq('paid_on', day),
    db.from('expenses').select('description, amount, category_id, status').eq('branch_id', branchId).eq('expense_date', day).neq('status', 'void'),
    db.from('products').select('id, canonical_name'),
    db.from('color_palette').select('id, name'),
    db.from('payment_accounts').select('id, name'),
    db.from('expense_categories').select('id, name'),
  ]);
  for (const r of [prod, sales, pays, exps]) if (r.error) throw new Error(r.error.message);
  const name = (rows: Record<string, unknown>[] | null, id: string | null, field: string): string =>
    String((rows ?? []).find(x => x.id === id)?.[field] ?? '');
  const P = (id: string | null) => name(products.data, id, 'canonical_name');
  const C = (id: string | null) => name(colors.data, id, 'name');
  return {
    // deno-lint-ignore no-explicit-any
    production: (prod.data ?? []).map((b: any) => ({ cement_bags: b.cement_bags, status: b.status,
      // deno-lint-ignore no-explicit-any
      outputs: (b.outputs ?? []).map((o: any) => ({ product: P(o.product_id), colour: C(o.color_id), pieces: o.pieces_cast, passed: o.pieces_passed })) })),
    // deno-lint-ignore no-explicit-any
    sales: (sales.data ?? []).map((x: any) => ({ no: x.sale_no, customer: x.customer?.name || x.walk_in_name ? coder.code(x.customer?.name || x.walk_in_name, 'CUST') : 'Walk-in', total: x.total,
      // deno-lint-ignore no-explicit-any
      lines: (x.lines ?? []).map((l: any) => ({ item: l.item_name || P(l.product_id), colour: C(l.color_id), qty: l.quantity, price: l.price, total: l.total })) })),
    // deno-lint-ignore no-explicit-any
    payments_by_account: Object.entries((pays.data ?? []).reduce((t: Record<string, number>, p: any) => { const k = name(accounts.data, p.account_id, 'name') || 'Other'; t[k] = (t[k] ?? 0) + Number(p.amount); return t; }, {})),
    // deno-lint-ignore no-explicit-any
    expenses: (exps.data ?? []).map((e: any) => ({ what: e.description, category: name(cats.data, e.category_id, 'name'), amount: e.amount })),
  };
}

const SYSTEM = `You write the daily report for a concrete products factory branch in Tanzania, from the figures MOIS recorded.
Style: like the branch's WhatsApp report — short lines, Swahili headings with English product names, e.g.
"RIPOTI YA <BRANCH> TAREHE dd/mm/yyyy", "UZALISHAJI" (production: product — pieces, cement bags, leftovers/mabaki),
"MAUZO" (sales: item — quantity — amount, then total and how it was paid), "MATUMIZI" (expenses), "STOO" (stock notes).
Use only the figures given; never invent one. Money as "Tsh 1,250,000". Leave out a section that has no figures.
If a sent report is given, list each real difference between it and MOIS in "differences" (what the report says, what MOIS has,
and the likely reason in a few words, e.g. "not yet recorded in MOIS", "different product name", "typing slip"). Ignore wording-only differences.
${CODE_NOTE}`;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['report', 'differences'],
  properties: {
    report: { type: 'string' },
    differences: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['item', 'report', 'mois', 'reason'],
        properties: { item: { type: 'string' }, report: { type: 'string' }, mois: { type: 'string' }, reason: { type: 'string' } },
      },
    },
  },
};

export type ReportResult = { report: string; differences: { item: string; report: string; mois: string; reason: string }[] };

export async function dailyReport(p: { branchId: string; branch: string; day: string; sent?: string }, db: SupabaseClient): Promise<{ result: ReportResult; usage: Usage }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.day)) throw new Error('Pick a day.');
  if (!p.branchId) throw new Error('Pick a branch.');
  const coder = new Coder();
  await coder.learn(db);
  const notes = await teachNotes(db, coder, [{ id: p.branchId, name: p.branch }], p.branchId);
  const facts = JSON.stringify(await dayFacts(db, p.branchId, p.day, coder));
  if (facts.length > 120000) throw new Error('Too many figures for one day.');
  const text = `Branch: ${p.branch}\nDay: ${p.day}\nMOIS figures (JSON):\n${facts}` + (p.sent?.trim() ? `\n\nReport sent on WhatsApp:\n${coder.text(p.sent.slice(0, 20000))}` : '');
  const { data, usage } = await askForJson<ReportResult>({ system: SYSTEM + notes, parts: [{ type: 'text', text }], schemaName: 'daily_report', schema: SCHEMA, effort: 'low' });
  return { result: coder.restore(data), usage };
}
