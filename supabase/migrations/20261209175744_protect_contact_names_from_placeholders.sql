-- FASE-2A
-- Impede que um placeholder substitua nome válido nos UPDATEs de
-- chat_contacts.name e chat_conversations.contact_name.
-- Não altera os INSERTs, o bloco de leads, os helpers globais nem dados existentes.
-- "Lead sem nome" fica fora da condição de nome real somente nestes UPDATEs.
-- Não aplicar no projeto etzdsywunlpbgxkphuil até aprovação específica.
-- CREATE OR REPLACE com a mesma assinatura preserva OID, owner e ACL.
-- Não há DROP FUNCTION, GRANT nem REVOKE.
-- O timestamp do arquivo é provisório. O SQL não consulta esse timestamp.

DO $fase2a$
DECLARE
  c_signature constant text := 'public.process_webhook_message_safe(uuid,uuid,text,text,text,text,text,text,text,text,text)';
  c_identity constant text := 'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text, p_profile_picture_url text, p_media_url text, p_reply_to_uazapi_message_id text';
  c_defaults constant text := 'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_media_url text DEFAULT NULL::text, p_reply_to_uazapi_message_id text DEFAULT NULL::text';
  c_old_md5 constant text := '2df86e527eb36e0cdfc7b923d4fb5511';
  c_new_md5 constant text := '8b5195cf46ab288b4ae8658db346372d';
  c_phase1_md5 constant text := '92bc81821cb1b467c20ff3c91240fe50';
  c_expected_oid constant oid := 376967;
  v_oid oid;
  v_ok boolean;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  SELECT count(*) = 1 INTO v_ok
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'process_webhook_message_safe';
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2A precheck: overload divergente';
  END IF;

  v_oid := c_signature::regprocedure;
  IF v_oid IS DISTINCT FROM c_expected_oid THEN
    RAISE EXCEPTION 'FASE-2A precheck: oid % diferente de %', v_oid, c_expected_oid;
  END IF;

  SELECT
        p.prosecdef
    AND r.rolname = 'postgres'
    AND l.lanname = 'plpgsql'
    AND p.prokind = 'f'
    AND p.provolatile = 'v'
    AND NOT p.proisstrict
    AND NOT p.proretset
    AND NOT p.proleakproof
    AND pg_get_function_result(p.oid) = 'jsonb'
    AND p.proconfig = ARRAY['search_path=public']
    AND md5(p.prosrc) = c_old_md5
    AND strpos(p.prosrc, 'invalid_request') > 0
    AND pg_get_function_identity_arguments(p.oid) = c_identity
    AND pg_get_function_arguments(p.oid) = c_defaults
    INTO v_ok
  FROM pg_proc AS p
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE p.oid = v_oid;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2A precheck: definicao ou propriedades divergentes';
  END IF;

  IF (
    SELECT count(*) FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid))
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
  OR has_function_privilege('authenticator', v_oid, 'execute')
  OR NOT has_function_privilege('service_role', v_oid, 'execute')
  OR NOT has_function_privilege('postgres', v_oid, 'execute')
  THEN
    RAISE EXCEPTION 'FASE-2A precheck: ACL da SEC-01B divergente';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS t
    JOIN pg_proc AS sp ON sp.oid = t.tgfoid
    WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
      AND NOT t.tgisinternal
      AND t.tgenabled = 'O'
      AND NOT sp.prosecdef
      AND md5(sp.prosrc) = c_phase1_md5
  ) THEN
    RAISE EXCEPTION 'FASE-2A precheck: Fase 1 divergente';
  END IF;

  EXECUTE $fase2a_sql$
CREATE OR REPLACE FUNCTION public.process_webhook_message_safe(p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_media_url text DEFAULT NULL::text, p_reply_to_uazapi_message_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_contact_id          uuid;
  v_conversation_id     uuid;
  v_message_id          uuid;
  v_lead_id             INTEGER;
  v_responsible_user_id uuid;
  v_lead_resolved       BOOLEAN := false;
  v_lead_created        BOOLEAN := false;
  v_reply_message_id    uuid    := NULL;
  v_phone_normalized    text;
  v_result              jsonb;
  v_current_photo_url   text;
  v_is_cdn_photo        boolean;
BEGIN
  IF p_company_id IS NULL
     OR p_instance_id IS NULL
     OR p_phone_number IS NULL
     OR btrim(p_phone_number) = ''
  THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'invalid_request'
    );
  END IF;

  PERFORM 1
  FROM public.whatsapp_life_instances
  WHERE id = p_instance_id
    AND company_id = p_company_id
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'invalid_request'
    );
  END IF;

  RAISE LOG 'process_webhook_message_safe: Iniciando processamento para empresa % telefone %', p_company_id, p_phone_number;

  IF p_uazapi_message_id IS NOT NULL THEN
    SELECT cm.id, cc.id, cc.lead_id
    INTO v_message_id, v_conversation_id, v_lead_id
    FROM chat_messages cm
    JOIN chat_conversations cc ON cc.id = cm.conversation_id
    WHERE cm.uazapi_message_id = p_uazapi_message_id
      AND cm.company_id        = p_company_id
    LIMIT 1;

    IF v_message_id IS NOT NULL THEN
      UPDATE chat_conversations
      SET last_message_at = NOW(), updated_at = NOW()
      WHERE id = v_conversation_id;

      RETURN jsonb_build_object(
        'success',         true,
        'message',         'Mensagem já registrada (deduplicada)',
        'contact_id',      NULL,
        'conversation_id', v_conversation_id,
        'message_id',      v_message_id,
        'lead_id',         v_lead_id,
        'lead_created',    false,
        'media_url',       p_media_url,
        'deduplicated',    true
      );
    END IF;
  END IF;

  IF p_reply_to_uazapi_message_id IS NOT NULL THEN
    SELECT id INTO v_reply_message_id
    FROM chat_messages
    WHERE uazapi_message_id = p_reply_to_uazapi_message_id
      AND company_id        = p_company_id
    LIMIT 1;
  END IF;

  SELECT id, profile_picture_url
  INTO v_contact_id, v_current_photo_url
  FROM chat_contacts
  WHERE phone_number = p_phone_number
    AND company_id   = p_company_id;

  IF v_contact_id IS NULL THEN
    INSERT INTO chat_contacts (
      company_id, phone_number, name, profile_picture_url,
      total_messages, tags, custom_fields, created_at, updated_at
    ) VALUES (
      p_company_id, p_phone_number, p_sender_name, p_profile_picture_url,
      0, '{}', '{}', NOW(), NOW()
    ) RETURNING id INTO v_contact_id;
  ELSE
    v_is_cdn_photo := (
      v_current_photo_url IS NULL
      OR v_current_photo_url LIKE '%pps.whatsapp.net%'
      OR v_current_photo_url LIKE '%mmg.whatsapp.net%'
    );

    UPDATE chat_contacts
    SET
      name                = CASE
                             WHEN public.lead_name_is_real(name)
                                  AND btrim(name) IS DISTINCT FROM 'Lead sem nome'
                                  AND NOT (
                                    public.lead_name_is_real(p_sender_name)
                                    AND btrim(p_sender_name) IS DISTINCT FROM 'Lead sem nome'
                                  )
                             THEN name
                             WHEN public.lead_name_is_real(p_sender_name)
                                  AND btrim(p_sender_name) IS DISTINCT FROM 'Lead sem nome'
                             THEN btrim(p_sender_name)
                             ELSE name
                           END,
      profile_picture_url = CASE
                              WHEN v_is_cdn_photo THEN COALESCE(p_profile_picture_url, profile_picture_url)
                              ELSE profile_picture_url
                            END,
      updated_at          = NOW()
    WHERE id = v_contact_id;
  END IF;

  v_phone_normalized := public.canonicalize_br_mobile_phone(p_phone_number);

  SELECT id INTO v_lead_id
  FROM leads
  WHERE company_id = p_company_id
    AND deleted_at IS NULL
    AND (
      phone_normalized = v_phone_normalized
      OR public.canonicalize_br_mobile_phone(phone) = v_phone_normalized
    )
  LIMIT 1;

  IF v_lead_id IS NOT NULL THEN
    v_lead_resolved := true;

    SELECT l.responsible_user_id INTO v_responsible_user_id
    FROM   leads l
    WHERE  l.id         = v_lead_id
      AND  l.deleted_at IS NULL
      AND  l.responsible_user_id IS NOT NULL
      AND  EXISTS (
             SELECT 1
             FROM   company_users cu
             WHERE  cu.user_id    = l.responsible_user_id
               AND  cu.company_id = l.company_id
               AND  cu.is_active  = true
           );

    IF public.lead_name_is_real(p_sender_name) THEN
      UPDATE leads
      SET name = btrim(p_sender_name)
      WHERE id = v_lead_id
        AND company_id = p_company_id
        AND deleted_at IS NULL
        AND public.lead_name_is_placeholder(name);
    END IF;
  END IF;

  SELECT id INTO v_conversation_id
  FROM chat_conversations
  WHERE company_id  = p_company_id
    AND instance_id = p_instance_id
    AND (
      contact_phone = p_phone_number
      OR public.canonicalize_br_mobile_phone(contact_phone) = v_phone_normalized
    )
  ORDER BY
    CASE WHEN contact_phone = p_phone_number THEN 0 ELSE 1 END
  LIMIT 1;

  IF v_conversation_id IS NULL THEN
    INSERT INTO chat_conversations (
      company_id, instance_id, contact_phone, contact_name, lead_id,
      assigned_to,
      last_message_at, unread_count, status, created_at, updated_at
    ) VALUES (
      p_company_id, p_instance_id, p_phone_number, p_sender_name, v_lead_id,
      v_responsible_user_id,
      NOW(), CASE WHEN p_direction = 'inbound' THEN 1 ELSE 0 END,
      'active', NOW(), NOW()
    ) RETURNING id INTO v_conversation_id;
  ELSE
    UPDATE chat_conversations
    SET
      contact_name    = CASE
                          WHEN public.lead_name_is_real(contact_name)
                               AND btrim(contact_name) IS DISTINCT FROM 'Lead sem nome'
                               AND NOT (
                                 public.lead_name_is_real(p_sender_name)
                                 AND btrim(p_sender_name) IS DISTINCT FROM 'Lead sem nome'
                               )
                          THEN contact_name
                          WHEN public.lead_name_is_real(p_sender_name)
                               AND btrim(p_sender_name) IS DISTINCT FROM 'Lead sem nome'
                          THEN btrim(p_sender_name)
                          ELSE contact_name
                        END,
      lead_id         = COALESCE(lead_id, v_lead_id),
      assigned_to     = CASE
                          WHEN v_lead_resolved
                           AND assigned_to IS DISTINCT FROM v_responsible_user_id
                          THEN v_responsible_user_id
                          ELSE assigned_to
                        END,
      last_message_at = NOW(),
      unread_count    = CASE
        WHEN p_direction = 'inbound' THEN unread_count + 1
        ELSE unread_count
      END,
      updated_at      = NOW()
    WHERE id = v_conversation_id;
  END IF;

  INSERT INTO chat_messages (
    conversation_id, company_id, instance_id, message_type, content, media_url,
    direction, status, uazapi_message_id, reply_to_message_id, timestamp, created_at, updated_at
  ) VALUES (
    v_conversation_id, p_company_id, p_instance_id, p_message_type, p_content, p_media_url,
    p_direction, 'sent', p_uazapi_message_id, v_reply_message_id, NOW(), NOW(), NOW()
  ) RETURNING id INTO v_message_id;

  RETURN jsonb_build_object(
    'success',         true,
    'message',         'Mensagem processada com sucesso via webhook seguro',
    'contact_id',      v_contact_id,
    'conversation_id', v_conversation_id,
    'message_id',      v_message_id,
    'lead_id',         v_lead_id,
    'lead_created',    v_lead_created,
    'media_url',       p_media_url
  );

EXCEPTION
  WHEN OTHERS THEN
    RAISE LOG 'process_webhook_message_safe: ERRO - %', SQLERRM;
    RETURN jsonb_build_object(
      'success', false,
      'error',   SQLERRM,
      'message', 'Erro ao processar mensagem via webhook seguro'
    );
END;
$function$
$fase2a_sql$;

  SELECT
        p.oid = c_expected_oid
    AND p.prosecdef
    AND r.rolname = 'postgres'
    AND l.lanname = 'plpgsql'
    AND p.prokind = 'f'
    AND p.provolatile = 'v'
    AND pg_get_function_result(p.oid) = 'jsonb'
    AND p.proconfig = ARRAY['search_path=public']
    AND md5(p.prosrc) = c_new_md5
    AND strpos(p.prosrc, 'btrim(name) IS DISTINCT FROM ''Lead sem nome''') > 0
    AND strpos(p.prosrc, 'btrim(contact_name) IS DISTINCT FROM ''Lead sem nome''') > 0
    AND strpos(p.prosrc, 'COALESCE(NULLIF(p_sender_name, ''''), name)') = 0
    AND strpos(p.prosrc, 'COALESCE(NULLIF(p_sender_name, ''''), contact_name)') = 0
    AND strpos(p.prosrc, 'invalid_request') > 0
    AND strpos(p.prosrc, 'invalid_request') < strpos(p.prosrc, 'p_uazapi_message_id IS NOT NULL')
    AND strpos(p.prosrc, 'whatsapp_life_instances') < strpos(p.prosrc, 'p_uazapi_message_id IS NOT NULL')
    AND pg_get_function_identity_arguments(p.oid) = c_identity
    AND pg_get_function_arguments(p.oid) = c_defaults
    INTO v_ok
  FROM pg_proc AS p
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE p.oid = c_signature::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2A postcheck: funcao resultante divergente';
  END IF;

  IF (
    SELECT count(*) FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = c_expected_oid))
  ) <> 2
  OR (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = c_expected_oid)) AS a
    JOIN pg_roles AS gr ON gr.oid = a.grantee
    JOIN pg_roles AS gtor ON gtor.oid = a.grantor
    WHERE a.privilege_type = 'EXECUTE'
      AND a.is_grantable IS FALSE
      AND gtor.rolname = 'postgres'
      AND gr.rolname IN ('postgres', 'service_role')
  ) <> 2
  OR has_function_privilege('anon', c_expected_oid, 'execute')
  OR has_function_privilege('authenticated', c_expected_oid, 'execute')
  OR has_function_privilege('authenticator', c_expected_oid, 'execute')
  OR NOT has_function_privilege('service_role', c_expected_oid, 'execute')
  OR NOT has_function_privilege('postgres', c_expected_oid, 'execute')
  THEN
    RAISE EXCEPTION 'FASE-2A postcheck: ACL alterada';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS t
    JOIN pg_proc AS sp ON sp.oid = t.tgfoid
    WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
      AND NOT t.tgisinternal
      AND t.tgenabled = 'O'
      AND NOT sp.prosecdef
      AND md5(sp.prosrc) = c_phase1_md5
  ) THEN
    RAISE EXCEPTION 'FASE-2A postcheck: Fase 1 alterada';
  END IF;
END
$fase2a$;
