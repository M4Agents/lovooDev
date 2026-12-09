-- =============================================================================
-- CONTINGÊNCIA SEC-01B — NÃO EXECUTAR SEM AUTORIZAÇÃO EXPLÍCITA
-- Não é rollback automático.
-- Não colocar este arquivo em supabase/migrations.
-- Não apaga o registro em supabase_migrations.schema_migrations.
--
-- Restaura somente o EXECUTE retirado de PUBLIC, anon e authenticated em
-- public.process_webhook_message_safe(uuid, uuid, text, text, text, text,
-- text, text, text, text, text).
--
-- A restauração reabre a vulnerabilidade: essas roles voltam a executar
-- a função SECURITY DEFINER.
--
-- Não reverte o código da SEC-01A. O webhook precisa continuar em
-- service_role. Reabrir anon e, ao mesmo tempo, voltar o cliente anônimo
-- são decisões separadas e incompatíveis como rollback combinado.
--
-- Preferir corrigir o consumidor legítimo que ainda dependa da chave
-- publicável. Este script só existe para o caso em que essa correção não
-- puder ser feita e o risco de exposição for explicitamente aceito.
--
-- Executar manualmente, como postgres, no projeto etzdsywunlpbgxkphuil.
-- GRANT ... GRANTED BY postgres reproduz o grantor anterior.
-- Não há WITH GRANT OPTION: a ACL anterior tinha is_grantable = false.
-- As entradas de postgres e service_role não são regravadas.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $sec01b_contingency$
DECLARE
  c_signature constant text := 'public.process_webhook_message_safe(uuid,uuid,text,text,text,text,text,text,text,text,text)';
  c_identity constant text := 'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text, p_profile_picture_url text, p_media_url text, p_reply_to_uazapi_message_id text';
  c_defaults constant text := 'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_media_url text DEFAULT NULL::text, p_reply_to_uazapi_message_id text DEFAULT NULL::text';
  c_md5 constant text := 'f5536539a956911ccf9dcb284a55a54f';
  c_expected_oid constant oid := 376967;
  v_oid oid;
BEGIN
  v_oid := c_signature::regprocedure;

  IF v_oid IS DISTINCT FROM c_expected_oid THEN
    RAISE EXCEPTION 'SEC-01B contingencia: oid % diferente do banco alvo %', v_oid, c_expected_oid;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_roles AS r ON r.oid = p.proowner
    WHERE p.oid = v_oid
      AND r.rolname = 'postgres'
      AND p.prosecdef
      AND md5(p.prosrc) = c_md5
      AND p.proconfig = ARRAY['search_path=public']
      AND pg_get_function_identity_arguments(p.oid) = c_identity
      AND pg_get_function_arguments(p.oid) = c_defaults
  ) THEN
    RAISE EXCEPTION 'SEC-01B contingencia: funcao divergente; nao restaurar ACL';
  END IF;

  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 2
  OR (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
    JOIN pg_roles AS gr ON gr.oid = a.grantee
    JOIN pg_roles AS gtor ON gtor.oid = a.grantor
    WHERE a.privilege_type = 'EXECUTE'
      AND a.is_grantable IS FALSE
      AND gtor.rolname = 'postgres'
      AND gr.rolname IN ('postgres', 'service_role')
  ) <> 2
  OR has_function_privilege('anon', v_oid, 'execute')
  OR has_function_privilege('authenticated', v_oid, 'execute')
  THEN
    RAISE EXCEPTION 'SEC-01B contingencia: ACL atual nao e a ACL restrita da SEC-01B';
  END IF;

  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC GRANTED BY postgres', c_signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon GRANTED BY postgres', c_signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated GRANTED BY postgres', c_signature);

  IF NOT has_function_privilege('anon', v_oid, 'execute')
     OR NOT has_function_privilege('authenticated', v_oid, 'execute')
     OR NOT has_function_privilege('service_role', v_oid, 'execute')
     OR NOT has_function_privilege('postgres', v_oid, 'execute')
     OR NOT EXISTS (
       SELECT 1
       FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
       WHERE a.grantee = 0
         AND a.privilege_type = 'EXECUTE'
         AND a.is_grantable IS FALSE
     )
  THEN
    RAISE EXCEPTION 'SEC-01B contingencia: ACL anterior nao foi restaurada';
  END IF;

  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
    LEFT JOIN pg_roles AS gr ON gr.oid = a.grantee
    JOIN pg_roles AS gtor ON gtor.oid = a.grantor
    WHERE a.privilege_type = 'EXECUTE'
      AND a.is_grantable IS FALSE
      AND gtor.rolname = 'postgres'
      AND (
        a.grantee = 0
        OR gr.rolname IN ('anon', 'authenticated', 'postgres', 'service_role')
      )
  ) <> 5
  OR (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 5
  OR md5((SELECT prosrc FROM pg_proc WHERE oid = v_oid)) IS DISTINCT FROM c_md5
  THEN
    RAISE EXCEPTION 'SEC-01B contingencia: pos-condicao falhou';
  END IF;
END
$sec01b_contingency$;

COMMIT;
