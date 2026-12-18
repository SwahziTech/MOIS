-- ============================================================
-- 167 — Company AI profile: what the AI knows about each company's business
-- ============================================================
-- SwahziTech, 2026-12-18 (the user): "The AI is generally for MOIS, but the current data it has is Stumarcot's ...
-- for other tenants, same AI, different data according to the nature of their business" + "include this catalogue link".
-- One row per company: about (the business, its products, its trade know-how), a catalogue link, and the catalogue
-- summary the AI made when the link was read. The AI code stays generic; each company's profile is its own data.
-- Read: everyone the AI is open to (ai.use). Write: a company-wide ai.teach grant (Technical admin, Directors).
-- ============================================================

CREATE TABLE public.ai_profile (
  organization_id   uuid PRIMARY KEY DEFAULT public.get_my_org_id() REFERENCES public.organizations(id) ON DELETE CASCADE,
  about             text NOT NULL DEFAULT '' CHECK (length(about) <= 4000),
  catalogue_url     text CHECK (catalogue_url IS NULL OR catalogue_url ~ '^https://'),
  catalogue_text    text CHECK (catalogue_text IS NULL OR length(catalogue_text) <= 40000),
  catalogue_read_at timestamptz,
  updated_by        uuid DEFAULT auth.uid(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_profile ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ai_profile: read" ON public.ai_profile FOR SELECT
  USING (organization_id = (SELECT public.get_my_org_id()) AND public.has_permission_anywhere('ai.use'));
CREATE POLICY "ai_profile: add" ON public.ai_profile FOR INSERT
  WITH CHECK (organization_id = (SELECT public.get_my_org_id()) AND public.has_permission('ai.teach'));
CREATE POLICY "ai_profile: change" ON public.ai_profile FOR UPDATE
  USING (organization_id = (SELECT public.get_my_org_id()) AND public.has_permission('ai.teach'))
  WITH CHECK (organization_id = (SELECT public.get_my_org_id()) AND public.has_permission('ai.teach'));

SELECT public.add_tenant_guard('ai_profile');

NOTIFY pgrst, 'reload schema';
