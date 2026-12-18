-- ============================================================
-- 165 — AI in MOIS: who may use it, and a log of every call
-- ============================================================
-- SwahziTech, 2026-12-18 (the user): AI for reading uploads, Ask MOIS and daily report drafts, on xAI Grok 4.3.
-- "admins for analysis, uploads, plan, projection, and bm and sec for everything they need."
--   ai.use      — read uploads, Ask MOIS (within what the role already sees), daily report drafts:
--                 Technical admin, Director, Branch manager, Secretary
--   ai.analysis — company-wide analysis, plans and projections in Ask MOIS: Technical admin, Director
-- The AI reads only through the asker's own sign-in (read rules unchanged). The key lives in the server function.
-- ============================================================

INSERT INTO public.permissions (code, description, module) VALUES
  ('ai.use',      'Use the AI: read uploaded sheets, Ask MOIS, daily report drafts', 'ai'),
  ('ai.analysis', 'AI analysis, plans and projections across the company',           'ai')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r JOIN public.permissions p ON p.code = 'ai.use'
WHERE r.is_system_role AND r.name IN ('owner', 'director', 'branch_manager', 'secretary')
ON CONFLICT DO NOTHING;
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r JOIN public.permissions p ON p.code = 'ai.analysis'
WHERE r.is_system_role AND r.name IN ('owner', 'director')
ON CONFLICT DO NOTHING;

-- every AI call: who, which job, tokens and cost (written only by the server function)
CREATE TABLE public.ai_usage (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  user_id         uuid NOT NULL,
  job             text NOT NULL,
  model           text NOT NULL,
  ok              boolean NOT NULL DEFAULT true,
  input_tokens    integer NOT NULL DEFAULT 0,
  output_tokens   integer NOT NULL DEFAULT 0,
  cost_usd        numeric(12, 6) NOT NULL DEFAULT 0,
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_usage_user_day ON public.ai_usage (user_id, created_at DESC);
CREATE INDEX idx_ai_usage_org_day ON public.ai_usage (organization_id, created_at DESC);

ALTER TABLE public.ai_usage ENABLE ROW LEVEL SECURITY;
-- no insert/update/delete policies: only the server function (service role) writes
CREATE POLICY "ai_usage: own calls" ON public.ai_usage FOR SELECT
  USING (organization_id = (SELECT public.get_my_org_id()) AND user_id = auth.uid());
CREATE POLICY "ai_usage: admins read all" ON public.ai_usage FOR SELECT
  USING (organization_id = (SELECT public.get_my_org_id()) AND public.has_permission_anywhere('ai.analysis'));

SELECT public.add_tenant_guard('ai_usage');

NOTIFY pgrst, 'reload schema';
