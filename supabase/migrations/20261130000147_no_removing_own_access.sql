-- ============================================================
-- 147 — nobody removes their own access (2026-11-30, the user)
--   A person signed in removed their own Director access by mistake and was left with none. A role grant can
--   now only be removed by someone else (another manager, director or owner); the app's bin is disabled too.
--   The service (Edge Functions, one-offs: no signed-in user) is not affected.
-- ============================================================

CREATE OR REPLACE FUNCTION public.user_roles_no_self_remove()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND OLD.user_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot remove your own access — ask another manager or director' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_roles_no_self_remove ON public.user_roles;
CREATE TRIGGER trg_user_roles_no_self_remove BEFORE DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.user_roles_no_self_remove();
