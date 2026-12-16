-- ============================================================
-- 163 — fix for 162 (2026-12-16): products now pointed at product_categories twice (category and ratio), so pages
--   that load a product with its category ("category:product_categories(...)") failed as ambiguous. The ratio keeps
--   its column but not the formal link; the app checks the category it names. Pages load again as before.
-- ============================================================
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_ratio_category_id_fkey;
NOTIFY pgrst, 'reload schema';
