-- Conversa destino entre Uazapi e Meta, ou entre instâncias Meta.
-- Não altera a função de troca interna da Uazapi nem a tabela leads.
-- Não aplicar nesta etapa.

CREATE OR REPLACE FUNCTION public.ensure_cross_provider_conversation(
  p_company_id uuid,
  p_source_provider text,
  p_source_conversation_id uuid,
  p_target_provider text,
  p_target_instance_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_restricted boolean;
  v_phone text;
  v_name text;
  v_lead_id integer;
  v_assigned uuid;
  v_source_assigned uuid;
  v_dest_id uuid;
  v_dest_lead integer;
  v_dest_assigned uuid;
  v_meta_enabled boolean;
  v_canonical text;
  v_matches integer;
  v_updated integer;
BEGIN
  IF v_uid IS NULL
     OR p_company_id IS NULL
     OR p_source_conversation_id IS NULL
     OR p_target_instance_id IS NULL
     OR p_source_provider IS NULL
     OR p_target_provider IS NULL
     OR p_source_provider NOT IN ('uazapi', 'meta')
     OR p_target_provider NOT IN ('uazapi', 'meta')
     OR (p_source_provider = 'uazapi' AND p_target_provider = 'uazapi') THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  SELECT cu.role INTO v_role
    FROM public.company_users cu
   WHERE cu.user_id = v_uid
     AND cu.company_id = p_company_id
     AND cu.is_active IS TRUE;

  IF v_role = 'partner' AND NOT EXISTS (
    SELECT 1 FROM public.partner_company_assignments a
     WHERE a.partner_user_id = v_uid
       AND a.company_id = p_company_id
       AND a.is_active IS TRUE
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  IF v_role IS NULL AND EXISTS (
    SELECT 1
      FROM public.companies child
      JOIN public.company_users cu
        ON cu.company_id = child.parent_company_id
      JOIN public.companies parent_company
        ON parent_company.id = child.parent_company_id
      JOIN public.partner_company_assignments a
        ON a.partner_user_id = cu.user_id
       AND a.company_id = child.id
     WHERE child.id = p_company_id
       AND cu.user_id = v_uid
       AND cu.role = 'partner'
       AND cu.is_active IS TRUE
       AND parent_company.company_type = 'parent'
       AND a.is_active IS TRUE
  ) THEN
    v_role := 'partner';
  END IF;

  IF v_role IS NULL THEN
    SELECT cu.role INTO v_role
      FROM public.companies child
      JOIN public.company_users cu
        ON cu.company_id = child.parent_company_id
      JOIN public.companies parent_company
        ON parent_company.id = child.parent_company_id
     WHERE child.id = p_company_id
       AND child.parent_company_id IS NOT NULL
       AND parent_company.company_type = 'parent'
       AND cu.user_id = v_uid
       AND cu.is_active IS TRUE
       AND cu.role IN ('super_admin', 'system_admin')
     LIMIT 1;
  END IF;

  IF v_role IS NULL OR v_role NOT IN (
    'super_admin', 'system_admin', 'partner', 'admin', 'manager', 'seller'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  SELECT c.meta_whatsapp_enabled INTO v_meta_enabled
    FROM public.companies c
   WHERE c.id = p_company_id;
  IF v_meta_enabled IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  v_restricted := public.auth_chat_visibility_restricted(p_company_id);

  IF p_source_provider = 'meta' THEN
    SELECT regexp_replace(mc.wa_id, '\D', '', 'g'), mc.contact_name, mc.lead_id, mc.assigned_to
      INTO v_phone, v_name, v_lead_id, v_source_assigned
      FROM public.meta_conversations mc
     WHERE mc.id = p_source_conversation_id
       AND mc.company_id = p_company_id
       AND mc.status = 'active'
     FOR UPDATE;
  ELSE
    SELECT regexp_replace(cc.contact_phone, '\D', '', 'g'), cc.contact_name, cc.lead_id, cc.assigned_to
      INTO v_phone, v_name, v_lead_id, v_source_assigned
      FROM public.chat_conversations cc
     WHERE cc.id = p_source_conversation_id
       AND cc.company_id = p_company_id
       AND cc.status = 'active'
     FOR UPDATE;
  END IF;

  IF NOT FOUND OR v_phone IS NULL OR v_phone = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_found');
  END IF;

  IF v_restricted AND v_source_assigned IS DISTINCT FROM v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  v_assigned := CASE WHEN v_restricted THEN v_uid ELSE v_source_assigned END;
  v_canonical := public.canonicalize_br_mobile_phone(v_phone);
  PERFORM pg_advisory_xact_lock(
    hashtext(p_company_id::text),
    hashtext(p_target_instance_id::text || ':' || COALESCE(v_canonical, v_phone))
  );

  IF p_target_provider = 'meta' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.meta_whatsapp_instances i
       WHERE i.id = p_target_instance_id
         AND i.company_id = p_company_id
         AND i.deleted_at IS NULL
         AND i.status = 'connected'
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'not_found');
    END IF;

    SELECT count(*) INTO v_matches
      FROM public.meta_conversations mc
     WHERE mc.company_id = p_company_id
       AND mc.instance_id = p_target_instance_id
       AND (
         regexp_replace(mc.wa_id, '\D', '', 'g') = v_phone
         OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(mc.wa_id) = v_canonical)
       );
    IF v_matches > 1 THEN
      RETURN jsonb_build_object('success', false, 'error', 'conflict');
    END IF;

    IF v_matches = 1 THEN
      SELECT mc.id, mc.lead_id, mc.assigned_to
        INTO STRICT v_dest_id, v_dest_lead, v_dest_assigned
        FROM public.meta_conversations mc
       WHERE mc.company_id = p_company_id
         AND mc.instance_id = p_target_instance_id
         AND (
           regexp_replace(mc.wa_id, '\D', '', 'g') = v_phone
           OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(mc.wa_id) = v_canonical)
         )
       FOR UPDATE;
    ELSE
      INSERT INTO public.meta_conversations (
        company_id, instance_id, wa_id, contact_name, lead_id, assigned_to, status, unread_count
      ) VALUES (
        p_company_id, p_target_instance_id, v_phone, v_name, v_lead_id, v_assigned, 'active', 0
      )
      ON CONFLICT (company_id, instance_id, wa_id) DO NOTHING
      RETURNING id, lead_id, assigned_to INTO v_dest_id, v_dest_lead, v_dest_assigned;

      IF v_dest_id IS NULL THEN
        SELECT count(*) INTO v_matches
          FROM public.meta_conversations mc
         WHERE mc.company_id = p_company_id
           AND mc.instance_id = p_target_instance_id
           AND (
             regexp_replace(mc.wa_id, '\D', '', 'g') = v_phone
             OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(mc.wa_id) = v_canonical)
           );
        IF v_matches > 1 THEN
          RETURN jsonb_build_object('success', false, 'error', 'conflict');
        END IF;
        SELECT mc.id, mc.lead_id, mc.assigned_to
          INTO STRICT v_dest_id, v_dest_lead, v_dest_assigned
          FROM public.meta_conversations mc
         WHERE mc.company_id = p_company_id
           AND mc.instance_id = p_target_instance_id
           AND (
             regexp_replace(mc.wa_id, '\D', '', 'g') = v_phone
             OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(mc.wa_id) = v_canonical)
           )
         FOR UPDATE;
      END IF;
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM public.whatsapp_life_instances i
       WHERE i.id = p_target_instance_id
         AND i.company_id = p_company_id
         AND i.status = 'connected'
         AND (
           NOT v_restricted
           OR i.assigned_user_id = v_uid
           OR i.available_to_all IS TRUE
         )
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'forbidden');
    END IF;

    SELECT count(*) INTO v_matches
      FROM public.chat_conversations cc
     WHERE cc.company_id = p_company_id
       AND cc.instance_id = p_target_instance_id
       AND cc.status = 'active'
       AND (
         regexp_replace(cc.contact_phone, '\D', '', 'g') = v_phone
         OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(cc.contact_phone) = v_canonical)
       );
    IF v_matches > 1 THEN
      RETURN jsonb_build_object('success', false, 'error', 'conflict');
    END IF;

    IF v_matches = 1 THEN
      SELECT cc.id, cc.lead_id, cc.assigned_to
        INTO STRICT v_dest_id, v_dest_lead, v_dest_assigned
        FROM public.chat_conversations cc
       WHERE cc.company_id = p_company_id
         AND cc.instance_id = p_target_instance_id
         AND cc.status = 'active'
         AND (
           regexp_replace(cc.contact_phone, '\D', '', 'g') = v_phone
           OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(cc.contact_phone) = v_canonical)
         )
       FOR UPDATE;
    ELSE
      BEGIN
        INSERT INTO public.chat_conversations (
          company_id, instance_id, contact_phone, contact_name, lead_id, assigned_to
        ) VALUES (
          p_company_id, p_target_instance_id, v_phone, v_name, v_lead_id, v_assigned
        )
        RETURNING id, lead_id, assigned_to INTO v_dest_id, v_dest_lead, v_dest_assigned;
      EXCEPTION WHEN unique_violation THEN
        SELECT count(*) INTO v_matches
          FROM public.chat_conversations cc
         WHERE cc.company_id = p_company_id
           AND cc.instance_id = p_target_instance_id
           AND (
             regexp_replace(cc.contact_phone, '\D', '', 'g') = v_phone
             OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(cc.contact_phone) = v_canonical)
           );
        IF v_matches > 1 THEN
          RETURN jsonb_build_object('success', false, 'error', 'conflict');
        END IF;
        SELECT cc.id, cc.lead_id, cc.assigned_to
          INTO STRICT v_dest_id, v_dest_lead, v_dest_assigned
          FROM public.chat_conversations cc
         WHERE cc.company_id = p_company_id
           AND cc.instance_id = p_target_instance_id
           AND (
             regexp_replace(cc.contact_phone, '\D', '', 'g') = v_phone
             OR (v_canonical IS NOT NULL AND public.canonicalize_br_mobile_phone(cc.contact_phone) = v_canonical)
           );
      END;
    END IF;
  END IF;

  IF v_dest_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_found');
  END IF;

  IF v_restricted AND v_dest_assigned IS DISTINCT FROM v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  IF v_dest_lead IS NOT NULL AND v_lead_id IS NOT NULL AND v_dest_lead IS DISTINCT FROM v_lead_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'conflict');
  END IF;

  IF v_dest_lead IS NULL AND v_lead_id IS NOT NULL THEN
    IF p_target_provider = 'meta' THEN
      UPDATE public.meta_conversations
         SET lead_id = v_lead_id
       WHERE id = v_dest_id
         AND company_id = p_company_id
         AND lead_id IS NULL;
    ELSE
      UPDATE public.chat_conversations
         SET lead_id = v_lead_id
       WHERE id = v_dest_id
         AND company_id = p_company_id
         AND lead_id IS NULL;
    END IF;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated = 0 THEN
      IF p_target_provider = 'meta' THEN
        SELECT lead_id INTO v_dest_lead
          FROM public.meta_conversations
         WHERE id = v_dest_id AND company_id = p_company_id;
      ELSE
        SELECT lead_id INTO v_dest_lead
          FROM public.chat_conversations
         WHERE id = v_dest_id AND company_id = p_company_id;
      END IF;
      IF v_dest_lead IS NOT NULL AND v_dest_lead IS DISTINCT FROM v_lead_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'conflict');
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'provider', p_target_provider,
    'conversation_id', v_dest_id,
    'instance_id', p_target_instance_id,
    'lead_id', COALESCE(v_dest_lead, v_lead_id)
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.ensure_cross_provider_conversation(uuid, text, uuid, text, uuid)
  FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.ensure_cross_provider_conversation(uuid, text, uuid, text, uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.list_unified_inbox_page(
  p_company_id uuid,
  p_filter text,
  p_search text,
  p_limit integer,
  p_cursor_at timestamptz,
  p_cursor_key text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $list$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_restricted boolean;
  v_meta boolean;
  v_limit integer;
  v_raw text;
  v_like text;
  v_groups jsonb;
  v_has_more boolean;
BEGIN
  IF v_uid IS NULL OR p_company_id IS NULL
     OR p_filter IS NULL
     OR p_filter NOT IN ('all', 'unread', 'assigned', 'unassigned') THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  SELECT cu.role INTO v_role
    FROM public.company_users cu
   WHERE cu.user_id = v_uid
     AND cu.company_id = p_company_id
     AND cu.is_active IS TRUE;

  IF v_role = 'partner' AND NOT EXISTS (
    SELECT 1 FROM public.partner_company_assignments a
     WHERE a.partner_user_id = v_uid
       AND a.company_id = p_company_id
       AND a.is_active IS TRUE
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  IF v_role IS NULL THEN
    SELECT cu.role INTO v_role
      FROM public.companies child
      JOIN public.company_users cu ON cu.company_id = child.parent_company_id
      JOIN public.companies parent_company ON parent_company.id = child.parent_company_id
      JOIN public.partner_company_assignments a
        ON a.partner_user_id = cu.user_id AND a.company_id = child.id
     WHERE child.id = p_company_id
       AND cu.user_id = v_uid
       AND cu.role = 'partner'
       AND cu.is_active IS TRUE
       AND parent_company.company_type = 'parent'
       AND a.is_active IS TRUE
     LIMIT 1;
  END IF;

  IF v_role IS NULL THEN
    SELECT cu.role INTO v_role
      FROM public.companies child
      JOIN public.company_users cu ON cu.company_id = child.parent_company_id
      JOIN public.companies parent_company ON parent_company.id = child.parent_company_id
     WHERE child.id = p_company_id
       AND child.parent_company_id IS NOT NULL
       AND parent_company.company_type = 'parent'
       AND cu.user_id = v_uid
       AND cu.is_active IS TRUE
       AND cu.role IN ('super_admin', 'system_admin')
     LIMIT 1;
  END IF;

  IF v_role IS NULL OR v_role NOT IN (
    'super_admin', 'system_admin', 'partner', 'admin', 'manager', 'seller'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  SELECT c.meta_whatsapp_enabled INTO v_meta
    FROM public.companies c
   WHERE c.id = p_company_id;
  IF v_meta IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'forbidden');
  END IF;

  v_restricted := public.auth_chat_visibility_restricted(p_company_id);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 50);
  v_raw := NULLIF(left(btrim(COALESCE(p_search, '')), 80), '');
  v_like := replace(replace(replace(COALESCE(v_raw, ''), '\', '\\'), '%', '\%'), '_', '\_');

  WITH visible AS (
    SELECT
      'uazapi'::text AS provider,
      cc.id::text AS id,
      cc.instance_id,
      cc.lead_id,
      cc.contact_name,
      cc.contact_phone AS raw_phone,
      CASE WHEN COALESCE(l.is_over_plan, false) THEN NULL ELSE cc.contact_phone END AS phone,
      CASE WHEN COALESCE(l.is_over_plan, false) THEN NULL ELSE cc.last_message_content END AS preview,
      cc.last_message_at AS activity_at,
      GREATEST(COALESCE(cc.unread_count, 0), 0) AS unread_count,
      cc.assigned_to,
      COALESCE(l.is_over_plan, false) AS over_plan,
      CASE
        WHEN cc.lead_id IS NOT NULL AND cc.lead_id > 0
          THEN 'lead:' || p_company_id::text || ':' || cc.lead_id::text
        ELSE 'conv:uazapi:' || cc.id::text
      END AS group_key
    FROM public.chat_conversations cc
    LEFT JOIN public.leads l
      ON l.id = cc.lead_id
     AND l.company_id = cc.company_id
     AND l.deleted_at IS NULL
    WHERE cc.company_id = p_company_id
      AND cc.status = 'active'
      AND (NOT v_restricted OR cc.assigned_to = v_uid)
      AND (
        p_filter = 'all'
        OR (p_filter = 'unread' AND COALESCE(cc.unread_count, 0) > 0)
        OR (p_filter = 'assigned' AND cc.assigned_to = v_uid)
        OR (p_filter = 'unassigned' AND cc.assigned_to IS NULL)
      )
    UNION ALL
    SELECT
      'meta'::text,
      mc.id::text,
      mc.instance_id,
      mc.lead_id,
      mc.contact_name,
      mc.wa_id,
      CASE WHEN COALESCE(l.is_over_plan, false) THEN NULL ELSE mc.wa_id END,
      CASE WHEN COALESCE(l.is_over_plan, false) THEN NULL ELSE mc.last_message_preview END,
      mc.last_message_at,
      GREATEST(COALESCE(mc.unread_count, 0), 0),
      mc.assigned_to,
      COALESCE(l.is_over_plan, false),
      CASE
        WHEN mc.lead_id IS NOT NULL AND mc.lead_id > 0
          THEN 'lead:' || p_company_id::text || ':' || mc.lead_id::text
        ELSE 'conv:meta:' || mc.id::text
      END
    FROM public.meta_conversations mc
    JOIN public.meta_whatsapp_instances i
      ON i.id = mc.instance_id
     AND i.company_id = mc.company_id
     AND i.deleted_at IS NULL
    LEFT JOIN public.leads l
      ON l.id = mc.lead_id
     AND l.company_id = mc.company_id
     AND l.deleted_at IS NULL
    WHERE mc.company_id = p_company_id
      AND mc.status = 'active'
      AND (NOT v_restricted OR mc.assigned_to = v_uid)
      AND (
        p_filter = 'all'
        OR (p_filter = 'unread' AND COALESCE(mc.unread_count, 0) > 0)
        OR (p_filter = 'assigned' AND mc.assigned_to = v_uid)
        OR (p_filter = 'unassigned' AND mc.assigned_to IS NULL)
      )
  ),
  keys AS (
    SELECT DISTINCT v.group_key
      FROM visible v
     WHERE v_raw IS NULL
        OR v.contact_name ILIKE '%' || v_like || '%' ESCAPE '\'
        OR (
          NOT v.over_plan
          AND (
            v.raw_phone ILIKE '%' || v_like || '%' ESCAPE '\'
            OR (
              length(regexp_replace(v_raw, '\D', '', 'g')) >= 10
              AND v.raw_phone = ANY (public.br_mobile_phone_lookup_values(v_raw))
            )
          )
        )
  ),
  grouped AS (
    SELECT
      v.*,
      max(v.activity_at) OVER (PARTITION BY v.group_key) AS group_activity,
      sum(v.unread_count) OVER (PARTITION BY v.group_key) AS group_unread,
      row_number() OVER (
        PARTITION BY v.group_key
        ORDER BY v.activity_at DESC NULLS LAST, v.provider, v.id DESC
      ) AS rn
    FROM visible v
    JOIN keys k ON k.group_key = v.group_key
  ),
  heads AS (
    SELECT *
      FROM grouped
     WHERE rn = 1
       AND (
         p_cursor_key IS NULL
         OR (
           p_cursor_at IS NOT NULL
           AND (
             group_activity < p_cursor_at
             OR (group_activity = p_cursor_at AND group_key > p_cursor_key)
             OR group_activity IS NULL
           )
         )
         OR (
           p_cursor_at IS NULL
           AND group_activity IS NULL
           AND group_key > p_cursor_key
         )
       )
  ),
  page AS (
    SELECT *
      FROM heads
     ORDER BY group_activity DESC NULLS LAST, group_key ASC
     LIMIT v_limit + 1
  )
  SELECT
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'key', h.group_key,
          'company_id', p_company_id,
          'lead_id', CASE WHEN h.lead_id > 0 THEN h.lead_id ELSE NULL END,
          'title', COALESCE(h.contact_name, h.phone, 'Conversa'),
          'phone', COALESCE(h.phone, ''),
          'preview', COALESCE(h.preview, ''),
          'activity_at', h.group_activity,
          'unread_count', h.group_unread,
          'assigned_to', h.assigned_to,
          'providers', (
            SELECT COALESCE(jsonb_agg(DISTINCT g.provider), '[]'::jsonb)
              FROM grouped g
             WHERE g.group_key = h.group_key
          ),
          'conversations', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'provider', g.provider,
              'id', g.id,
              'company_id', p_company_id,
              'instance_id', g.instance_id,
              'lead_id', g.lead_id,
              'contact_name', g.contact_name,
              'contact_phone', g.phone,
              'preview', g.preview,
              'activity_at', g.activity_at,
              'unread_count', g.unread_count,
              'assigned_to', g.assigned_to
            ) ORDER BY g.activity_at DESC NULLS LAST, g.provider, g.id DESC), '[]'::jsonb)
              FROM grouped g
             WHERE g.group_key = h.group_key
          )
        )
        ORDER BY h.group_activity DESC NULLS LAST, h.group_key ASC
      )
      FROM (
        SELECT * FROM page
         ORDER BY group_activity DESC NULLS LAST, group_key ASC
         LIMIT v_limit
      ) h
    ), '[]'::jsonb),
    (SELECT count(*) > v_limit FROM page)
  INTO v_groups, v_has_more;

  RETURN jsonb_build_object(
    'success', true,
    'has_more', COALESCE(v_has_more, false),
    'groups', COALESCE(v_groups, '[]'::jsonb)
  );
END;
$list$;

REVOKE ALL ON FUNCTION public.list_unified_inbox_page(uuid, text, text, integer, timestamptz, text)
  FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.list_unified_inbox_page(uuid, text, text, integer, timestamptz, text)
  TO authenticated;
