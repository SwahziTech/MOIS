// ask: a question answered from the company's data (2026-12-18).
// Read-only. The tools query with the ASKER's own sign-in, so the database's read rules (RLS) decide what
// they can see — a branch manager's question never reaches another branch or company. Sums and counts are
// worked out here in code, not by the model.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import { askWithTools, type Tool, type Usage } from '../provider.ts';
import { Coder, CODED, CODE_NOTE } from '../coding.ts';

// tables (and columns) the AI may read — no staff pay, no supplier bank details
const TABLES: Record<string, string[]> = {
  branches: ['id', 'name', 'location', 'status', 'vat_rate'],
  warehouses: ['id', 'branch_id', 'name', 'type', 'status'],
  products: ['id', 'category_id', 'canonical_name', 'size_cm', 'pcs_per_sqm', 'wastani_per_bag', 'status', 'unit_id'],
  product_categories: ['id', 'name', 'parent_category_id', 'status'],
  color_palette: ['id', 'name'],
  units: ['id', 'name', 'symbol'],
  materials: ['id', 'name', 'category_id', 'branch_id', 'stock_unit_id', 'reorder_level', 'status'],
  customers: ['id', 'name', 'phone', 'branch_id', 'status', 'payment_days', 'created_at'],
  sales: ['id', 'branch_id', 'sale_no', 'stage', 'customer_id', 'walk_in_name', 'sale_date', 'ordered_on', 'invoiced_on', 'subtotal', 'vat', 'total', 'due_date', 'waiting_for'],
  sale_lines: ['id', 'sale_id', 'product_id', 'color_id', 'quantity', 'list_price', 'price', 'vat_rate', 'amount', 'vat', 'total', 'item_name'],
  sale_payments: ['id', 'sale_id', 'paid_on', 'amount', 'method', 'account_id'],
  sale_balances: ['sale_id', 'branch_id', 'customer_id', 'stage', 'total', 'paid', 'balance'],
  sale_deliveries: ['id', 'sale_id', 'kind', 'delivered_on', 'warehouse_id', 'value', 'cost', 'status'],
  payment_accounts: ['id', 'branch_id', 'name', 'kind', 'status'],
  stock_balances: ['branch_id', 'warehouse_id', 'material_id', 'product_id', 'color_id', 'stock_unit_id', 'quantity', 'last_movement_date'],
  production_batches: ['id', 'branch_id', 'batch_date', 'product_id', 'color_id', 'cement_bags', 'pieces_cast', 'curing_until', 'status', 'released_on', 'material_cost', 'team_id'],
  production_batch_outputs: ['id', 'batch_id', 'product_id', 'color_id', 'pieces_cast', 'pieces_passed', 'yield_per_bag', 'cost_per_piece', 'cost_per_sqm'],
  production_orders: ['id', 'branch_id', 'order_no', 'due_date', 'status', 'sale_id'],
  expenses: ['id', 'branch_id', 'expense_date', 'category_id', 'description', 'quantity', 'unit_price', 'amount', 'amount_paid', 'status', 'machine_id'],
  expense_categories: ['id', 'name', 'in_production_cost'],
  purchases: ['id', 'branch_id', 'supplier_id', 'purchase_date', 'transport_charge', 'vat_amount', 'amount_paid', 'status', 'warehouse_id'],
  purchase_lines: ['id', 'purchase_id', 'item_id', 'unit_price', 'line_amount'],
  suppliers: ['id', 'name', 'status'],
  cash_movements: ['branch_id', 'account_id', 'day', 'direction', 'amount', 'kind'],
};

const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'ilike', 'in', 'is'] as const;
type Filter = { column: string; op: typeof OPS[number]; value: string };

const filterSchema = {
  type: 'array',
  description: 'Conditions, all must hold. Dates as YYYY-MM-DD. For "in" give comma-separated values; for "is" give "null".',
  items: {
    type: 'object', additionalProperties: false, required: ['column', 'op', 'value'],
    properties: { column: { type: 'string' }, op: { type: 'string', enum: [...OPS] }, value: { type: 'string' } },
  },
};

const TOOLS: Tool[] = [
  {
    name: 'list_rows',
    description: 'Read rows of one table (at most 200). Use for lists, look-ups of names by id, and details.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['table', 'columns', 'filters', 'order_by', 'descending', 'limit'],
      properties: {
        table: { type: 'string', enum: Object.keys(TABLES) },
        columns: { type: 'array', items: { type: 'string' } },
        filters: filterSchema,
        order_by: { type: 'string', description: 'column to sort by, or ""' },
        descending: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: 'summarize',
    description: 'Totals worked out exactly by MOIS: sums of number columns and row counts, grouped by columns (e.g. sales total by branch_id, sale_lines quantity by product_id). Use this for any total, count or average — never add up rows yourself.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['table', 'filters', 'group_by', 'sum_columns'],
      properties: {
        table: { type: 'string', enum: Object.keys(TABLES) },
        filters: filterSchema,
        group_by: { type: 'array', items: { type: 'string' }, description: 'columns to group by; [] for one grand total. A date column may be written as "sale_date:month" or ":week" to group by month or week.' },
        sum_columns: { type: 'array', items: { type: 'string' } },
      },
    },
  },
];

function checkCols(table: string, cols: string[]) {
  const allowed = TABLES[table];
  if (!allowed) throw new Error(`Unknown table ${table}`);
  for (const c of cols) if (!allowed.includes(c.split(':')[0])) throw new Error(`${table} has no readable column ${c}`);
}

// deno-lint-ignore no-explicit-any
function applyFilters(q: any, table: string, filters: Filter[]) {
  checkCols(table, filters.map(f => f.column));
  for (const f of filters) {
    if (f.op === 'in') q = q.in(f.column, f.value.split(',').map(s => s.trim()));
    else if (f.op === 'is') q = q.is(f.column, null);
    else q = q[f.op](f.column, f.value);
  }
  return q;
}

function bucket(v: unknown, how: string) {
  const s = String(v ?? '');
  if (how === 'month') return s.slice(0, 7);
  if (how === 'week') {
    const d = new Date(`${s.slice(0, 10)}T00:00:00Z`); if (isNaN(+d)) return s;
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));   // Monday
    return `week of ${d.toISOString().slice(0, 10)}`;
  }
  return s;
}

export async function ask(p: { question: string; history?: { q: string; a: string }[] }, ctx: {
  db: SupabaseClient; role: string; analysis: boolean; branches: { id: string; name: string }[]; today: string;
}): Promise<{ answer: string; usage: Usage; toolCalls: number }> {
  const question = String(p.question ?? '').trim().slice(0, 2000);
  if (!question) throw new Error('Type a question.');
  // names and phones go out as codes and come back as real names (coding.ts)
  const coder = new Coder();
  await coder.learn(ctx.db);

  const run = async (name: string, coded: Record<string, unknown>) => {
    const a = coder.restore(coded);                 // the AI filters by codes; the database needs the real values
    const table = String(a.table);
    const filters = (a.filters as Filter[]) ?? [];
    if (name === 'list_rows') {
      const cols = (a.columns as string[])?.length ? (a.columns as string[]) : TABLES[table];
      checkCols(table, cols);
      let q = ctx.db.from(table).select(cols.join(','));
      q = applyFilters(q, table, filters);
      if (a.order_by) { checkCols(table, [String(a.order_by)]); q = q.order(String(a.order_by), { ascending: !a.descending }); }
      const { data, error } = await q.limit(Math.min(200, Number(a.limit) || 50));
      if (error) throw new Error(error.message);
      return { rows: coder.rows(data, CODED[table] ?? {}), count: data?.length ?? 0 };
    }
    if (name === 'summarize') {
      const group = (a.group_by as string[]) ?? []; const sums = (a.sum_columns as string[]) ?? [];
      checkCols(table, [...group, ...sums]);
      const cols = [...new Set([...group.map(g => g.split(':')[0]), ...sums])];
      const acc = new Map<string, { group: Record<string, string>; count: number; sums: Record<string, number> }>();
      let read = 0;
      for (let from = 0; from < 20000; from += 1000) {
        let q = ctx.db.from(table).select(cols.length ? cols.join(',') : '*');
        q = applyFilters(q, table, filters);
        const { data, error } = await q.range(from, from + 999);
        if (error) throw new Error(error.message);
        for (const row of (data ?? []) as unknown as Record<string, unknown>[]) {
          const g: Record<string, string> = {};
          for (const k of group) { const [c, how] = k.split(':'); g[k] = bucket(row[c], how ?? ''); }
          const key = JSON.stringify(g);
          const e = acc.get(key) ?? { group: g, count: 0, sums: Object.fromEntries(sums.map(s => [s, 0])) };
          e.count++; for (const s of sums) e.sums[s] += Number(row[s]) || 0;
          acc.set(key, e);
        }
        read += data?.length ?? 0;
        if ((data?.length ?? 0) < 1000) break;
      }
      const groups = [...acc.values()].map(e => ({ ...Object.fromEntries(Object.entries(e.group).map(([k, v]) => [k, CODED[table]?.[k.split(':')[0]] ? coder.code(v, CODED[table][k.split(':')[0]]) : v])), rows: e.count, ...Object.fromEntries(Object.entries(e.sums).map(([k, v]) => [`sum_${k}`, Math.round(v * 1000) / 1000])) }));
      return { groups: groups.slice(0, 300), groups_total: groups.length, rows_read: read };
    }
    throw new Error(`Unknown tool ${name}`);
  };

  const schema = Object.entries(TABLES).map(([t, c]) => `${t}(${c.join(', ')})`).join('\n');
  const system = `You are Ask MOIS, the assistant inside MOIS, a management app for a concrete products factory in Tanzania
(blocks "Tofali", paving, curbstones, slabs, nguzo poles...). Today is ${ctx.today}. The person asking is a ${ctx.role}
who can see these branches: ${ctx.branches.map(b => `${b.name} (${b.id})`).join(', ') || 'none'}.
Answer from the data only, using the tools. They only return what this person is allowed to see; never claim more.
Use summarize for every total, count or average. Look up names (products, customers, branches, accounts; colour names are in color_palette) instead of showing ids.
Sales: stage is note/quotation/order/invoice/cancelled — "sales" means stage in (order, invoice) unless asked otherwise.
Money is Tanzanian shillings: write "Tsh 1,250,000". Dates as day/month/year (16/12/2026).
Plain text only, no markdown (no ** or #). Keep answers short and plain: the figure first, then at most a few lines or a small table. Say clearly when data is missing.
${ctx.analysis ? 'This person may ask for analysis, plans and projections: base projections on recorded history, say which period you used and that it is an estimate.' : 'If asked for company-wide analysis or projections beyond their branches, say that is for directors.'}
You cannot change any record; if asked to, say which page in MOIS does it.
${CODE_NOTE}
Readable tables and columns:
${schema}`;

  const prior = (p.history ?? []).slice(-4).map(h => `Earlier question: ${coder.text(h.q)}\nYour answer: ${coder.text(h.a)}`).join('\n\n');
  const { text, usage, toolCalls } = await askWithTools({
    system, question: prior ? `${prior}\n\nNew question: ${coder.text(question)}` : coder.text(question),
    tools: TOOLS, run, effort: ctx.analysis ? 'medium' : 'low', maxRounds: 10,
  });
  // the panel shows plain text: drop markdown marks (** bold, # headings)
  const plain = text.replace(/\*\*/g, '').replace(/^#+\s*/gm, '');
  return { answer: plain ? coder.restore(plain) : 'No answer came back. Try asking in other words.', usage, toolCalls };
}
