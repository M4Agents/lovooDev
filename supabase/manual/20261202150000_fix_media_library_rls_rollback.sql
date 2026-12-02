-- Rollback manual. Restaura as policies lidas em 02/12/2026.
-- Não fica em supabase/migrations.

BEGIN;

DROP TRIGGER IF EXISTS company_folders_reject_system_flag_change ON public.company_folders;
DROP FUNCTION IF EXISTS public.company_folders_reject_system_flag_change();

DROP POLICY IF EXISTS company_folders_select_library_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_insert_library_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_update_library_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_delete_admin_access ON public.company_folders;

CREATE POLICY company_folders_isolation
  ON public.company_folders
  FOR ALL
  USING ((company_id = ((auth.jwt() ->> 'company_id'::text))::uuid));

DROP POLICY IF EXISTS lead_media_select_library_access ON public.lead_media_unified;

CREATE POLICY lead_media_select_company_isolation
  ON public.lead_media_unified
  FOR SELECT
  USING ((company_id = ((auth.jwt() ->> 'company_id'::text))::uuid));

COMMIT;
