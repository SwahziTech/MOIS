-- ============================================================
-- 151 — "Daily report updated" on the Director view (2026-12-02, the user)
--   A branch's daily report counts as updated whenever something is recorded for that day (production, meter
--   readings). It stays first in Needs you now for each director until THAT director opens it; a later entry for
--   the same day shows it again. This table keeps when each person last opened a branch's report for a day.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.daily_report_seen (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  branch_id       uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  day             date NOT NULL,
  seen_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, branch_id, day)
);
ALTER TABLE public.daily_report_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.daily_report_seen FROM anon;

DROP POLICY IF EXISTS "daily_report_seen: own rows" ON public.daily_report_seen;
CREATE POLICY "daily_report_seen: own rows" ON public.daily_report_seen FOR SELECT
  USING (organization_id = public.get_my_org_id() AND user_id = auth.uid());

-- 148: every company table carries the company guard
SELECT public.add_tenant_guard('daily_report_seen');

-- opening the report marks it read for me (only my own row, only a branch of my company)
CREATE OR REPLACE FUNCTION public.mark_daily_report_seen(p_branch uuid, p_day date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  org uuid := public.get_my_org_id();
BEGIN
  IF auth.uid() IS NULL OR org IS NULL THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch AND organization_id = org) THEN
    RAISE EXCEPTION 'Not your company''s branch' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.daily_report_seen (organization_id, user_id, branch_id, day, seen_at)
    VALUES (org, auth.uid(), p_branch, p_day, now())
  ON CONFLICT (user_id, branch_id, day) DO UPDATE SET seen_at = now();
END;
$$;
REVOKE ALL ON FUNCTION public.mark_daily_report_seen(uuid, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.mark_daily_report_seen(uuid, date) TO authenticated;
