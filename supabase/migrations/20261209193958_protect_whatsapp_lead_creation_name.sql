-- FASE-2B — nome inicial do lead criado pelo WhatsApp
-- Não aplicar no projeto etzdsywunlpbgxkphuil até aprovação específica.
-- CREATE OR REPLACE preserva OID, owner e ACL. Não há DROP, GRANT nem REVOKE.

DO $fase2b$
DECLARE
  v_ok boolean;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  SELECT p.prosecdef
     AND r.rolname = 'postgres'
     AND p.proconfig = ARRAY['search_path=public']
     AND md5(p.prosrc) = '479a119508a6f6e6881121bc9ffd1fa1'
     AND p.oid = 395387
    INTO v_ok
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = 'public.create_lead_from_whatsapp_safe(uuid,text,text,uuid)'::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2B v8 precheck divergente';
  END IF;

  SELECT p.prosecdef
     AND r.rolname = 'postgres'
     AND p.proconfig = ARRAY['search_path=public']
     AND md5(p.prosrc) = '8f11d0a4722f9107e68847a63a3bba99'
     AND p.oid = 493951
    INTO v_ok
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = 'public.create_lead_from_whatsapp_safe_v9(uuid,text,text,uuid)'::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2B v9 precheck divergente';
  END IF;

  IF NOT has_function_privilege('anon', 395387, 'execute')
     OR NOT has_function_privilege('authenticated', 395387, 'execute')
     OR has_function_privilege('anon', 493951, 'execute')
     OR has_function_privilege('authenticated', 493951, 'execute')
     OR NOT has_function_privilege('service_role', 493951, 'execute')
  THEN
    RAISE EXCEPTION 'FASE-2B precheck: ACL divergente';
  END IF;

  EXECUTE $fase2b_v8$
CREATE OR REPLACE FUNCTION public.create_lead_from_whatsapp_safe(p_company_id uuid, p_phone text, p_name text DEFAULT NULL::text, p_instance_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lead_id            BIGINT;
  v_opportunity_id     UUID;
  v_existing_lead_id   BIGINT;
  v_funnel_id          UUID;
  v_stage_id           UUID;
  v_phone_normalized   TEXT;
  v_max_leads          INTEGER;
  v_current_leads      BIGINT;
  v_is_over_plan       BOOLEAN := FALSE;
  v_assigned_user_id   UUID;
BEGIN
  RAISE LOG 'create_lead_from_whatsapp_safe v8: empresa % telefone % instancia %',
    p_company_id, p_phone, p_instance_id;

  v_phone_normalized := public.canonicalize_br_mobile_phone(p_phone);

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'lead_create_wa:' || p_company_id::TEXT || ':' || COALESCE(v_phone_normalized, ''),
      0
    )
  );

  SELECT id INTO v_existing_lead_id
  FROM leads
  WHERE company_id = p_company_id
    AND deleted_at IS NULL
    AND (
      phone_normalized = v_phone_normalized
      OR public.canonicalize_br_mobile_phone(phone) = v_phone_normalized
    )
  LIMIT 1;

  IF v_existing_lead_id IS NOT NULL THEN
    IF v_phone_normalized IS NOT NULL THEN
      UPDATE leads
      SET phone = v_phone_normalized,
          updated_at = NOW()
      WHERE id = v_existing_lead_id
        AND phone IS DISTINCT FROM v_phone_normalized;
    END IF;

    RAISE LOG 'create_lead_from_whatsapp_safe v8: Lead já existe ID %', v_existing_lead_id;
    RETURN jsonb_build_object(
      'success',      true,
      'lead_id',      v_existing_lead_id,
      'created',      false,
      'is_over_plan', false,
      'source',       'whatsapp',
      'message',      'Lead já existe para este telefone'
    );
  END IF;

  SELECT pl.max_leads
  INTO v_max_leads
  FROM public.companies c
  LEFT JOIN public.plans pl ON pl.id = c.plan_id AND pl.is_active = true
  WHERE c.id = p_company_id;

  IF v_max_leads IS NOT NULL THEN
    SELECT COUNT(*)
    INTO v_current_leads
    FROM public.leads
    WHERE company_id = p_company_id
      AND deleted_at IS NULL;

    IF v_current_leads >= v_max_leads THEN
      v_is_over_plan := TRUE;
    END IF;
  END IF;

  IF p_instance_id IS NOT NULL THEN
    SELECT wli.assigned_user_id
    INTO   v_assigned_user_id
    FROM   whatsapp_life_instances wli
    WHERE  wli.id         = p_instance_id
      AND  wli.company_id = p_company_id
      AND  wli.deleted_at IS NULL
      AND  wli.assigned_user_id IS NOT NULL
      AND  EXISTS (
             SELECT 1
             FROM   company_users cu
             WHERE  cu.user_id    = wli.assigned_user_id
               AND  cu.company_id = p_company_id
               AND  cu.is_active  = true
           );
  END IF;

  INSERT INTO leads (
    company_id, phone, name, origin, status, record_type,
    is_over_plan, responsible_user_id, created_at, updated_at
  ) VALUES (
    p_company_id,
    v_phone_normalized,
    CASE
      WHEN public.lead_name_is_real(p_name)
           AND btrim(p_name) IS DISTINCT FROM 'Lead sem nome'
      THEN p_name
      ELSE 'Lead WhatsApp'
    END,
    'whatsapp',
    'novo',
    'Lead',
    v_is_over_plan,
    v_assigned_user_id,
    NOW(),
    NOW()
  ) RETURNING id INTO v_lead_id;

  SELECT id INTO v_funnel_id
  FROM sales_funnels
  WHERE company_id = p_company_id AND is_default = true AND is_active = true
  LIMIT 1;

  IF v_funnel_id IS NULL THEN
    SELECT id INTO v_funnel_id
    FROM sales_funnels
    WHERE company_id = p_company_id AND is_active = true
    ORDER BY created_at ASC LIMIT 1;
  END IF;

  IF v_funnel_id IS NOT NULL THEN
    SELECT id INTO v_stage_id
    FROM funnel_stages
    WHERE funnel_id = v_funnel_id ORDER BY position ASC LIMIT 1;

    IF v_stage_id IS NOT NULL THEN
      SELECT id INTO v_opportunity_id FROM opportunities WHERE lead_id = v_lead_id LIMIT 1;

      IF v_opportunity_id IS NULL THEN
        INSERT INTO opportunities (
          company_id, lead_id, title, status, source, created_at, updated_at
        ) VALUES (
          p_company_id, v_lead_id, 'Nova Oportunidade', 'open', 'whatsapp', NOW(), NOW()
        ) RETURNING id INTO v_opportunity_id;

        INSERT INTO opportunity_funnel_positions (
          lead_id, opportunity_id, funnel_id, stage_id,
          position_in_stage, entered_stage_at, updated_at
        ) VALUES (
          v_lead_id, v_opportunity_id, v_funnel_id, v_stage_id, 0, NOW(), NOW()
        )
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success',             true,
    'lead_id',             v_lead_id,
    'opportunity_id',      v_opportunity_id,
    'created',             true,
    'is_over_plan',        v_is_over_plan,
    'responsible_user_id', v_assigned_user_id,
    'source',              'whatsapp',
    'message',             CASE
                             WHEN v_is_over_plan
                             THEN 'Lead criado via WhatsApp (empresa acima do limite do plano)'
                             ELSE 'Lead criado com sucesso via WhatsApp'
                           END
  );

EXCEPTION WHEN OTHERS THEN
  RAISE LOG 'create_lead_from_whatsapp_safe v8: ERRO - %', SQLERRM;
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$
$fase2b_v8$;

  EXECUTE $fase2b_v9$
CREATE OR REPLACE FUNCTION public.create_lead_from_whatsapp_safe_v9(p_company_id uuid, p_phone text, p_name text DEFAULT NULL::text, p_instance_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lead_id integer;
  v_opportunity_id uuid;
  v_existing_lead_id integer;
  v_phone_normalized text;
  v_max_leads integer;
  v_current_leads bigint;
  v_is_over_plan boolean := false;
  v_assigned_user_id uuid;
  v_flag boolean := false;
  v_cfg_funnel uuid;
  v_cfg_stage uuid;
  v_funnel_active boolean := false;
  v_stage_belongs boolean := false;
  v_use_hint boolean := false;
  v_funnel_applied text;
  v_fallback_reason text;
  v_out_funnel uuid;
  v_out_stage uuid;
BEGIN
  RAISE LOG 'create_lead_from_whatsapp_safe v9: empresa % telefone % instancia %',
    p_company_id, p_phone, p_instance_id;

  v_phone_normalized := public.canonicalize_br_mobile_phone(p_phone);

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'lead_create_wa:' || p_company_id::text || ':' || COALESCE(v_phone_normalized, ''),
      0
    )
  );

  SELECT id INTO v_existing_lead_id
  FROM leads
  WHERE company_id = p_company_id
    AND deleted_at IS NULL
    AND (
      phone_normalized = v_phone_normalized
      OR public.canonicalize_br_mobile_phone(phone) = v_phone_normalized
    )
  LIMIT 1;

  IF v_existing_lead_id IS NOT NULL THEN
    IF v_phone_normalized IS NOT NULL THEN
      UPDATE leads
      SET phone = v_phone_normalized,
          updated_at = NOW()
      WHERE id = v_existing_lead_id
        AND phone IS DISTINCT FROM v_phone_normalized;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'lead_id', v_existing_lead_id,
      'created', false,
      'lead_created', false,
      'funnel_applied', 'skipped_existing',
      'fallback_reason', NULL,
      'opportunity_id', NULL,
      'funnel_id', NULL,
      'stage_id', NULL,
      'is_over_plan', false,
      'source', 'whatsapp',
      'message', 'Lead já existe para este telefone'
    );
  END IF;

  SELECT pl.max_leads
  INTO v_max_leads
  FROM public.companies c
  LEFT JOIN public.plans pl ON pl.id = c.plan_id AND pl.is_active = true
  WHERE c.id = p_company_id;

  IF v_max_leads IS NOT NULL THEN
    SELECT COUNT(*) INTO v_current_leads
    FROM public.leads
    WHERE company_id = p_company_id
      AND deleted_at IS NULL;
    IF v_current_leads >= v_max_leads THEN
      v_is_over_plan := true;
    END IF;
  END IF;

  IF p_instance_id IS NOT NULL THEN
    SELECT wli.assigned_user_id,
           wli.lead_funnel_override_enabled,
           wli.default_funnel_id,
           wli.default_stage_id
    INTO v_assigned_user_id, v_flag, v_cfg_funnel, v_cfg_stage
    FROM whatsapp_life_instances wli
    WHERE wli.id = p_instance_id
      AND wli.company_id = p_company_id
      AND wli.deleted_at IS NULL
    FOR UPDATE;

    IF FOUND THEN
      IF v_assigned_user_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM company_users cu
        WHERE cu.user_id = v_assigned_user_id
          AND cu.company_id = p_company_id
          AND cu.is_active = true
      ) THEN
        v_assigned_user_id := NULL;
      END IF;

      IF v_flag AND v_cfg_funnel IS NOT NULL AND v_cfg_stage IS NOT NULL THEN
        SELECT true INTO v_funnel_active
        FROM sales_funnels f
        WHERE f.id = v_cfg_funnel
          AND f.company_id = p_company_id
          AND f.is_active = true
        FOR UPDATE;

        SELECT true INTO v_stage_belongs
        FROM funnel_stages s
        WHERE s.id = v_cfg_stage
          AND s.funnel_id = v_cfg_funnel
        FOR UPDATE;

        IF COALESCE(v_funnel_active, false) AND COALESCE(v_stage_belongs, false) THEN
          v_use_hint := true;
        ELSE
          v_fallback_reason := 'invalid_config';
        END IF;
      ELSIF v_flag THEN
        v_fallback_reason := 'invalid_config';
      END IF;
    END IF;
  END IF;

  v_lead_id := nextval('public.leads_id_seq');

  IF v_use_hint THEN
    INSERT INTO public.whatsapp_instance_lead_funnel_hints (
      lead_id, company_id, instance_id, funnel_id, stage_id
    ) VALUES (
      v_lead_id, p_company_id, p_instance_id, v_cfg_funnel, v_cfg_stage
    );
  END IF;

  INSERT INTO leads (
    id, company_id, phone, name, origin, status, record_type,
    is_over_plan, responsible_user_id, created_at, updated_at
  ) VALUES (
    v_lead_id,
    p_company_id,
    v_phone_normalized,
    CASE
      WHEN public.lead_name_is_real(p_name)
           AND btrim(p_name) IS DISTINCT FROM 'Lead sem nome'
      THEN p_name
      ELSE 'Lead WhatsApp'
    END,
    'whatsapp',
    'novo',
    'Lead',
    v_is_over_plan,
    v_assigned_user_id,
    NOW(),
    NOW()
  );

  SELECT ofp.opportunity_id, ofp.funnel_id, ofp.stage_id
  INTO v_opportunity_id, v_out_funnel, v_out_stage
  FROM opportunity_funnel_positions ofp
  WHERE ofp.lead_id = v_lead_id
  LIMIT 1;

  IF v_opportunity_id IS NULL THEN
    v_funnel_applied := 'none';
    v_fallback_reason := COALESCE(v_fallback_reason, 'no_default_funnel');
  ELSIF v_use_hint
        AND v_out_funnel IS NOT DISTINCT FROM v_cfg_funnel
        AND v_out_stage IS NOT DISTINCT FROM v_cfg_stage THEN
    v_funnel_applied := 'configured';
    v_fallback_reason := NULL;
  ELSE
    v_funnel_applied := 'default';
    IF v_use_hint THEN
      v_fallback_reason := COALESCE(v_fallback_reason, 'destination_gone');
    END IF;
  END IF;

  IF v_funnel_applied = 'none' THEN
    RAISE LOG 'create_lead_from_whatsapp_safe v9: lead % sem posição reason=%',
      v_lead_id, v_fallback_reason;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'lead_id', v_lead_id,
    'created', true,
    'lead_created', true,
    'funnel_applied', v_funnel_applied,
    'fallback_reason', v_fallback_reason,
    'opportunity_id', v_opportunity_id,
    'funnel_id', v_out_funnel,
    'stage_id', v_out_stage,
    'is_over_plan', v_is_over_plan,
    'responsible_user_id', v_assigned_user_id,
    'source', 'whatsapp',
    'message', CASE
      WHEN v_funnel_applied = 'none' THEN
        'Lead criado; funil não aplicado'
      WHEN v_is_over_plan THEN
        'Lead criado via WhatsApp (empresa acima do limite do plano)'
      ELSE
        'Lead criado com sucesso via WhatsApp'
    END
  );

EXCEPTION
  WHEN deadlock_detected THEN
    RAISE LOG 'create_lead_from_whatsapp_safe v9: deadlock_detected 40P01';
    RETURN jsonb_build_object(
      'success', false,
      'error', 'deadlock_detected',
      'error_code', '40P01',
      'created', false,
      'lead_created', false
    );
  WHEN OTHERS THEN
    RAISE LOG 'create_lead_from_whatsapp_safe v9: ERRO - %', SQLERRM;
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$

$fase2b_v9$;

  SELECT p.prosecdef
     AND r.rolname = 'postgres'
     AND p.proconfig = ARRAY['search_path=public']
     AND md5(p.prosrc) = 'e8fb3412a861b0a5722261060e83e69c'
     AND p.oid = 395387
     AND strpos(p.prosrc, 'Lead sem nome') > 0
    INTO v_ok
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = 'public.create_lead_from_whatsapp_safe(uuid,text,text,uuid)'::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2B v8 postcheck divergente';
  END IF;

  SELECT p.prosecdef
     AND r.rolname = 'postgres'
     AND p.proconfig = ARRAY['search_path=public']
     AND md5(p.prosrc) = '66b7a587bc4ca32711621d2809d301e5'
     AND p.oid = 493951
     AND strpos(p.prosrc, 'Lead sem nome') > 0
    INTO v_ok
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = 'public.create_lead_from_whatsapp_safe_v9(uuid,text,text,uuid)'::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2B v9 postcheck divergente';
  END IF;

  IF NOT has_function_privilege('anon', 395387, 'execute')
     OR NOT has_function_privilege('authenticated', 395387, 'execute')
     OR has_function_privilege('anon', 493951, 'execute')
     OR has_function_privilege('authenticated', 493951, 'execute')
     OR NOT has_function_privilege('service_role', 493951, 'execute')
  THEN
    RAISE EXCEPTION 'FASE-2B postcheck: ACL divergente';
  END IF;

END
$fase2b$;
