// ask: a question answered from the company's data (2026-12-18).
// Read-only. The tools query with the ASKER's own sign-in, so the database's read rules (RLS) decide what
// they can see — a branch manager's question never reaches another branch or company. Sums and counts are
// worked out here in code, not by the model.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2';
import { askWithTools, type Tool, type Usage } from '../provider.ts';
import { Coder, CODED, CODE_NOTE } from '../coding.ts';
import { teachNotes } from '../notes.ts';
import { loadProfile, profileBlock } from '../profile.ts';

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
  // products & know-how (2026-12-18, the user: "it has to know all about our business, material market data, our products")
  purchase_items: ['id', 'purchase_id', 'material_id', 'unit_id', 'quantity', 'unit_price', 'line_amount'],
  purchase_orders: ['id', 'branch_id', 'po_no', 'supplier_id', 'order_date', 'expected_on', 'status'],
  material_categories: ['id', 'name', 'used_in_recipes'],
  recipe_versions: ['id', 'category_id', 'branch_id', 'color_id', 'variant_label', 'version_number', 'effective_date', 'status', 'notes'],
  recipe_items: ['recipe_version_id', 'material_id', 'quantity', 'unit_id'],
  recipe_version_products: ['recipe_version_id', 'product_id'],
  product_branch_pricing: ['product_id', 'branch_id', 'color_id', 'price_per_unit_exclusive', 'vat_per_unit', 'price_per_unit_inclusive', 'price_per_sqm_inclusive', 'pcs_per_sqm_at_pricing', 'is_available', 'vat_rate'],
  branch_products: ['branch_id', 'product_id', 'status', 'reorder_level'],
  product_colors: ['product_id', 'color_id'],
  machines: ['id', 'branch_id', 'name', 'status', 'crew_min', 'crew_max'],
  production_consumables: ['branch_id', 'material_id', 'unit_id', 'quantity_per_bag', 'category_ids', 'status'],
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

// what the business paid per material, purchase by purchase — its own market price history
const PRICE_TOOL: Tool = {
  name: 'material_prices',
  description: 'Prices this business paid for materials, one row a purchase line: date, supplier, branch, material, unit, quantity, unit_price, line_amount. Use for market price trends, cheapest supplier, price change since a date. Filter by words in the material name or its category (e.g. "cement", "huaxin", "mchanga"), or leave "" for all.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['material', 'since', 'until'],
    properties: {
      material: { type: 'string', description: 'words in the material name, or ""' },
      since: { type: 'string', description: 'YYYY-MM-DD, or ""' },
      until: { type: 'string', description: 'YYYY-MM-DD, or ""' },
    },
  },
};

// a product's active recipe, worked out in one go (product → its recipe category → active versions → materials, units)
const RECIPE_TOOL: Tool = {
  name: 'product_recipe',
  description: 'Active recipes for products whose name contains the given words: per recipe version (variant, colour, branch) the materials with quantity and unit for ONE bag of cement, plus the product size, pieces per m2 and wastani_per_bag (pieces one bag makes).',
  parameters: {
    type: 'object', additionalProperties: false, required: ['product', 'branch_id'],
    properties: { product: { type: 'string', description: 'words in the product name, e.g. "tofali 6"' }, branch_id: { type: 'string', description: 'a branch id, or ""' } },
  },
};

// cost per product (stock value, latest batch cost, price ex VAT) — directors / Technical admin only
const COST_TOOL: Tool = {
  name: 'product_costs',
  description: 'Cost per product at one branch, worked out by MOIS: on_hand, value, unit_cost, last_batch_cost, last_batch_date, price_ex_vat, sales_value. Use for margins and costing questions.',
  parameters: { type: 'object', additionalProperties: false, required: ['branch_id'], properties: { branch_id: { type: 'string' } } },
};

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
  db: SupabaseClient; role: string; analysis: boolean; branches: { id: string; name: string }[]; today: string; orgName: string;
}): Promise<{ answer: string; usage: Usage; toolCalls: number; used: string[] }> {
  const question = String(p.question ?? '').trim().slice(0, 2000);
  if (!question) throw new Error('Type a question.');
  // names and phones go out as codes and come back as real names (coding.ts)
  const coder = new Coder();
  await coder.learn(ctx.db);

  const used: string[] = [];                    // look-ups made, for the usage log
  const run = async (name: string, coded: Record<string, unknown>) => {
    used.push(coded.table ? `${name}:${coded.table}` : `${name}${coded.material ? `:${coded.material}` : ''}`);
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
    if (name === 'material_prices') {
      // purchases live in purchase_lines (price a unit as entered) → inventory_transactions (material, quantity, unit)
      let q = ctx.db.from('purchase_lines')
        .select('unit_price, line_amount, tx:inventory_transactions!inner(material_id, quantity, entered_quantity, entered_unit_id, stock_unit_id), purchase:purchases!inner(purchase_date, status, branch_id, supplier:suppliers(name))')
        .neq('purchase.status', 'void').order('purchase(purchase_date)', { ascending: false }).limit(300);
      if (a.since) q = q.gte('purchase.purchase_date', String(a.since));
      if (a.until) q = q.lte('purchase.purchase_date', String(a.until));
      const [{ data: mats }, { data: cats }, { data: units }] = await Promise.all([
        ctx.db.from('materials').select('id, name, category_id'), ctx.db.from('material_categories').select('id, name'),
        ctx.db.from('units').select('id, symbol'),
      ]);
      const catName = (id: string) => (cats ?? []).find(c => c.id === id)?.name ?? '';
      // words match the material's name OR its category ("cement" finds the cement brands)
      const words = String(a.material ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) {
        const ids = (mats ?? []).filter(m => words.every(w => `${m.name} ${catName(m.category_id)}`.toLowerCase().includes(w))).map(m => m.id);
        if (!ids.length) return { rows: [], note: 'No material or material category matches those words.' };
        q = q.in('tx.material_id', ids);
      }
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const mat = (id: string) => (mats ?? []).find(m => m.id === id);
      const unit = (id: string) => (units ?? []).find(u => u.id === id)?.symbol ?? '';
      const branch = (id: string) => ctx.branches.find(b => b.id === id)?.name ?? id;
      // deno-lint-ignore no-explicit-any
      const rows = (data ?? []).map((r: any) => ({
        date: r.purchase?.purchase_date, branch: branch(r.purchase?.branch_id),
        supplier: r.purchase?.supplier?.name ? coder.code(r.purchase.supplier.name, 'SUPP') : '',
        material: mat(r.tx?.material_id)?.name ?? '', category: catName(mat(r.tx?.material_id)?.category_id),
        quantity: r.tx?.entered_quantity ?? r.tx?.quantity, unit: unit(r.tx?.entered_unit_id ?? r.tx?.stock_unit_id),
        unit_price: r.unit_price, line_amount: r.line_amount,
      }));
      return { rows, count: rows.length };
    }
    if (name === 'product_recipe') {
      const words = String(a.product ?? '').toLowerCase().replace(/["”]/g, ' ').split(/\s+/).filter(Boolean);
      const [{ data: prods }, { data: mats }, { data: units }, { data: colors }] = await Promise.all([
        ctx.db.from('products').select('id, canonical_name, category_id, ratio_category_id, size_cm, pcs_per_sqm, wastani_per_bag, status'),
        ctx.db.from('materials').select('id, name'), ctx.db.from('units').select('id, symbol'), ctx.db.from('color_palette').select('id, name'),
      ]);
      const found = (prods ?? []).filter(p => p.status !== 'inactive' && words.every(w => p.canonical_name.toLowerCase().replace(/["”]/g, ' ').includes(w))).slice(0, 5);
      if (!found.length) return { rows: [], note: 'No product name contains those words.' };
      const catIds = [...new Set(found.map(p => p.ratio_category_id ?? p.category_id))];
      let vq = ctx.db.from('recipe_versions').select('id, category_id, branch_id, color_id, variant_label, version_number, effective_date, items:recipe_items(material_id, quantity, unit_id)')
        .in('category_id', catIds).eq('status', 'active');
      if (a.branch_id) vq = vq.eq('branch_id', String(a.branch_id));
      const { data: vers, error } = await vq;
      if (error) throw new Error(error.message);
      const nm = (list: { id: string }[] | null, id: string, f: string) => String((list ?? []).find(x => x.id === id)?.[f as never] ?? '');
      return { products: found.map(p => ({
        product: p.canonical_name, size_cm: p.size_cm, pcs_per_sqm: p.pcs_per_sqm, wastani_per_bag: p.wastani_per_bag,
        recipes: (vers ?? []).filter(v => v.category_id === (p.ratio_category_id ?? p.category_id)).map(v => ({
          branch: ctx.branches.find(b => b.id === v.branch_id)?.name ?? '', variant: v.variant_label ?? '', colour: v.color_id ? nm(colors, v.color_id, 'name') : '',
          version: v.version_number, since: v.effective_date,
          // deno-lint-ignore no-explicit-any
          materials: (v.items ?? []).map((i: any) => ({ material: nm(mats, i.material_id, 'name'), quantity: i.quantity, unit: nm(units, i.unit_id, 'symbol') })),
        })),
      })) };
    }
    if (name === 'product_costs' && ctx.analysis) {
      const { data, error } = await ctx.db.rpc('product_costing', { p_branch_id: String(a.branch_id) });
      if (error) throw new Error(error.message);
      return { rows: (data ?? []).filter((r: { on_hand?: number; last_batch_cost?: number }) => Number(r.on_hand) || r.last_batch_cost != null) };
    }
    throw new Error(`Unknown tool ${name}`);
  };

  const schema = Object.entries(TABLES).map(([t, c]) => `${t}(${c.join(', ')})`).join('\n');
  // generic for every company; what the business is comes from its own profile (167) and notes (166)
  const [notes, profile] = await Promise.all([teachNotes(ctx.db, coder, ctx.branches), loadProfile(ctx.db, ctx.orgName)]);
  const system = `You are Ask MOIS, the assistant inside MOIS, a business management app used by companies in Tanzania.
Today is ${ctx.today}. The person asking is a ${ctx.role}
who can see these branches: ${ctx.branches.map(b => `${b.name} (${b.id})`).join(', ') || 'none'}.
Answer from the data only, using the tools. They only return what this person is allowed to see; never claim more.
Use summarize for every total, count or average. Look up names (products, customers, branches, accounts; colour names are in color_palette) instead of showing ids. Always write
quantities with their unit (look up units: symbol), e.g. "54 kg", "1 trip" — never "units".
Sales: stage is note/quotation/order/invoice/cancelled — "sales" means stage in (order, invoice) unless asked otherwise.
Money is Tanzanian shillings: write "Tsh 1,250,000". Dates as day/month/year (16/12/2026).
Plain text only, no markdown (no ** or #). Keep answers short and plain: the figure first, then at most a few lines or a small table. Say clearly when data is missing.
${ctx.analysis ? 'This person may ask for analysis, plans and projections: base projections on recorded history, say which period you used and that it is an estimate.' : 'If asked for company-wide analysis or projections beyond their branches, say that is for directors.'}
You cannot change any record; if asked to, say which page in MOIS does it.
WHAT YOU KNOW AND ANSWER:
1. This business, from its records (the tools): sales, customers, production, stock, purchases, expenses, cash.
2. Its products: sizes, pieces per m², recipes (use the product_recipe tool; quantities are for one bag of cement;
   wastani_per_bag = pieces a bag of cement makes), price lists (product_branch_pricing), costs${ctx.analysis ? ' (product_costs)' : ''}, machines, consumables per bag.
3. Material market data from its own purchases: what it paid per material over time and from which supplier
   (use the material_prices tool). Use this for price trends, cheapest supplier, and price change since a date.
4. Its product catalogue (below, if the company gave one): products, sizes, uses, colours, list prices, where each is sold.
5. Know-how of this company's trade (as described in ABOUT THE BUSINESS below): how its products are made, materials,
   quality, faults and their causes, standards, its market in Tanzania. For this part you may use your own knowledge: say
   "General knowledge:" before it, and never present it as their records.
Market prices outside their own purchases are not in MOIS; give only typical ranges as general knowledge, say they may be out of
date, and point to their own purchase prices first.
Anything else (news, sport, other companies, people, unrelated topics): reply that you only help with this business, its products
and its trade.
${CODE_NOTE}
${profileBlock(profile, coder)}${notes}Readable tables and columns:
${schema}`;

  const prior = (p.history ?? []).slice(-4).map(h => `Earlier question: ${coder.text(h.q)}\nYour answer: ${coder.text(h.a)}`).join('\n\n');
  const { text, usage, toolCalls } = await askWithTools({
    system, question: prior ? `${prior}\n\nNew question: ${coder.text(question)}` : coder.text(question),
    tools: ctx.analysis ? [...TOOLS, PRICE_TOOL, RECIPE_TOOL, COST_TOOL] : [...TOOLS, PRICE_TOOL, RECIPE_TOOL], run, effort: ctx.analysis ? 'medium' : 'low', maxRounds: 10,
  });
  // the panel shows plain text: drop markdown marks (** bold, # headings)
  const plain = text.replace(/\*\*/g, '').replace(/^#+\s*/gm, '');
  return { answer: plain ? coder.restore(plain) : 'No answer came back. Try asking in other words.', usage, toolCalls, used };
}
