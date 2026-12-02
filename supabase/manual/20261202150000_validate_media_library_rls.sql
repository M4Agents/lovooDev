-- Validação transacional. Não executar sem aprovação.
-- psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f 20261202150000_validate_media_library_rls.sql
-- O ROLLBACK apaga fixtures e policies. Nenhum usuário ou dado de cliente permanece.
-- IDs abaixo são fixtures locais desta transação.

\set ON_ERROR_STOP on
BEGIN;
\ir ../migrations/20261202150000_fix_media_library_rls.sql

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
  ('00000000-0000-4000-8000-00000000000a');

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
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-0000000000b1', 'admin', true);

INSERT INTO public.partner_company_assignments
  (partner_user_id, company_id, assigned_by, is_active)
VALUES
  ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000006', true),
  ('00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-000000000006', true);

INSERT INTO public.company_folders (company_id, name, path, is_system_folder) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-a', '/fixture-a', false),
  ('00000000-0000-4000-8000-0000000000b1', 'fixture-system', '/chat', true),
  ('00000000-0000-4000-8000-0000000000b2', 'fixture-b', '/fixture-b', false);

INSERT INTO public.lead_media_unified
  (company_id, s3_key, original_filename, file_type, mime_type, file_size)
VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'fixture/a', 'a.txt', 'document', 'text/plain', 1),
  ('00000000-0000-4000-8000-0000000000b2', 'fixture/b', 'b.txt', 'document', 'text/plain', 1);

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
  ('00000000-0000-4000-8000-000000000009', '00000000-0000-4000-8000-0000000000b1', false);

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
END $$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);

DO $$
DECLARE
  seen_folders integer;
  seen_files integer;
BEGIN
  IF NOT public.auth_user_can_insert_company_library('00000000-0000-4000-8000-0000000000b1') THEN
    RAISE EXCEPTION 'seller autorizado foi recusado';
  END IF;

  SELECT count(*) INTO seen_folders
    FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  SELECT count(*) INTO seen_files
    FROM public.lead_media_unified
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  IF seen_folders <> 2 OR seen_files <> 1 THEN
    RAISE EXCEPTION 'SELECT autorizado divergente folders % files %', seen_folders, seen_files;
  END IF;

  SELECT count(*) INTO seen_folders
    FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b2';
  IF seen_folders <> 0 THEN
    RAISE EXCEPTION 'SELECT cross-tenant retornou %', seen_folders;
  END IF;

  INSERT INTO public.company_folders (company_id, name, path, is_system_folder)
  VALUES ('00000000-0000-4000-8000-0000000000b1', 'criada-seller', '/criada-seller', false);

  UPDATE public.company_folders
     SET description = 'alterada'
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seller não atualizou a própria pasta';
  END IF;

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
    WHEN insufficient_privilege THEN
      NULL;
  END;

  BEGIN
    UPDATE public.company_folders
       SET is_system_folder = true
     WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
       AND name = 'criada-seller';
    RAISE EXCEPTION 'seller alterou a proteção de sistema';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  BEGIN
    INSERT INTO public.company_folders (company_id, name, path, is_system_folder)
    VALUES ('00000000-0000-4000-8000-0000000000b1', 'sistema-falso', '/sistema-falso', true);
    RAISE EXCEPTION 'seller criou pasta de sistema';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
  IF FOUND THEN
    RAISE EXCEPTION 'DELETE de pasta foi autorizado para seller';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000004', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF FOUND THEN
    RAISE EXCEPTION 'partner com atribuição excluiu pasta';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000007', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF FOUND THEN
    RAISE EXCEPTION 'admin da pai excluiu pasta da filha';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-00000000000a', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND is_system_folder IS TRUE;
  IF FOUND THEN
    RAISE EXCEPTION 'admin excluiu pasta de sistema';
  END IF;

  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'criada-seller';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'admin da empresa não excluiu a pasta';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000006', true);
  DELETE FROM public.company_folders
   WHERE company_id = '00000000-0000-4000-8000-0000000000b1'
     AND name = 'fixture-a';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'super_admin da pai não excluiu a pasta da filha';
  END IF;

  BEGIN
    DELETE FROM public.lead_media_unified
     WHERE company_id = '00000000-0000-4000-8000-0000000000b1';
    IF FOUND THEN
      RAISE EXCEPTION 'DELETE de arquivo foi autorizado para seller';
    END IF;
  END;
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
END $$;

ROLLBACK;
