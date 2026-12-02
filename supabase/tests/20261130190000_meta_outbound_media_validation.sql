-- Validação transacional da migration 20261130190000.
-- Executar numa única sessão, sem COMMIT.
-- Não cria objeto de storage e não altera policies.
-- Ordem: este pré-check, o SQL integral da migration, o pós-check, ROLLBACK.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mwi_company_id_id_unique' AND contype = 'u'
      AND conrelid = 'public.meta_whatsapp_instances'::regclass
  ) THEN
    RAISE EXCEPTION 'fk prerequisito ausente: mwi_company_id_id_unique';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mc_company_instance_id_unique' AND contype = 'u'
      AND conrelid = 'public.meta_conversations'::regclass
  ) THEN
    RAISE EXCEPTION 'fk prerequisito ausente: mc_company_instance_id_unique';
  END IF;
  IF to_regprocedure('public.update_updated_at_column()') IS NULL THEN
    RAISE EXCEPTION 'trigger function ausente: public.update_updated_at_column()';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage' AND c.relname = 'objects'
      AND pol.polname = 'meta_chat_media_no_direct_access'
      AND pol.polcmd = '*'
      AND pg_get_expr(pol.polqual, pol.polrelid) LIKE '%meta-chat-media%'
      AND pg_get_expr(pol.polwithcheck, pol.polrelid) LIKE '%meta-chat-media%'
  ) THEN
    RAISE EXCEPTION 'policy restritiva do bucket ausente ou alterada';
  END IF;
END $$;

-- Aqui entra exclusivamente o SQL de
-- supabase/migrations/20261130190000_meta_outbound_media_operations.sql

-- Pós-check. Falha interrompe a transação; o cliente deve enviar ROLLBACK.
DO $$
DECLARE
  grants_ok boolean;
BEGIN
  IF to_regclass('public.meta_outbound_media_operations') IS NULL THEN
    RAISE EXCEPTION 'migration nao foi incluida nesta transacao';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'meta_outbound_media_operations' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS desligado';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'meta_outbound_media_operations'
  ) THEN
    RAISE EXCEPTION 'policy inesperada na tabela de operacoes';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'momo_update_updated_at' AND tgrelid = 'public.meta_outbound_media_operations'::regclass
  ) THEN
    RAISE EXCEPTION 'trigger ausente';
  END IF;
  IF (
    SELECT count(*) FROM pg_constraint
    WHERE conrelid = 'public.meta_outbound_media_operations'::regclass
      AND conname IN (
        'momo_company_fk', 'momo_company_instance_fk', 'momo_company_instance_conversation_fk',
        'momo_company_operation_unique', 'momo_company_object_unique',
        'momo_status_check', 'momo_status_coherence_check', 'momo_object_key_check'
      )
  ) <> 8 THEN
    RAISE EXCEPTION 'constraints obrigatorias ausentes';
  END IF;

  SELECT
    has_table_privilege('anon', 'public.meta_outbound_media_operations', 'SELECT,INSERT,UPDATE,DELETE') = false
    AND has_table_privilege('authenticated', 'public.meta_outbound_media_operations', 'SELECT,INSERT,UPDATE,DELETE') = false
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'SELECT')
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'INSERT')
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'UPDATE')
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'DELETE')
  INTO grants_ok;
  IF grants_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'grants divergentes';
  END IF;
END $$;

DO $$
BEGIN
  INSERT INTO public.meta_outbound_media_operations (
    company_id, operation_id, user_id, instance_id, conversation_id, object_key,
    original_filename, mime_type, file_type, size_bytes, status
  ) VALUES (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'biblioteca/companies/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/meta-outbound/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/media.jpg',
    'foto.jpg', 'image/jpeg', 'image', 4, 'upload_authorized'
  );
  RAISE EXCEPTION 'FK composta nao rejeitou identidade sintetica';
EXCEPTION
  WHEN foreign_key_violation THEN
    NULL;
END $$;

ROLLBACK;

-- Teste controlado do upload assinado. Fora da transação. Não executar nesta etapa.
-- Pré-condição: migration ainda não aplicada; a policy atual permanece.
-- 1. service_role cria URL assinada com upsert ausente/false para uma chave descartável
--    biblioteca/companies/<company>/meta-outbound/<uuid>/media.jpg, de no máximo alguns bytes.
-- 2. PUT da URL com x-upsert: false cria o objeto. Repetir o mesmo PUT deve falhar.
-- 3. Repetir o mesmo token com x-upsert: true também deve falhar. Se retornar 2xx, interromper:
--    não enfraquecer a policy e não aplicar a migration.
-- 4. PUT sem token e insert direto como anon/authenticated devem falhar.
-- 5. Remover somente a chave descartável no fim do teste. Não tocar objetos reais.
