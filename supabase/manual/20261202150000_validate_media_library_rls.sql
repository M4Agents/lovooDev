-- Executar este arquivo inteiro, uma vez, no SQL Editor.
-- A criação de empresa insere Marketing, Produtos, Documentos e Templates.
-- O índice único (company_id, path) já existe e não é recriado aqui.
-- company_id permanece com private.enforce_media_company_id_immutable.
-- Este arquivo não confirma a transação.
-- O marcador só sai se os cenários e as fixtures existirem antes do ROLLBACK.
-- Depois do ROLLBACK, o resultado distinto é ROLLBACK_CONFIRMED.
-- Uma linha isolada não representa sucesso.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '60s';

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

CREATE OR REPLACE FUNCTION public.company_folders_reject_system_flag_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.is_system_folder IS DISTINCT FROM OLD.is_system_folder THEN
    RAISE EXCEPTION 'system folder flag is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS company_folders_reject_system_flag_change ON public.company_folders;
CREATE TRIGGER company_folders_reject_system_flag_change
  BEFORE UPDATE ON public.company_folders
  FOR EACH ROW
  EXECUTE FUNCTION public.company_folders_reject_system_flag_change();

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

INSERT INTO auth.users (id) VALUES
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003'),
  ('00000000-0000-4000-8000-000000000004'),
  ('00000000-0000-4000-8000-000000000005'),
  ('00000000-0000-4000-8000-000000000006'),
  ('00000000-0000-4000-8000-000000000007'),
  ('00000000-0000-4000-8000-000000000008'),
  ('00000000-0000-4000-8000-000000000009'),
  ('00000000-0000-4000-8000-00000000000a'),
  ('00000000-0000-4000-8000-00000000000b'),
  ('00000000-0000-4000-8000-00000000000c'),
  ('00000000-0000-4000-8000-00000000000d');

INSERT INTO public.companies (id, name, company_type) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'fixture-parent', 'parent'),
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-child-a', 'client'),
  ('00000000-0000-4000-8000-0000000000b2', 'fixture-child-b', 'client');

UPDATE public.companies
   SET parent_company_id = '00000000-0000-4000-8000-0000000000a1'
 WHERE id IN (
   '00000000-0000-4000-8000-0000000000b1',
   '00000000-0000-4000-8000-0000000000b2'
 );

INSERT INTO public.company_users (user_id, company_id, role, is_active) VALUES
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000b1', 'seller', true),
  ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-0000000000b2', 'seller', true),
  ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-0000000000b1', 'seller', false),
  ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-0000000000b1', 'partner', true),
  ('00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-0000000000b1', 'partner', true),
  ('00000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-0000000000a1', 'super_admin', true),
  ('00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-0000000000a1', 'admin', true),
  ('00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-0000000000a1', 'partner', true),
  ('00000000-0000-4000-8000-000000000009', '00000000-0000-4000-8000-0000000000a1', 'partner', true),
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000b1', 'admin', true),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-0000000000b1', 'manager', true),
  ('00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-0000000000b1', 'system_admin', true),
  ('00000000-0000-4000-8000-00000000000d', '00000000-0000-4000-8000-0000000000a1', 'system_admin', true);

INSERT INTO public.partner_company_assignments
  (partner_user_id, company_id, assigned_by, is_active)
VALUES
  ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000006', true),
  ('00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000006', true);

INSERT INTO public.company_folders (company_id, name, path, is_system_folder) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-a', '/fixture-a', false),
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-system', '/chat', true),
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-sysadmin', '/fixture-sysadmin', false),
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-parent-sysadmin', '/fixture-parent-sysadmin', false),
  ('00000000-0000-4000-8000-0000000000b2', 'fixture-b', '/fixture-b', false);

INSERT INTO public.lead_media_unified
  (company_id, s3_key, original_filename, file_type, mime_type, file_size)
VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'fixture/a', 'a.txt', 'document', 'text/plain', 1),
  ('00000000-0000-4000-8000-0000000000b2', 'fixture/b', 'b.txt', 'document', 'text/plain', 1);

DO $$
BEGIN
  IF position('company_id' IN pg_get_functiondef('public.company_folders_reject_system_flag_change'::regproc)) > 0 THEN
    RAISE EXCEPTION 'proteção nova ainda trata company_id';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_trigger
     WHERE tgname = 'zzz_enforce_media_company_id_immutable'
       AND tgrelid = 'public.company_folders'::regclass
       AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'trigger existente de company_id ausente';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = 'public'
       AND indexname = 'unique_company_path'
  ) THEN
    RAISE EXCEPTION 'indice unique_company_path ausente';
  END IF;
END $$;

CREATE TEMP TABLE validation_passed (
  scenario text PRIMARY KEY
);
GRANT SELECT, INSERT ON validation_passed TO authenticated, anon;

CREATE TEMP TABLE fixture_expect (
  user_id uuid,
  company_id uuid,
  allowed boolean
);

INSERT INTO fixture_expect VALUES
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000b2', false),
  ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-0000000000b1', false),
  ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-0000000000b1', false),
  ('00000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-0000000000b1', false),
  ('00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-000000000009', '00000000-0000-4000-8000-0000000000b1', false),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-0000000000b2', false),
  ('00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-00000000000d', '00000000-0000-4000-8000-0000000000b1', true),
  ('00000000-0000-4000-8000-00000000000d', '00000000-0000-4000-8000-0000000000b2', true);

DO $$
DECLARE
  row_expect record;
  actual boolean;
BEGIN
  FOR row_expect IN SELECT * FROM fixture_expect LOOP
    PERFORM set_config('request.jwt.claim.sub', row_expect.user_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    actual := public.auth_user_can_insert_company_library(row_expect.company_id);
    IF actual IS DISTINCT FROM row_expect.allowed THEN
      RAISE EXCEPTION 'matriz divergente user % company % esperado % obtido %',
        row_expect.user_id, row_expect.company_id, row_expect.allowed, actual;
    END IF;
  END LOOP;
  INSERT INTO validation_passed(scenario) VALUES ('matriz-escopo');
  RAISE NOTICE 'OK: matriz de escopo';
  RAISE NOTICE 'OK: membership inativo';
  RAISE NOTICE 'OK: partner com e sem atribuicao';
  RAISE NOTICE 'OK: hierarquia parent/client';
END $$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

DO $$
DECLARE
  seen_folders integer;
  seen_files integer;
  standard_names text[] := ARRAY['Marketing', 'Produtos', 'Documentos', 'Templates'];
BEGIN
  SELECT count(*) INTO seen_folders
    FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = ANY (standard_names)
     AND is_system_folder IS NOT TRUE;
  IF seen_folders <> 4 THEN
    RAISE EXCEPTION 'pastas padrão divergentes %', seen_folders;
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('pastas-padrao');
  RAISE NOTICE 'OK: quatro pastas padrao';

  SELECT count(*) INTO seen_folders
    FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  SELECT count(*) INTO seen_files
    FROM public.lead_media_unified
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  IF seen_folders <> 8 OR seen_files <> 1 THEN
    RAISE EXCEPTION 'SELECT autorizado divergente folders % files %', seen_folders, seen_files;
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('select-autorizado');
  RAISE NOTICE 'OK: select autorizado';

  SELECT count(*) INTO seen_folders
    FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b2';
  IF seen_folders <> 0 THEN
    RAISE EXCEPTION 'SELECT cross-tenant retornou %', seen_folders;
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('isolamento');
  RAISE NOTICE 'OK: isolamento cross-tenant';

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000003', true);
  SELECT count(*) INTO seen_folders
    FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  IF seen_folders <> 0 THEN
    RAISE EXCEPTION 'membership inativo viu pastas %', seen_folders;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  INSERT INTO validation_passed(scenario) VALUES ('membership-inativo-rls');
  RAISE NOTICE 'OK: membership inativo sem linhas';

  BEGIN
    INSERT INTO public.company_folders (company_id, name, path)
    VALUES ('00000000-0000-4000-8000-0000000000b1', 'Marketing duplicado', '/marketing');
    RAISE EXCEPTION 'path duplicado foi aceito';
  EXCEPTION
    WHEN unique_violation THEN
      INSERT INTO validation_passed(scenario) VALUES ('constraint-path');
      RAISE NOTICE 'OK: path duplicado rejeitado pela constraint; concorrencia entre sessoes nao executada';
  END;

  INSERT INTO public.company_folders (company_id, name, path, is_system_folder)
  VALUES ('00000000-0000-4000-8000-0000000000b1', 'criada-seller', '/criada-seller', false);

  UPDATE public.company_folders
     SET description = 'alterada'
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seller não atualizou a própria pasta';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('insert-update');
  RAISE NOTICE 'OK: insert e update autorizados';

  UPDATE public.company_folders
     SET description = 'sistema'
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND is_system_folder IS TRUE;
  IF FOUND THEN
    RAISE EXCEPTION 'seller alterou pasta de sistema';
  END IF;

  BEGIN
    UPDATE public.company_folders
       SET company_id = '00000000-0000-4000-8000-0000000000b2'
     WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
       AND name = 'criada-seller';
    RAISE EXCEPTION 'seller transferiu pasta para outra empresa';
  EXCEPTION
    WHEN check_violation THEN
      INSERT INTO validation_passed(scenario) VALUES ('company-id');
      RAISE NOTICE 'OK: company_id imutavel';
  END;

  BEGIN
    UPDATE public.company_folders
       SET is_system_folder = true
     WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
       AND name = 'criada-seller';
    RAISE EXCEPTION 'seller alterou a proteção de sistema';
  EXCEPTION
    WHEN insufficient_privilege THEN
      INSERT INTO validation_passed(scenario) VALUES ('system-flag');
      RAISE NOTICE 'OK: is_system_folder imutavel';
  END;

  BEGIN
    INSERT INTO public.company_folders (company_id, name, path, is_system_folder)
    VALUES ('00000000-0000-4000-8000-0000000000b1', 'sistema-falso', '/sistema-falso', true);
    RAISE EXCEPTION 'seller criou pasta de sistema';
  EXCEPTION
    WHEN insufficient_privilege THEN
      INSERT INTO validation_passed(scenario) VALUES ('sistema-protegido');
      RAISE NOTICE 'OK: pasta de sistema protegida';
  END;

  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  IF FOUND THEN
    RAISE EXCEPTION 'DELETE de pasta foi autorizado para seller';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-seller');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000004', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF FOUND THEN
    RAISE EXCEPTION 'partner com atribuição excluiu pasta';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-partner');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000007', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF FOUND THEN
    RAISE EXCEPTION 'admin da pai excluiu pasta da filha';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-admin-pai');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000b', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF FOUND THEN
    RAISE EXCEPTION 'manager excluiu pasta';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-manager');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND is_system_folder IS TRUE;
  IF FOUND THEN
    RAISE EXCEPTION 'admin excluiu pasta de sistema';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-sistema-admin');

  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin da empresa não excluiu a pasta';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-admin');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000c', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND is_system_folder IS TRUE;
  IF FOUND THEN
    RAISE EXCEPTION 'system_admin excluiu pasta de sistema';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-system-admin-sistema');

  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'fixture-sysadmin';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'system_admin da empresa não excluiu a pasta';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-system-admin');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000d', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'fixture-parent-sysadmin';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'system_admin da pai não excluiu a pasta da filha';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-system-admin-pai');

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000006', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'fixture-a';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'super_admin da pai não excluiu a pasta da filha';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('delete-super-pai');
  RAISE NOTICE 'OK: delete conforme matriz';

  DELETE FROM public.lead_media_unified
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  IF FOUND THEN
    RAISE EXCEPTION 'DELETE de arquivo foi autorizado';
  END IF;
END $$;

SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);

DO $$
DECLARE
  seen integer;
BEGIN
  SELECT count(*) INTO seen FROM public.company_folders;
  IF seen <> 0 THEN
    RAISE EXCEPTION 'usuário desconhecido viu pastas';
  END IF;
  SELECT count(*) INTO seen FROM public.lead_media_unified;
  IF seen <> 0 THEN
    RAISE EXCEPTION 'usuário desconhecido viu arquivos';
  END IF;
  INSERT INTO validation_passed(scenario) VALUES ('desconhecido');
  RAISE NOTICE 'OK: usuario desconhecido sem linhas';
END $$;

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
SELECT set_config('request.jwt.claim.role', 'anon', true);

DO $$
DECLARE
  seen integer;
BEGIN
  BEGIN
    SELECT count(*) INTO seen FROM public.company_folders;
    IF seen <> 0 THEN
      RAISE EXCEPTION 'anon viu company_folders %', seen;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  BEGIN
    INSERT INTO public.company_folders (company_id, name, path, is_system_folder)
    VALUES ('00000000-0000-4000-8000-0000000000b1', 'anon', '/anon', false);
    RAISE EXCEPTION 'anon inseriu company_folders';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;
  INSERT INTO validation_passed(scenario) VALUES ('anon-folders');
  RAISE NOTICE 'OK: anon sem acesso a company_folders';
END $$;

DO $$
DECLARE
  seen integer;
BEGIN
  BEGIN
    SELECT count(*) INTO seen FROM public.lead_media_unified;
    IF seen <> 0 THEN
      RAISE EXCEPTION 'anon viu lead_media_unified %', seen;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  BEGIN
    INSERT INTO public.lead_media_unified
      (company_id, s3_key, original_filename, file_type, mime_type, file_size)
    VALUES
      ('00000000-0000-4000-8000-0000000000b1', 'fixture/anon', 'anon.txt', 'document', 'text/plain', 1);
    RAISE EXCEPTION 'anon inseriu lead_media_unified';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;
  INSERT INTO validation_passed(scenario) VALUES ('anon-media');
  RAISE NOTICE 'OK: anon sem acesso a lead_media_unified';
END $$;

RESET ROLE;

DO $$
DECLARE
  required text[] := ARRAY[
    'matriz-escopo', 'pastas-padrao', 'select-autorizado', 'isolamento',
    'membership-inativo-rls', 'constraint-path', 'insert-update', 'company-id',
    'system-flag', 'sistema-protegido', 'delete-seller', 'delete-partner',
    'delete-admin-pai', 'delete-manager', 'delete-sistema-admin', 'delete-admin',
    'delete-system-admin-sistema', 'delete-system-admin', 'delete-system-admin-pai',
    'delete-super-pai', 'desconhecido', 'anon-folders', 'anon-media'
  ];
  missing text;
BEGIN
  SELECT string_agg(item, ', ' ORDER BY item) INTO missing
    FROM unnest(required) AS item
   WHERE NOT EXISTS (
     SELECT 1 FROM validation_passed WHERE scenario = item
   );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'cenários ausentes: %', missing;
  END IF;
  IF (SELECT count(*) FROM validation_passed) <> cardinality(required) THEN
    RAISE EXCEPTION 'quantidade de cenários divergente';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'company_folders'
       AND policyname = 'company_folders_select_library_access'
  ) THEN
    RAISE EXCEPTION 'policy nova ausente antes do rollback';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users
     WHERE id = '00000000-0000-4000-8000-000000000001'
  ) THEN
    RAISE EXCEPTION 'fixture ausente antes do rollback';
  END IF;
END $$;

SELECT 'VALIDATION_OK_ROLLBACK' AS marker
 WHERE (SELECT count(*) FROM validation_passed) = 23
   AND EXISTS (
     SELECT 1 FROM pg_policies
      WHERE policyname = 'company_folders_select_library_access'
   )
   AND EXISTS (
     SELECT 1 FROM auth.users
      WHERE id = '00000000-0000-4000-8000-000000000001'
   );

ROLLBACK;

SELECT CASE
  WHEN EXISTS (
    SELECT 1 FROM pg_policies
     WHERE policyname = 'company_folders_select_library_access'
  ) OR EXISTS (
    SELECT 1 FROM auth.users
     WHERE id = '00000000-0000-4000-8000-000000000001'
  ) OR EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname = 'company_folders_reject_system_flag_change'
       AND NOT tgisinternal
  )
  THEN 'ROLLBACK_FAILED'
  WHEN EXISTS (
    SELECT 1 FROM pg_policies
     WHERE policyname = 'company_folders_isolation'
  )
  THEN 'ROLLBACK_CONFIRMED'
  ELSE 'ROLLBACK_UNVERIFIED'
END AS rollback_result;
