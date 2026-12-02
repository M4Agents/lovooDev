-- Biblioteca. SELECT, INSERT e UPDATE seguem o escopo já exigido pela API.
-- DELETE não usa esse escopo: somente admin da empresa ou super_admin e
-- system_admin da pai. Pasta de sistema não entra em UPDATE nem DELETE.
-- lead_media_unified muda apenas o SELECT. A escrita dessa tabela permanece.
-- Não aplicar sem a validação transacional e aprovação separada.

DROP POLICY IF EXISTS company_folders_isolation ON public.company_folders;
DROP POLICY IF EXISTS company_folders_select_library_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_insert_library_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_update_library_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_delete_admin_access ON public.company_folders;
DROP POLICY IF EXISTS company_folders_insert_legacy_claim ON public.company_folders;
DROP POLICY IF EXISTS company_folders_update_legacy_claim ON public.company_folders;
DROP POLICY IF EXISTS company_folders_delete_legacy_claim ON public.company_folders;

CREATE POLICY company_folders_select_library_access
  ON public.company_folders
  FOR SELECT
  TO authenticated
  USING (public.auth_user_can_insert_company_library(company_id));

CREATE POLICY company_folders_insert_library_access
  ON public.company_folders
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.auth_user_can_insert_company_library(company_id)
    AND is_system_folder IS NOT TRUE
  );

CREATE POLICY company_folders_update_library_access
  ON public.company_folders
  FOR UPDATE
  TO authenticated
  USING (
    public.auth_user_can_insert_company_library(company_id)
    AND is_system_folder IS NOT TRUE
  )
  WITH CHECK (
    public.auth_user_can_insert_company_library(company_id)
    AND is_system_folder IS NOT TRUE
  );

CREATE OR REPLACE FUNCTION public.company_folders_reject_scope_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.is_system_folder IS DISTINCT FROM OLD.is_system_folder THEN
    RAISE EXCEPTION 'company folder scope is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS company_folders_reject_scope_change ON public.company_folders;
CREATE TRIGGER company_folders_reject_scope_change
  BEFORE UPDATE ON public.company_folders
  FOR EACH ROW
  EXECUTE FUNCTION public.company_folders_reject_scope_change();

CREATE POLICY company_folders_delete_admin_access
  ON public.company_folders
  FOR DELETE
  TO authenticated
  USING (
    (
      public.auth_user_is_company_admin(company_id)
      OR public.auth_user_is_parent_admin(company_id)
    )
    AND is_system_folder IS NOT TRUE
  );

DROP POLICY IF EXISTS lead_media_select_company_isolation ON public.lead_media_unified;
DROP POLICY IF EXISTS lead_media_select_library_access ON public.lead_media_unified;

CREATE POLICY lead_media_select_library_access
  ON public.lead_media_unified
  FOR SELECT
  TO authenticated
  USING (public.auth_user_can_insert_company_library(company_id));
