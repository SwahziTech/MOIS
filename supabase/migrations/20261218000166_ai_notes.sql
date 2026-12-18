-- ============================================================
-- 166 — Teach MOIS: notes the AI reads with every question
-- ============================================================
-- SwahziTech, 2026-12-18 (the user): "how can i train the AI?" → a notes list (facts, words, rules) written once and
-- sent with every Ask MOIS question / report. Writers: Technical admin, Directors, and Branch managers ("Also Branch
-- managers") — BMs for their own branch only; company-wide notes need a company-wide grant.
-- Readers: everyone the AI is open to (ai.use). Notes stay in the database (tenant data, never in code).
-- ============================================================

INSERT INTO public.permissions (code, description, module) VALUES
  ('ai.teach', 'Write Teach MOIS notes the AI uses with every question', 'ai')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r JOIN public.permissions p ON p.code = 'ai.teach'
WHERE r.is_system_role AND r.name IN ('owner', 'director', 'branch_manager')
ON CONFLICT DO NOTHING;

CREATE TABLE public.ai_notes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL DEFAULT public.get_my_org_id() REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id       uuid REFERENCES public.branches(id) ON DELETE CASCADE,   -- null = whole company
  note            text NOT NULL CHECK (length(btrim(note)) BETWEEN 3 AND 500),
  created_by      uuid NOT NULL DEFAULT auth.uid(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_notes_org ON public.ai_notes (organization_id, created_at DESC);

ALTER TABLE public.ai_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ai_notes: read" ON public.ai_notes FOR SELECT
  USING (organization_id = (SELECT public.get_my_org_id()) AND public.has_permission_anywhere('ai.use'));

-- write = a company-wide ai.teach grant for company notes; ai.teach at that branch for branch notes
CREATE POLICY "ai_notes: add" ON public.ai_notes FOR INSERT
  WITH CHECK (organization_id = (SELECT public.get_my_org_id()) AND created_by = auth.uid() AND (
    (branch_id IS NULL AND public.has_permission('ai.teach'))
    OR (branch_id IS NOT NULL AND public.has_permission_at('ai.teach', branch_id, NULL))));

CREATE POLICY "ai_notes: change" ON public.ai_notes FOR UPDATE
  USING (organization_id = (SELECT public.get_my_org_id()) AND (
    (branch_id IS NULL AND public.has_permission('ai.teach'))
    OR (branch_id IS NOT NULL AND public.has_permission_at('ai.teach', branch_id, NULL))))
  WITH CHECK (organization_id = (SELECT public.get_my_org_id()) AND (
    (branch_id IS NULL AND public.has_permission('ai.teach'))
    OR (branch_id IS NOT NULL AND public.has_permission_at('ai.teach', branch_id, NULL))));

CREATE POLICY "ai_notes: remove" ON public.ai_notes FOR DELETE
  USING (organization_id = (SELECT public.get_my_org_id()) AND (
    (branch_id IS NULL AND public.has_permission('ai.teach'))
    OR (branch_id IS NOT NULL AND public.has_permission_at('ai.teach', branch_id, NULL))));

SELECT public.add_tenant_guard('ai_notes');

NOTIFY pgrst, 'reload schema';
