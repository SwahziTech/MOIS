import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../hooks/useAuth';
import { useBranch } from '../hooks/useBranch';
import { categoryTools } from '../lib/categories';
import { dbErrorMessage } from '../lib/masterData';
import PageShell from '../components/PageShell';
import { ListToolbar, ChipRow, categoryChipItems } from '../components/ListControls';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import Modal from '../components/Modal';
import { SkeletonRow } from '../components/LoadingSpinner';
import { EntityHistory } from '../components/master/EntityPanels';
import { ScrollText, Search, Plus, Trash2 } from 'lucide-react';
import NumberInput from '../components/NumberInput';
import { dateText, tableDate } from '../lib/format';
import DateInput from '../components/DateInput';

const LOAD_ERROR = "We couldn't load this page. Please try again.";

/** A recipe is either for a palette colour or a named variant (e.g. a press mix). */
const variantName = r => r.color?.name ?? r.variant_label ?? '—';
/** Versions of the same recipe share branch + category + colour/variant (031) */
const recipeKey = r => `${r.branch_id}|${r.category_id}|${r.color_id ?? ''}|${r.variant_label ?? ''}`;
const today = () => new Date().toISOString().slice(0, 10);

/*
 * Recipes belong to a branch, and within it are shared per category +
 * colour or variant (migrations 011, 016, 031). A branch can start from
 * another branch's recipe (copy_recipe_to_branch); the copy is its own.
 * A saved version is never edited: changing ingredients saves a new version
 * and archives the old one (create_recipe_version, migration 020). Which
 * products use the recipe can change in place.
 */
export default function Recipes() {
  const { organization, canAt } = useAuth();
  const { branchId, branchName, inBranch } = useBranch();
  // A branch's recipes: its managers and org admins (031)
  const canWriteAt = id => !!id && canAt('products.manage', id, null);
  const canWrite = canWriteAt(branchId);
  const [branchNames, setBranchNames] = useState({});
  const [carried,     setCarried]     = useState([]);   // branch_products rows
  const [recipes,    setRecipes]    = useState([]);
  const [categories, setCategories] = useState([]);
  const [materials,  setMaterials]  = useState([]);
  const [units,      setUnits]      = useState([]);
  const [products,   setProducts]   = useState([]);
  const [people,     setPeople]     = useState({});
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState('');
  const [search,  setSearch]  = useState('');
  const [status,  setStatus]  = useState('active');
  const [categoryId, setCategoryId] = useState('');
  const [sortBy,     setSortBy]     = useState('category');   // category | newest | effective
  const [editing, setEditing] = useState(null);   // { recipe } to change, or { recipe: null } to add

  async function load() {
    setError('');
    const [rvRes, catRes, matRes, unitRes, prodRes, brRes, bpRes] = await Promise.all([
      supabase
        .from('recipe_versions')
        .select(`
          id, branch_id, copied_from_version_id, category_id, color_id, variant_label, version_number, effective_date, status, notes, created_by, created_at,
          color:color_palette(name, display_order),
          category:product_categories(name, sort_order),
          items:recipe_items(
            material_id, quantity, unit_id, quantity_confirmed, notes,
            material:materials(name, category:material_categories(display_order)),
            unit:units(symbol)
          ),
          links:recipe_version_products(product_id)
        `)
        .order('version_number'),
      supabase.from('product_categories')
        .select('id, name, sort_order, status, parent_category_id, colors:product_category_colors(color_id, display_order, color:color_palette(name, is_active))')
        .order('sort_order'),
      supabase.from('materials')
        .select('id, name, status, stock_unit_id, branch_id, category:material_categories(*), conversions:material_unit_conversions(unit_id)')
        .order('name'),
      supabase.from('units').select('id, symbol, name'),
      supabase.from('products').select('id, canonical_name, product_id_ref, size_cm, category_id, ratio_category_id, status').order('canonical_name'),
      supabase.from('branches').select('id, name'),
      supabase.from('branch_products').select('branch_id, product_id, status'),
    ]);
    const err = rvRes.error || catRes.error || matRes.error || unitRes.error || prodRes.error || brRes.error || bpRes.error;
    if (err) { console.error(err); setError(LOAD_ERROR); setLoading(false); return; }

    const sorted = (rvRes.data || []).sort((a, b) =>
      (a.category?.sort_order ?? 0) - (b.category?.sort_order ?? 0) ||
      (a.category?.name || '').localeCompare(b.category?.name || '') ||
      (a.color?.display_order ?? 999) - (b.color?.display_order ?? 999) ||
      (a.variant_label || '').localeCompare(b.variant_label || '') ||
      b.version_number - a.version_number
    );
    const authorIds = [...new Set(sorted.map(r => r.created_by).filter(Boolean))];
    if (authorIds.length) {
      const { data: ppl } = await supabase.from('profiles').select('id, first_name, last_name, email').in('id', authorIds);
      setPeople(Object.fromEntries((ppl || []).map(p => [p.id, [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email])));
    }
    setRecipes(sorted);
    setCategories(catRes.data || []);
    setMaterials(matRes.data || []);
    setUnits(unitRes.data || []);
    setProducts(prodRes.data || []);
    setBranchNames(Object.fromEntries((brRes.data || []).map(b => [b.id, b.name])));
    setCarried(bpRes.data || []);
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return recipes.filter(r =>
      inBranch(r.branch_id) &&
      (status === 'all' || r.status === status) &&
      (!q ||
        (r.category?.name || '').toLowerCase().includes(q) ||
        variantName(r).toLowerCase().includes(q))
    );
  }, [recipes, search, status, branchId]); // eslint-disable-line react-hooks/exhaustive-deps

  const cols = 8 + (branchId ? 0 : 1);
  const catTools = useMemo(() => categoryTools(categories), [categories]);
  // Category chips (a group stands for its categories), then the chosen order
  const view = filtered
    .filter(r => !categoryId || r.category_id === categoryId || catTools.byId[r.category_id]?.parent_category_id === categoryId)
    .sort((a, b) => sortBy === 'newest' ? String(b.created_at).localeCompare(String(a.created_at))
      : sortBy === 'effective' ? String(b.effective_date).localeCompare(String(a.effective_date))
      : 0);

  // categories whose products use another category's recipe (162): one line each, after the recipes
  const following = useMemo(() => {
    const at = new Set(carried.filter(c => c.status === 'active' && (!branchId || c.branch_id === branchId)).map(c => c.product_id));
    const g = {};
    for (const p of products) {
      if (!p.ratio_category_id || p.status !== 'active' || !at.has(p.id)) continue;
      if (categoryId && p.category_id !== categoryId && catTools.byId[p.category_id]?.parent_category_id !== categoryId) continue;
      const k = p.category_id + '|' + p.ratio_category_id;
      (g[k] ??= { key: k, categoryId: p.category_id, sameAs: p.ratio_category_id, products: [] }).products.push(p);
    }
    const q = search.trim().toLowerCase();
    return Object.values(g).filter(x => !q || catTools.label(x.categoryId).toLowerCase().includes(q) || catTools.label(x.sameAs).toLowerCase().includes(q));
  }, [products, carried, branchId, categoryId, search, catTools]);

  return (
    <PageShell
      title="Recipes / BOM"
      subtitle="Master Data"
      primaryAction={canWrite ? (
        <button type="button" className="btn btn-primary" onClick={() => setEditing({ recipe: null })}>
          <Plus size={14} /> New Recipe
        </button>
      ) : !branchId && (
        <span className="text-xs text-muted">Pick a branch in the sidebar to add a recipe</span>
      )}
    >
      <ListToolbar id="recipes-search" search={search} onSearch={setSearch} placeholder="Search category or colour…"
        sort={{ value: sortBy, onChange: setSortBy, options: [
          { value: 'category',  label: 'By category and colour (default)' },
          { value: 'newest',    label: 'Newest version first' },
          { value: 'effective', label: 'Effective date: newest first' },
        ] }}
        filters={[{ key: 'status', label: 'Status', value: status, onChange: setStatus, options: [
          { value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }, { value: 'all', label: 'All versions' }] }]} />
      {!loading && <ChipRow value={categoryId} onChange={setCategoryId} items={categoryChipItems(catTools, c => c.status === 'active')} />}

      <div className="card">
        {error ? (
          <ErrorState message={error} onRetry={load} />
        ) : (
          <div className="table-container">
            <table className="pc">
              <thead>
                <tr>
                  {!branchId && <th>Branch</th>}
                  <th>Category</th>
                  <th>Colour / variant</th>
                  <th>Version</th>
                  <th>Materials (per batch)</th>
                  <th>Products</th>
                  <th>Effective</th>
                  <th aria-label="Actions" />
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} cols={cols} />)
                ) : view.length === 0 && following.length === 0 ? (
                  <tr>
                    <td colSpan={cols}>
                      <EmptyState
                        icon={ScrollText}
                        title="No recipes found"
                        description={search ? `No recipes match "${search}".` : 'No recipes in this view.'}
                      />
                    </td>
                  </tr>
                ) : (
                  view.map(r => (
                    <tr key={r.id}>
                      {!branchId && <td className="text-muted">{branchNames[r.branch_id] ?? '—'}</td>}
                      <td style={{ fontWeight: 500 }}>{catTools.label(r.category_id)}</td>
                      <td><span className="badge badge-accent">{variantName(r)}</span></td>
                      <td>v{r.version_number}</td>
                      <td style={{ fontSize: 'var(--text-xs)' }}>
                        <IngredientBadges items={r.items} />
                      </td>
                      <td>{r.links?.length ?? 0}</td>
                      <td className="text-muted">{tableDate(r.effective_date)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {canWriteAt(r.branch_id) && (
                          <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing({ recipe: r })}>
                            {r.status === 'active' ? 'Change' : 'View'}
                          </button>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${r.status === 'active' ? 'badge-success' : 'badge-neutral'}`}>
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  )).concat(following.flatMap(x => {
                    // the other category's real recipes, one line per colour, ingredients and ratios shown (2026-12-17, the user)
                    const src = recipes.filter(r => r.status === 'active' && r.category_id === x.sameAs && (!branchId || r.branch_id === branchId));
                    const change = canWrite && (
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing({ recipe: null, presetCategory: x.categoryId, presetSameAs: x.sameAs, presetLinked: x.products.map(p => p.id) })}>Change</button>
                    );
                    return (src.length ? src : [null]).map(r => (
                      <tr key={x.key + (r?.id ?? '')}>
                        {!branchId && <td className="text-muted">{r ? branchNames[r.branch_id] ?? '—' : '—'}</td>}
                        <td style={{ fontWeight: 500 }}>{catTools.label(x.categoryId)}</td>
                        <td>
                          {r && <span className="badge badge-accent">{variantName(r)}</span>}{' '}
                          <span className="text-xs text-muted" title={`Uses ${catTools.label(x.sameAs)}'s recipe — changes there apply here too`}>same as {catTools.label(x.sameAs)}</span>
                        </td>
                        <td>{r ? `v${r.version_number}` : '—'}</td>
                        <td style={{ fontSize: 'var(--text-xs)' }}>{r ? <IngredientBadges items={r.items} /> : <span className="text-muted">No active recipe there</span>}</td>
                        <td title={x.products.map(p => p.canonical_name).join(', ')}>{x.products.length}</td>
                        <td className="text-muted">{r ? tableDate(r.effective_date) : '—'}</td>
                        <td style={{ textAlign: 'right' }}>{change}</td>
                        <td><span className="badge badge-success">active</span></td>
                      </tr>
                    ));
                  }))
                )}
              </tbody>
            </table>
            {!loading && view.length > 0 && (
              <div className="table-footer-note">
                {view.length} recipe version{view.length !== 1 ? 's' : ''} · * quantity not yet confirmed
              </div>
            )}
          </div>
        )}
      </div>

      {editing && (
        <RecipeModal
          recipe={editing.recipe}
          presetCategory={editing.presetCategory} presetSameAs={editing.presetSameAs} presetLinked={editing.presetLinked}
          versions={editing.recipe ? recipes.filter(r => recipeKey(r) === recipeKey(editing.recipe)) : []}
          allRecipes={recipes}
          categories={categories}
          materials={materials}
          units={units}
          products={products}
          people={people}
          organizationId={organization.id}
          branchId={editing.recipe?.branch_id ?? branchId}
          branchName={branchNames[editing.recipe?.branch_id ?? branchId] ?? branchName}
          branchNames={branchNames}
          carriedIds={new Set(carried.filter(c => c.branch_id === (editing.recipe?.branch_id ?? branchId) && c.status === 'active').map(c => c.product_id))}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await load(); }}
        />
      )}
    </PageShell>
  );
}

// Ingredients in the agreed material order (category order, then name)
const byIngredientOrder = (a, b) => (a.material?.category?.display_order ?? 999) - (b.material?.category?.display_order ?? 999)
  || String(a.material?.name ?? '').localeCompare(String(b.material?.name ?? ''));

function IngredientBadges({ items }) {
  if (!items?.length) return <span className="text-muted">—</span>;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
      {[...items].sort(byIngredientOrder).map((it, idx) => (
        <span key={idx} className="badge badge-neutral" title={it.quantity_confirmed ? '' : 'Quantity not yet confirmed'}>
          {it.material?.name}: {it.quantity}{it.unit?.symbol ? ` ${it.unit.symbol}` : ''}
          {!it.quantity_confirmed && ' *'}
        </span>
      ))}
    </div>
  );
}

const toRows = items => [...(items || [])].sort(byIngredientOrder).map(it => ({
  material_id: it.material_id, quantity: String(it.quantity), unit_id: it.unit_id ?? '',
  quantity_confirmed: it.quantity_confirmed, notes: it.notes ?? null,
}));
const sameItems = (rows, items) => {
  const norm = list => list.map(r => `${r.material_id}|${Number(r.quantity)}|${r.unit_id || ''}|${!!r.quantity_confirmed}`).sort().join(';');
  return norm(rows) === norm(toRows(items));
};

function RecipeModal({ recipe, presetCategory, presetSameAs, presetLinked, versions, allRecipes, categories, materials, units, products, people, branchId, branchName, branchNames, carriedIds, onClose, onSaved }) {
  const isNew = !recipe;
  const active = versions.find(v => v.status === 'active') ?? null;
  const readOnly = !isNew && !active;          // every version archived: recipe retired
  const [categoryId, setCategoryId] = useState(recipe?.category_id ?? presetCategory ?? '');
  const [kind,       setKind]       = useState('color');   // new recipe: 'color' | 'variant'
  const [colorId,    setColorId]    = useState('');
  const [variant,    setVariant]    = useState('');
  const [rows,       setRows]       = useState(toRows((active ?? recipe)?.items));
  const [linked,     setLinked]     = useState(new Set((active ?? recipe)?.links?.map(l => l.product_id) ?? presetLinked ?? []));
  const [effective,  setEffective]  = useState(today());
  const [notes,      setNotes]      = useState('');
  // a new recipe may simply use another category's recipes (2026-12-17, the user: Vents = Trench covers' ratio):
  // no ingredients typed — the ticked products follow that category (products.ratio_category_id, 162)
  const [sameAs,     setSameAs]     = useState(presetSameAs ?? '');
  const [viewing,    setViewing]    = useState(null);  // archived version shown read-only
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [busy,  setBusy]  = useState(false);
  const [error, setError] = useState('');

  const unitSymbol = useMemo(() => Object.fromEntries(units.map(u => [u.id, u.symbol])), [units]);
  const materialById = useMemo(() => Object.fromEntries(materials.map(m => [m.id, m])), [materials]);
  const category = categories.find(c => c.id === categoryId);
  // Products this branch carries (031), plus any already linked
  // its own category's products only — products that use this recipe from another category stay in theirs (2026-12-17, the user)
  const categoryProducts = products.filter(p => p.category_id === categoryId
    && ((p.status === 'active' && carriedIds.has(p.id)) || linked.has(p.id)));
  // Materials: shared ones and this branch's own (032)
  const usableMaterial = m => !m.branch_id || m.branch_id === branchId;

  // New recipe: colours of the category with no active recipe in this branch yet
  const takenColours = new Set(allRecipes.filter(r => r.branch_id === branchId && r.category_id === categoryId && r.status === 'active' && r.color_id).map(r => r.color_id));
  // Other branches' current recipes for the same category + colour/variant: a starting point
  const otherBranches = isNew ? allRecipes.filter(r => r.branch_id !== branchId && r.status === 'active' && r.category_id === categoryId
    && (kind === 'color' ? colorId && r.color_id === colorId : variant.trim() && (r.variant_label || '').toLowerCase() === variant.trim().toLowerCase())) : [];
  const freeColours = (category?.colors || [])
    .filter(c => c.color?.is_active && !takenColours.has(c.color_id))
    .sort((a, b) => a.display_order - b.display_order);

  const unitChoices = materialId => {
    const m = materialById[materialId];
    if (!m) return [];
    return [...new Set([m.stock_unit_id, ...m.conversions.map(c => c.unit_id)].filter(Boolean))];
  };

  function setRow(i, patch) {
    setRows(rs => rs.map((r, j) => {
      if (j !== i) return r;
      const next = { ...r, ...patch };
      // a new material keeps the unit only if that material allows it
      if (patch.material_id !== undefined && !unitChoices(patch.material_id).includes(next.unit_id)) {
        next.unit_id = materialById[patch.material_id]?.stock_unit_id ?? '';
      }
      return next;
    }));
  }

  // one recipe per product (2026-12-17, the user): a product ticked here leaves the other active recipe of the same
  // category and colour it was in
  const myColour = isNew ? (kind === 'color' ? colorId || null : null) : recipe.color_id ?? null;
  const otherRecipeOf = pid => allRecipes.find(r => r.branch_id === (recipe?.branch_id ?? branchId) && r.status === 'active'
    && r.category_id === categoryId && (r.color_id ?? null) === myColour && r.id !== active?.id && r.links?.some(l => l.product_id === pid));
  async function takeFromOthers() {
    const moves = [...linked].map(pid => [pid, otherRecipeOf(pid)]).filter(([, r]) => r);
    for (const [pid, r] of moves) {
      const { error: err } = await supabase.from('recipe_version_products').delete().eq('recipe_version_id', r.id).eq('product_id', pid);
      if (err) return dbErrorMessage(err);
    }
    return null;
  }

  function toggleProduct(id) {
    setLinked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  // categories with an active recipe at this branch, other than this one
  const sameAsChoices = categories.filter(c => c.id !== categoryId
    && allRecipes.some(r => r.branch_id === branchId && r.status === 'active' && r.category_id === c.id));
  async function saveSameAs() {
    if (!categoryId) { setError('Choose the category.'); return; }
    if (linked.size === 0) { setError('Tick the products that use this recipe.'); return; }
    setBusy(true);
    const ids = [...linked];
    const { error: err } = await supabase.from('products').update({ ratio_category_id: sameAs }).in('id', ids);
    if (err) { setBusy(false); setError(dbErrorMessage(err)); return; }
    // this category's products left unticked stop following it
    const off = categoryProducts.filter(p => !linked.has(p.id) && p.category_id === categoryId && p.ratio_category_id === sameAs).map(p => p.id);
    if (off.length) {
      const { error: e2 } = await supabase.from('products').update({ ratio_category_id: null }).in('id', off);
      if (e2) { setBusy(false); setError(dbErrorMessage(e2)); return; }
    }
    setBusy(false);
    onSaved();
  }

  async function save(e) {
    e.preventDefault();
    setError('');
    if (isNew && sameAs) { await saveSameAs(); return; }
    if (rows.length === 0) { setError('A recipe needs at least one ingredient.'); return; }
    const ids = rows.map(r => r.material_id);
    if (ids.some(id => !id)) { setError('Choose a material for every ingredient line.'); return; }
    if (new Set(ids).size !== ids.length) { setError('Each material can appear only once in a recipe.'); return; }
    if (rows.some(r => r.quantity.trim() === '' || !(Number(r.quantity) >= 0))) { setError('Every quantity must be zero or more.'); return; }
    if (rows.some(r => !r.unit_id)) { setError('Choose a unit for every ingredient — add the material\'s units under Materials first.'); return; }
    if (isNew && kind === 'color' && !colorId) { setError('Choose the colour this recipe is for.'); return; }
    if (isNew && kind === 'variant' && !variant.trim()) { setError('Name the variant, e.g. the mix name.'); return; }

    const items = rows.map(r => ({
      material_id: r.material_id, quantity: Number(r.quantity), unit_id: r.unit_id,
      quantity_confirmed: r.quantity_confirmed, notes: r.notes,
    }));
    const productIds = [...linked];
    setBusy(true);

    // Only the products changed: update the links of the current version in place
    if (!isNew && sameItems(rows, active.items)) {
      const before = new Set(active.links.map(l => l.product_id));
      const add = productIds.filter(id => !before.has(id));
      const remove = [...before].filter(id => !linked.has(id));
      if (!add.length && !remove.length) { setBusy(false); setError('Nothing has changed.'); return; }
      if (add.length) {
        const { error: err } = await supabase.from('recipe_version_products')
          .insert(add.map(product_id => ({ recipe_version_id: active.id, product_id })));
        if (err) { setBusy(false); setError(dbErrorMessage(err)); return; }
      }
      if (remove.length) {
        const { error: err } = await supabase.from('recipe_version_products')
          .delete().eq('recipe_version_id', active.id).in('product_id', remove);
        if (err) { setBusy(false); setError(dbErrorMessage(err)); return; }
      }
      const moved = await takeFromOthers();
      if (moved) { setBusy(false); setError(moved); return; }
      setBusy(false);
      onSaved();
      return;
    }

    const { error: err } = await supabase.rpc('create_recipe_version', {
      p_branch_id:      isNew ? branchId : null,
      p_replaces:       active?.id ?? null,
      p_category_id:    isNew ? categoryId : null,
      p_color_id:       isNew && kind === 'color' ? colorId : null,
      p_variant_label:  isNew && kind === 'variant' ? variant.trim() : null,
      p_items:          items,
      p_product_ids:    productIds,
      p_effective_date: effective || null,
      p_notes:          notes.trim() || null,
    });
    if (err) { setBusy(false); setError(dbErrorMessage(err)); return; }
    const moved = await takeFromOthers();
    if (moved) { setBusy(false); setError(moved); return; }
    // a category given its own recipe: its linked products stop following another category's (162)
    const following = isNew ? productIds.filter(id => products.find(p => p.id === id)?.ratio_category_id) : [];
    if (following.length) {
      const { error: e2 } = await supabase.from('products').update({ ratio_category_id: null }).in('id', following);
      if (e2) { setBusy(false); setError(dbErrorMessage(e2)); return; }
    }
    setBusy(false);
    onSaved();
  }

  // Start this branch's recipe as an independent copy of another branch's
  async function copyFrom(src) {
    setError('');
    setBusy(true);
    const { error: err } = await supabase.rpc('copy_recipe_to_branch', {
      p_version_id: src.id, p_branch_id: branchId, p_notes: `Started from ${branchNames[src.branch_id] ?? 'another branch'}'s recipe`,
    });
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }

  async function retire() {
    setError('');
    setBusy(true);
    const { error: err } = await supabase.from('recipe_versions').update({ status: 'archived' }).eq('id', active.id);
    setBusy(false);
    if (err) { setError(dbErrorMessage(err)); return; }
    onSaved();
  }

  const title = `${isNew ? 'Add recipe' : `${categoryTools(categories).label(recipe.category_id)} — ${variantName(recipe)}`}${branchName ? ` · ${branchName}` : ''}`;
  const willVersion = !isNew && active && !sameItems(rows, active.items);

  return (
    <Modal title={title} onClose={onClose} size="lg"
      footer={readOnly ? (
        <button type="button" className="btn btn-outline" onClick={onClose}>Close</button>
      ) : <>
        <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
        <button type="submit" form="recipe-form" className={`btn btn-primary${busy ? ' btn-loading' : ''}`} disabled={busy}>
          {isNew && sameAs ? 'Save' : isNew ? 'Add recipe' : willVersion ? `Save as v${Math.max(...versions.map(v => v.version_number)) + 1}` : 'Save'}
        </button>
      </>}>
      <form id="recipe-form" className="modal-form" onSubmit={save}>
        {error && <div className="alert alert-error" role="alert">{error}</div>}

        {isNew && (
          <div className="form-row">
            <div className="form-group">
              <label className="form-label" htmlFor="rec-cat">Category</label>
              <select id="rec-cat" className="form-input" required value={categoryId}
                onChange={e => { setCategoryId(e.target.value); setColorId(''); setLinked(new Set()); }}>
                <option value="" disabled>Choose…</option>
                {categoryTools(categories).leaves.filter(c => c.status === 'active').map(c => <option key={c.id} value={c.id}>{categoryTools(categories).label(c)}</option>)}
              </select>
            </div>
            <div className="form-group" style={sameAs ? { visibility: 'hidden' } : undefined}>
              <label className="form-label" htmlFor="rec-kind">For</label>
              <div className="flex gap-8">
                <select id="rec-kind" className="form-input" style={{ width: 'auto' }} value={kind} onChange={e => setKind(e.target.value)}>
                  <option value="color">A colour</option>
                  <option value="variant">A named variant</option>
                </select>
                {kind === 'color' ? (
                  <select className="form-input" aria-label="Colour" value={colorId} onChange={e => setColorId(e.target.value)} disabled={!categoryId}>
                    <option value="">{!categoryId ? 'Choose a category first' : freeColours.length ? 'Choose…' : 'All colours have a recipe'}</option>
                    {freeColours.map(c => <option key={c.color_id} value={c.color_id}>{c.color.name}</option>)}
                  </select>
                ) : (
                  <input className="form-input" aria-label="Variant name" placeholder="e.g. Press mix" value={variant} onChange={e => setVariant(e.target.value)} />
                )}
              </div>
            </div>
          </div>
        )}

        {otherBranches.length > 0 && (
          <div className="alert alert-info" role="note">
            {otherBranches.map(o => (
              <div key={o.id} className="flex items-center gap-8" style={{ flexWrap: 'wrap' }}>
                {branchNames[o.branch_id]} already has this recipe (v{o.version_number}).
                <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => copyFrom(o)}>
                  Copy it to {branchName}
                </button>
              </div>
            ))}
            <div className="text-xs mt-4">The copy becomes {branchName}'s own: later changes in either branch don't carry over.</div>
          </div>
        )}

        {readOnly ? (
          <p className="text-sm text-muted">Retired. History below.</p>
        ) : (
          <>
            {isNew && categoryId && sameAsChoices.length > 0 && (
              <div className="form-group">
                <label className="form-label" htmlFor="rec-same">Ingredients</label>
                <select id="rec-same" className="form-input" value={sameAs} onChange={e => setSameAs(e.target.value)}>
                  <option value="">Its own ingredients</option>
                  {sameAsChoices.map(c => <option key={c.id} value={c.id}>Same as {categoryTools(categories).label(c)}</option>)}
                </select>
                {sameAs && <span className="text-xs text-muted">The ticked products use {categoryTools(categories).label(categories.find(c => c.id === sameAs) ?? {})}'s recipe for each colour. No ingredients to add.</span>}
              </div>
            )}
            {!(isNew && sameAs) && <section>
              <h3 className="modal-section-title">Ingredients (per batch)</h3>
              <div className="ingredient-list">
                {rows.map((r, i) => (
                  <div key={i} className="ingredient-row">
                    <select className="form-input" aria-label="Material" value={r.material_id}
                      onChange={e => setRow(i, { material_id: e.target.value })}>
                      <option value="" disabled>Material…</option>
                      {materials.filter(m => (m.status === 'active' && usableMaterial(m) && m.category?.used_in_recipes !== false) || m.id === r.material_id)
                        .sort((x, y) => (x.category?.display_order ?? 999) - (y.category?.display_order ?? 999) || x.name.localeCompare(y.name)).map(m => (
                        <option key={m.id} value={m.id}>{m.name}{m.status !== 'active' ? ' (inactive)' : ''}</option>
                      ))}
                    </select>
                    <NumberInput step="any" min="0" className="form-input" aria-label="Quantity"
                      value={r.quantity} onChange={e => setRow(i, { quantity: e.target.value })} />
                    <select className="form-input" aria-label="Unit" value={r.unit_id} onChange={e => setRow(i, { unit_id: e.target.value })}>
                      <option value="" disabled>Unit…</option>
                      {unitChoices(r.material_id).map(u => <option key={u} value={u}>{unitSymbol[u]}</option>)}
                    </select>
                    <label className="text-xs flex items-center gap-4" title="Untick if this quantity still needs confirming">
                      <input type="checkbox" checked={r.quantity_confirmed} onChange={e => setRow(i, { quantity_confirmed: e.target.checked })} />
                      confirmed
                    </label>
                    <button type="button" className="icon-btn" aria-label="Remove ingredient" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <button type="button" className="btn btn-ghost btn-sm mt-8"
                onClick={() => setRows(rs => [...rs, { material_id: '', quantity: '', unit_id: '', quantity_confirmed: true, notes: null }])}>
                <Plus size={13} /> Add ingredient
              </button>
            </section>}

            {(isNew || willVersion) && !(isNew && sameAs) && (
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label" htmlFor="rec-date">Effective from</label>
                  <DateInput id="rec-date" className="form-input" value={effective} onChange={e => setEffective(e.target.value)} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="rec-notes">What changed and why</label>
                  <input id="rec-notes" className="form-input" placeholder="Optional" value={notes} onChange={e => setNotes(e.target.value)} />
                </div>
              </div>
            )}
            {willVersion && (
              <p className="text-xs text-muted">
                Saving creates version {Math.max(...versions.map(v => v.version_number)) + 1}; v{active.version_number} is archived unchanged.
              </p>
            )}

            {categoryId && (
              <section>
                <h3 className="modal-section-title">Products using this recipe ({linked.size})</h3>
                {categoryProducts.length === 0 ? (
                  <p className="text-sm text-muted">No products of this category at {branchName} (Products).</p>
                ) : (
                  <div className="choice-chips">
                    {categoryProducts.map(p => (
                      <label key={p.id} className={`choice-chip${linked.has(p.id) ? ' is-on' : ''}`} title={p.size_cm ? `Size ${p.size_cm}` : undefined}>
                        <input type="checkbox" checked={linked.has(p.id)} onChange={() => toggleProduct(p.id)} />
                        {p.canonical_name}{p.status !== 'active' ? ' (inactive)' : ''}
                        {otherRecipeOf(p.id) && <span className="text-xs text-muted" title={linked.has(p.id) ? 'Saving moves it here from that recipe' : 'It uses that recipe'}> · {linked.has(p.id) ? 'moves from' : 'in'} {variantName(otherRecipeOf(p.id))}</span>}
                      </label>
                    ))}
                  </div>
                )}
              </section>
            )}

            {!isNew && active && (
              <section>
                <h3 className="modal-section-title">Retire</h3>
                {confirmRetire ? (
                  <div className="confirm-box">
                    <p className="text-sm">Archive v{active.version_number} with no replacement? Its {active.links.length} product{active.links.length === 1 ? '' : 's'} will have no active recipe for {variantName(recipe)}.</p>
                    <div className="flex gap-8">
                      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={retire}>Retire recipe</button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmRetire(false)}>Keep it</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmRetire(true)}>Retire this recipe…</button>
                )}
              </section>
            )}
          </>
        )}

        {versions.length > 0 && (
          <section className="entity-panel">
            <h3 className="modal-section-title">Versions</h3>
            <ul className="history-list">
              {[...versions].sort((a, b) => b.version_number - a.version_number).map(v => (
                <li key={v.id} className="text-sm">
                  <div className="flex items-center gap-8" style={{ flexWrap: 'wrap' }}>
                    <strong>v{v.version_number}</strong>
                    <span className={`badge ${v.status === 'active' ? 'badge-success' : 'badge-neutral'}`}>{v.status}</span>
                    <span className="text-muted">from {dateText(v.effective_date)}{v.created_by ? ` · ${people[v.created_by] || 'a user'}` : ' · data import'}</span>
                    {v.status !== 'active' && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setViewing(viewing === v.id ? null : v.id)}>
                        {viewing === v.id ? 'Hide' : 'Show'}
                      </button>
                    )}
                    {v.status !== 'active' && active && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows(toRows(v.items))}>
                        Start from this version
                      </button>
                    )}
                  </div>
                  {v.notes && <p className="text-xs text-muted">{v.notes}</p>}
                  {v.copied_from_version_id && (() => {
                    const src = allRecipes.find(x => x.id === v.copied_from_version_id);
                    return src ? <p className="text-xs text-muted">Started from {branchNames[src.branch_id] ?? 'another branch'}'s v{src.version_number}</p> : null;
                  })()}
                  {(viewing === v.id || (readOnly && v === versions.at(-1))) && <div className="mt-8 text-xs"><IngredientBadges items={v.items} /></div>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {active && <EntityHistory entityType="recipe_version" entityId={active.id} />}
      </form>
    </Modal>
  );
}
