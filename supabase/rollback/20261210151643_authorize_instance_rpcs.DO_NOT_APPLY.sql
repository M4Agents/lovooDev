-- Contingência executável da SEC-02.7. Não aplicar sem autorização específica.
-- Restaura os dez corpos originais e só conclui se o MD5 voltar ao valor conferido.
-- Não devolve EXECUTE a anon, não altera colunas e não mexe na RPC de status.

DO $sec027_rb_pre$
DECLARE
  r record;
BEGIN
  IF to_regprocedure('public.auth_whatsapp_operation_allowed(uuid, text)') IS NULL THEN
    RAISE EXCEPTION 'SEC-02.7 rollback: helper ausente';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
    (194811::oid, 'c3e62e748c39bf75ea5581b356e8f128'),
    (194872::oid, '536c5147d83ba72ddff248713f2e9b29'),
    (195010::oid, '6c628178823b853562d0d2ae89c03969'),
    (195011::oid, '418c2881dd7c5960d0b7b7f20c5d9913'),
    (195012::oid, '6005d6560b357a05a2a5ff9dc09b82d7'),
    (195043::oid, 'c4bda7fa99e9a5ebf2ebccc67417209c'),
    (347451::oid, '480e96682337db10461f87f868f68718'),
    (350757::oid, '713b05297ba236dfcb6bf8e236c90a25'),
    (350758::oid, '878029e12ed41ded86f442c8c8321d74'),
    (350759::oid, '78bbb217f6fc61e45d4e9abc4fdb6692')
    ) AS expected(oid, body_md5)
  LOOP
    IF position('SEC026_GUARD' in (SELECT prosrc FROM pg_proc WHERE oid = r.oid)) = 0
       OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.oid) IS NOT DISTINCT FROM r.body_md5
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = r.oid)
       OR (SELECT proowner::regrole::text FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'postgres'
       OR (SELECT pg_get_function_result(oid) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'jsonb'
    THEN
      RAISE EXCEPTION 'SEC-02.7 rollback: estado inesperado %', r.oid;
    END IF;
  END LOOP;
END
$sec027_rb_pre$;

CREATE OR REPLACE FUNCTION public.check_whatsapp_life_plan_limit(p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plan_limit    INTEGER;
  v_current_count INTEGER;
  v_plan_slug     TEXT;
  v_plan_id       UUID;
  v_can_add       BOOLEAN;
BEGIN
  SELECT c.plan_id, pl.slug, pl.max_whatsapp_instances
  INTO v_plan_id, v_plan_slug, v_plan_limit
  FROM public.companies c
  LEFT JOIN public.plans pl ON pl.id = c.plan_id AND pl.is_active = true
  WHERE c.id = p_company_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('canAdd', false, 'error', 'company_not_found');
  END IF;

  SELECT COUNT(*) INTO v_current_count
  FROM public.whatsapp_life_instances
  WHERE company_id = p_company_id AND deleted_at IS NULL;

  IF v_plan_id IS NULL THEN v_plan_limit := 1; END IF;

  IF v_plan_limit IS NULL THEN
    v_can_add := true;
  ELSE
    v_can_add := v_current_count < v_plan_limit;
  END IF;

  RETURN jsonb_build_object(
    'canAdd', v_can_add, 'currentCount', v_current_count, 'maxAllowed', v_plan_limit,
    'planSlug', v_plan_slug,
    'remaining', CASE WHEN v_plan_limit IS NULL THEN NULL ELSE GREATEST(0, v_plan_limit - v_current_count) END
  );
END;
$function$

CREATE OR REPLACE FUNCTION public.check_whatsapp_connection_status(p_temp_instance_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
    -- Simular verificação de status no Uazapi
    -- Em produção, aqui seria feita chamada HTTP para verificar status
    
    -- Para demonstração, retornar status baseado em tempo
    -- Primeiros 30 segundos: qr_pending
    -- Após 30 segundos: simular conexão
    
    RETURN jsonb_build_object(
        'success', true,
        'status', 'qr_pending',
        'message', 'Aguardando scan do QR Code...'
    );
END;
$function$

CREATE OR REPLACE FUNCTION public.sync_instances_with_uazapi(p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_local_instance RECORD;
    v_http_response http_response;
    v_status_response JSONB;
    v_deleted_count INTEGER := 0;
    v_updated_count INTEGER := 0;
    v_error_count INTEGER := 0;
    v_debug_info JSONB := '{}';
BEGIN
    -- Verificar cada instância local individualmente
    FOR v_local_instance IN 
        SELECT * FROM whatsapp_life_instances 
        WHERE company_id = p_company_id
    LOOP
        BEGIN
            -- Verificar status da instância na Uazapi
            SELECT * FROM http((
                'GET',
                'https://lovoo.uazapi.com/instance/status',
                ARRAY[
                    http_header('Content-Type', 'application/json'),
                    http_header('token', v_local_instance.provider_token),
                    http_header('User-Agent', 'LovoCRM-Sync/1.0')
                ],
                NULL,
                NULL
            )) INTO v_http_response;
            
            IF v_http_response.status = 200 THEN
                -- Instância existe na Uazapi, atualizar status
                v_status_response := v_http_response.content::jsonb;
                
                UPDATE whatsapp_life_instances 
                SET 
                    status = CASE 
                        WHEN COALESCE(
                            (v_status_response ->> 'connected')::boolean,
                            (v_status_response -> 'instance' ->> 'connected')::boolean,
                            false
                        ) AND COALESCE(
                            (v_status_response ->> 'loggedIn')::boolean,
                            (v_status_response -> 'instance' ->> 'loggedIn')::boolean,
                            false
                        ) THEN 'connected'
                        ELSE 'connecting'
                    END,
                    profile_name = COALESCE(
                        v_status_response ->> 'profileName',
                        v_status_response -> 'instance' ->> 'profileName',
                        profile_name
                    ),
                    updated_at = NOW()
                WHERE id = v_local_instance.id;
                
                v_updated_count := v_updated_count + 1;
                
            ELSIF v_http_response.status IN (404, 401, 403) THEN
                -- Instância não existe mais na Uazapi, remover do banco
                DELETE FROM whatsapp_life_instances 
                WHERE id = v_local_instance.id;
                
                v_deleted_count := v_deleted_count + 1;
                
            ELSE
                -- Erro na verificação
                v_error_count := v_error_count + 1;
            END IF;
            
        EXCEPTION WHEN OTHERS THEN
            -- Erro na comunicação, contar como erro
            v_error_count := v_error_count + 1;
        END;
    END LOOP;
    
    v_debug_info := jsonb_build_object(
        'method', 'individual_status_check',
        'total_checked', v_updated_count + v_deleted_count + v_error_count
    );
    
    RETURN jsonb_build_object(
        'success', true,
        'data', jsonb_build_object(
            'deleted_count', v_deleted_count,
            'updated_count', v_updated_count,
            'error_count', v_error_count
        ),
        'debug_info', v_debug_info
    );
END;
$function$

CREATE OR REPLACE FUNCTION public.delete_whatsapp_instance(p_instance_id uuid, p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_instance RECORD;
    v_http_response http_response;
    v_uazapi_deleted BOOLEAN := false;
    v_debug_info JSONB := '{}';
    v_error_details TEXT := '';
    v_response_json JSONB;
    v_deleted_name TEXT;
BEGIN
    SELECT * INTO v_instance
    FROM whatsapp_life_instances 
    WHERE id = p_instance_id AND company_id = p_company_id;
    
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Inst\u00e2ncia n\u00e3o encontrada no banco local'
        );
    END IF;

    IF v_instance.deleted_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'success', true,
            'data', jsonb_build_object(
                'instance_name', v_instance.instance_name,
                'local_deleted', true,
                'uazapi_deleted', false,
                'note', 'Inst\u00e2ncia j\u00e1 havia sido removida anteriormente'
            )
        );
    END IF;
    
    v_debug_info := v_debug_info || jsonb_build_object(
        'instance_found', jsonb_build_object(
            'id', v_instance.id,
            'name', v_instance.instance_name,
            'provider_instance_id', v_instance.provider_instance_id,
            'has_token', (v_instance.provider_token IS NOT NULL),
            'provider_type', v_instance.provider_type,
            'status', v_instance.status
        )
    );
    
    IF v_instance.provider_type = 'uazapi' AND 
       v_instance.provider_instance_id IS NOT NULL AND 
       v_instance.provider_token IS NOT NULL THEN
        BEGIN
            SELECT * FROM http((
                'DELETE',
                'https://lovoo.uazapi.com/instance',
                ARRAY[
                    http_header('Content-Type', 'application/json'),
                    http_header('token', v_instance.provider_token)
                ],
                'application/json',
                NULL
            )) INTO v_http_response;
            
            BEGIN
                v_response_json := v_http_response.content::jsonb;
            EXCEPTION WHEN OTHERS THEN
                v_response_json := jsonb_build_object('raw_content', v_http_response.content);
            END;
            
            CASE v_http_response.status
                WHEN 200 THEN v_uazapi_deleted := true;
                WHEN 404 THEN
                    v_uazapi_deleted := true;
                    v_error_details := 'Inst\u00e2ncia n\u00e3o encontrada na Uazapi (j\u00e1 removida)';
                ELSE
                    v_uazapi_deleted := false;
                    v_error_details := 'C\u00f3digo de resposta inesperado: ' || v_http_response.status;
            END CASE;
        EXCEPTION WHEN OTHERS THEN
            v_error_details := 'Erro na comunica\u00e7\u00e3o com Uazapi: ' || SQLERRM;
            v_uazapi_deleted := false;
        END;
    ELSE
        v_uazapi_deleted := true;
    END IF;

    -- Liberar FK de last_instance_id
    UPDATE chat_conversations
    SET last_instance_id = NULL
    WHERE last_instance_id = p_instance_id;

    -- Renomear inst\u00e2ncia para liberar o nome (ex: Marcio -> Marcio_deleted_20260414_1231)
    v_deleted_name := v_instance.instance_name
        || '_deleted_'
        || to_char(NOW(), 'YYYYMMDD_HH24MISS');

    -- Soft delete com renomea\u00e7\u00e3o
    UPDATE whatsapp_life_instances
    SET
        deleted_at    = NOW(),
        status        = 'disconnected',
        instance_name = v_deleted_name,
        updated_at    = NOW()
    WHERE id = p_instance_id AND company_id = p_company_id;
    
    RETURN jsonb_build_object(
        'success', true,
        'data', jsonb_build_object(
            'instance_name', v_instance.instance_name,
            'renamed_to', v_deleted_name,
            'local_deleted', true,
            'uazapi_deleted', v_uazapi_deleted,
            'uazapi_error', CASE WHEN v_error_details != '' THEN v_error_details ELSE NULL END
        ),
        'debug_info', v_debug_info
    );
END;
$function$

CREATE OR REPLACE FUNCTION public.update_instance_name(p_instance_id uuid, p_company_id uuid, p_new_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_old_name TEXT;
BEGIN
    -- Verificar se instância existe e pegar nome antigo
    SELECT instance_name INTO v_old_name
    FROM whatsapp_life_instances 
    WHERE id = p_instance_id AND company_id = p_company_id;
    
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Instância não encontrada'
        );
    END IF;
    
    -- Verificar se novo nome já existe
    IF EXISTS (
        SELECT 1 FROM whatsapp_life_instances 
        WHERE company_id = p_company_id 
        AND instance_name = p_new_name 
        AND id != p_instance_id
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Já existe uma instância com este nome'
        );
    END IF;
    
    -- Atualizar nome
    UPDATE whatsapp_life_instances 
    SET 
        instance_name = p_new_name,
        updated_at = NOW()
    WHERE id = p_instance_id AND company_id = p_company_id;
    
    RETURN jsonb_build_object(
        'success', true,
        'data', jsonb_build_object(
            'old_name', v_old_name,
            'new_name', p_new_name
        )
    );
END;
$function$

CREATE OR REPLACE FUNCTION public.sync_instance_profile_data(p_instance_id uuid, p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_instance RECORD;
    v_http_response http_response;
    v_response_json JSONB;
    v_profile_pic_url TEXT;
    v_profile_name TEXT;
    v_phone_number TEXT;  -- NOVO: Variável para phone_number
    v_debug_info JSONB := '{}';
BEGIN
    -- Buscar instância local
    SELECT * INTO v_instance
    FROM whatsapp_life_instances 
    WHERE id = p_instance_id AND company_id = p_company_id;
    
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false, 
            'error', 'Instância não encontrada'
        );
    END IF;
    
    -- Verificar se tem dados necessários
    IF v_instance.provider_type != 'uazapi' OR v_instance.provider_token IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Instância não é Uazapi ou sem token'
        );
    END IF;
    
    -- Log da tentativa
    v_debug_info := v_debug_info || jsonb_build_object(
        'instance_id', v_instance.id,
        'provider_instance_id', v_instance.provider_instance_id,
        'has_token', (v_instance.provider_token IS NOT NULL)
    );
    
    BEGIN
        -- Chamar /instance/status da Uazapi
        SELECT * FROM http((
            'GET',
            'https://lovoo.uazapi.com/instance/status',
            ARRAY[
                http_header('Content-Type', 'application/json'),
                http_header('token', v_instance.provider_token),
                http_header('User-Agent', 'LovoCRM-ProfileSync/1.0')
            ],
            NULL,
            NULL
        )) INTO v_http_response;
        
        v_debug_info := v_debug_info || jsonb_build_object(
            'uazapi_request', jsonb_build_object(
                'url', 'https://lovoo.uazapi.com/instance/status',
                'status_code', v_http_response.status,
                'has_content', (v_http_response.content IS NOT NULL)
            )
        );
        
        -- Parse da resposta se sucesso
        IF v_http_response.status = 200 THEN
            BEGIN
                v_response_json := v_http_response.content::jsonb;
                v_profile_pic_url := v_response_json->'instance'->>'profilePicUrl';
                v_profile_name := v_response_json->'instance'->>'profileName';
                v_phone_number := v_response_json->'instance'->>'owner';  -- NOVO: Extrair phone_number
                
                v_debug_info := v_debug_info || jsonb_build_object(
                    'parsed_data', jsonb_build_object(
                        'profile_pic_url', v_profile_pic_url,
                        'profile_name', v_profile_name,
                        'phone_number', v_phone_number  -- NOVO: Adicionar ao debug
                    )
                );
                
                -- Atualizar dados locais (apenas se tiver dados)
                UPDATE whatsapp_life_instances 
                SET 
                    profile_picture_url = COALESCE(v_profile_pic_url, profile_picture_url),
                    profile_name = COALESCE(v_profile_name, profile_name),
                    phone_number = COALESCE(v_phone_number, phone_number),  -- NOVO: Atualizar phone_number
                    updated_at = NOW()
                WHERE id = p_instance_id AND company_id = p_company_id;
                
                RETURN jsonb_build_object(
                    'success', true,
                    'data', jsonb_build_object(
                        'profile_picture_url', v_profile_pic_url,
                        'profile_name', v_profile_name,
                        'phone_number', v_phone_number,  -- NOVO: Retornar phone_number
                        'updated', true
                    ),
                    'debug_info', v_debug_info
                );
                
            EXCEPTION WHEN OTHERS THEN
                RETURN jsonb_build_object(
                    'success', false,
                    'error', 'Erro ao processar resposta da Uazapi: ' || SQLERRM,
                    'debug_info', v_debug_info
                );
            END;
        ELSE
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Falha na API Uazapi: HTTP ' || v_http_response.status,
                'debug_info', v_debug_info
            );
        END IF;
        
    EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Erro na comunicação com Uazapi: ' || SQLERRM,
            'debug_info', v_debug_info
        );
    END;
END;
$function$

CREATE OR REPLACE FUNCTION public.sync_all_instances_status(p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_instance RECORD;
  v_response JSONB;
  v_synced_count INTEGER := 0;
  v_error_count INTEGER := 0;
  v_updated_instances JSONB := '[]'::JSONB;
  v_is_connected BOOLEAN;
BEGIN
  -- Iterar sobre todas as instâncias da empresa
  FOR v_instance IN 
    SELECT id, instance_name, provider_instance_id, provider_token, status
    FROM whatsapp_life_instances
    WHERE company_id = p_company_id
    ORDER BY created_at DESC
  LOOP
    BEGIN
      -- Consultar status real na uazapi via HTTP extension
      SELECT content::jsonb INTO v_response
      FROM http((
        'GET',
        'https://lovoo.uazapi.com/instance/status',
        ARRAY[
          http_header('Content-Type', 'application/json'),
          http_header('token', v_instance.provider_token)
        ],
        NULL,
        NULL
      )::http_request);
      
      -- Verificar se resposta é válida
      IF v_response IS NOT NULL THEN
        -- ✅ CORREÇÃO: Buscar em 'status.connected' (estrutura real da API)
        -- Fallback para 'instance.status' se necessário
        v_is_connected := COALESCE(
          (v_response->'status'->>'connected')::boolean,
          v_response->'instance'->>'status' = 'connected',
          false
        );
        
        -- Atualizar status se divergente
        IF v_is_connected = true THEN
          IF v_instance.status != 'connected' THEN
            UPDATE whatsapp_life_instances
            SET status = 'connected',
                updated_at = NOW()
            WHERE id = v_instance.id;
            
            v_synced_count := v_synced_count + 1;
            v_updated_instances := v_updated_instances || jsonb_build_object(
              'instance_name', v_instance.instance_name,
              'old_status', v_instance.status,
              'new_status', 'connected'
            );
          END IF;
        ELSE
          IF v_instance.status = 'connected' THEN
            UPDATE whatsapp_life_instances
            SET status = 'disconnected',
                updated_at = NOW()
            WHERE id = v_instance.id;
            
            v_synced_count := v_synced_count + 1;
            v_updated_instances := v_updated_instances || jsonb_build_object(
              'instance_name', v_instance.instance_name,
              'old_status', v_instance.status,
              'new_status', 'disconnected'
            );
          END IF;
        END IF;
      END IF;
      
    EXCEPTION WHEN OTHERS THEN
      v_error_count := v_error_count + 1;
      CONTINUE;
    END;
  END LOOP;
  
  RETURN jsonb_build_object(
    'success', true,
    'synced_count', v_synced_count,
    'error_count', v_error_count,
    'updated_instances', v_updated_instances
  );
END;
$function$

CREATE OR REPLACE FUNCTION public.restore_whatsapp_instance(p_instance_id uuid, p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_instance_name VARCHAR;
BEGIN
  -- Verificar se instância existe e está deletada
  SELECT instance_name INTO v_instance_name
  FROM whatsapp_life_instances
  WHERE id = p_instance_id
    AND company_id = p_company_id
    AND deleted_at IS NOT NULL;
  
  IF v_instance_name IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Instância não encontrada ou não está deletada'
    );
  END IF;
  
  -- Restaurar instância
  UPDATE whatsapp_life_instances
  SET 
    deleted_at = NULL,
    status = 'disconnected',
    updated_at = NOW()
  WHERE id = p_instance_id;
  
  RAISE LOG 'restore_whatsapp_instance: Instância % restaurada', v_instance_name;
  
  RETURN jsonb_build_object(
    'success', true,
    'instance_id', p_instance_id,
    'instance_name', v_instance_name,
    'message', 'Instância restaurada com sucesso'
  );
END;
$function$

CREATE OR REPLACE FUNCTION public.migrate_conversation_to_instance(p_conversation_id uuid, p_new_instance_id uuid, p_company_id uuid, p_user_id uuid, p_reason text DEFAULT 'Migração manual via interface'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_old_instance_id UUID;
    v_old_instance_name TEXT;
    v_new_instance_name TEXT;
    v_conversation_contact TEXT;
    v_messages_count INTEGER;
    v_migrated_messages INTEGER := 0;
BEGIN
    -- Verificar se conversa existe e pertence à empresa
    SELECT instance_id, contact_name INTO v_old_instance_id, v_conversation_contact
    FROM chat_conversations
    WHERE id = p_conversation_id
    AND company_id = p_company_id;
    
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Conversa não encontrada ou não pertence a esta empresa'
        );
    END IF;
    
    -- Verificar se nova instância existe e pertence à empresa
    SELECT instance_name INTO v_new_instance_name
    FROM whatsapp_life_instances
    WHERE id = p_new_instance_id
    AND company_id = p_company_id
    AND deleted_at IS NULL;
    
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Instância destino não encontrada, foi deletada ou não pertence a esta empresa'
        );
    END IF;
    
    -- Buscar nome da instância antiga
    SELECT instance_name INTO v_old_instance_name
    FROM whatsapp_life_instances
    WHERE id = v_old_instance_id;
    
    -- Contar mensagens da conversa
    SELECT COUNT(*) INTO v_messages_count
    FROM chat_messages
    WHERE conversation_id = p_conversation_id
    AND company_id = p_company_id;
    
    -- ✅ PASSO 1: Migrar MENSAGENS primeiro
    UPDATE chat_messages
    SET 
        instance_id = p_new_instance_id,
        updated_at = NOW()
    WHERE conversation_id = p_conversation_id
    AND company_id = p_company_id;
    
    GET DIAGNOSTICS v_migrated_messages = ROW_COUNT;
    
    -- ✅ PASSO 2: Migrar CONVERSA depois
    UPDATE chat_conversations
    SET 
        instance_id = p_new_instance_id,
        updated_at = NOW()
    WHERE id = p_conversation_id
    AND company_id = p_company_id;
    
    -- Log da migração
    RAISE LOG 'Migração individual: Conversa "%" e % mensagens migradas de "%" para "%" - Razão: %',
        v_conversation_contact, v_migrated_messages,
        v_old_instance_name, v_new_instance_name, p_reason;
    
    RETURN jsonb_build_object(
        'success', true,
        'message', 'Conversa e mensagens migradas com sucesso',
        'conversation_id', p_conversation_id,
        'contact', v_conversation_contact,
        'messages_migrated', v_migrated_messages,
        'old_instance', jsonb_build_object(
            'id', v_old_instance_id,
            'name', v_old_instance_name
        ),
        'new_instance', jsonb_build_object(
            'id', p_new_instance_id,
            'name', v_new_instance_name
        ),
        'reason', p_reason
    );
END;
$function$

CREATE OR REPLACE FUNCTION public.get_deleted_instances(p_company_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_instances jsonb;
BEGIN
  SELECT jsonb_agg(
    jsonb_build_object(
      'id', wli.id,
      'instance_name', wli.instance_name,
      'phone_number', wli.phone_number,
      'status', wli.status,
      'deleted_at', wli.deleted_at,
      'conversations_count', (
        SELECT COUNT(*) 
        FROM chat_conversations 
        WHERE instance_id = wli.id OR last_instance_id = wli.id
      )
    ) ORDER BY wli.deleted_at DESC
  ) INTO v_instances
  FROM whatsapp_life_instances wli
  WHERE wli.company_id = p_company_id
    AND wli.deleted_at IS NOT NULL;
  
  RETURN jsonb_build_object(
    'success', true,
    'data', COALESCE(v_instances, '[]'::jsonb)
  );
END;
$function$

DO $sec027_rb_post$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
    (194811::oid, 'c3e62e748c39bf75ea5581b356e8f128'),
    (194872::oid, '536c5147d83ba72ddff248713f2e9b29'),
    (195010::oid, '6c628178823b853562d0d2ae89c03969'),
    (195011::oid, '418c2881dd7c5960d0b7b7f20c5d9913'),
    (195012::oid, '6005d6560b357a05a2a5ff9dc09b82d7'),
    (195043::oid, 'c4bda7fa99e9a5ebf2ebccc67417209c'),
    (347451::oid, '480e96682337db10461f87f868f68718'),
    (350757::oid, '713b05297ba236dfcb6bf8e236c90a25'),
    (350758::oid, '878029e12ed41ded86f442c8c8321d74'),
    (350759::oid, '78bbb217f6fc61e45d4e9abc4fdb6692')
    ) AS expected(oid, body_md5)
  LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM r.body_md5
       OR position('SEC026_GUARD' in (SELECT prosrc FROM pg_proc WHERE oid = r.oid)) > 0
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = r.oid)
       OR (SELECT proowner::regrole::text FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'postgres'
       OR (SELECT pg_get_function_result(oid) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'jsonb'
       OR NOT has_function_privilege('authenticated', r.oid, 'execute')
       OR has_function_privilege('anon', r.oid, 'execute')
       OR NOT has_function_privilege('service_role', r.oid, 'execute')
       OR EXISTS (
         SELECT 1
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = r.oid)) AS acl
         WHERE acl.grantee = 0
           AND acl.privilege_type = 'EXECUTE'
       )
    THEN
      RAISE EXCEPTION 'SEC-02.7 rollback: corpo não restaurado %', r.oid;
    END IF;
  END LOOP;

  IF has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = 194815) IS DISTINCT FROM '1dfeb07bd0720b4b2d4b11e4705f6b42'
  THEN
    RAISE EXCEPTION 'SEC-02.7 rollback: proteção anterior alterada';
  END IF;
END
$sec027_rb_post$;

DROP FUNCTION IF EXISTS public.auth_whatsapp_operation_allowed(uuid, text);
DROP FUNCTION IF EXISTS public.auth_whatsapp_instance_visible(uuid, uuid);
