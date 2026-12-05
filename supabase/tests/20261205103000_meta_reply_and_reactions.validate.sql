-- Mesma transação da migration. Sem \ir, sem psql e sem DATABASE_URL.
-- O executor envia o SQL da migration, este bloco e ROLLBACK.

DO $$
DECLARE
  v_parent uuid := gen_random_uuid();
  v_company_a uuid := gen_random_uuid();
  v_company_b uuid := gen_random_uuid();
  v_seller_a1 uuid := gen_random_uuid();
  v_seller_a2 uuid := gen_random_uuid();
  v_manager uuid := gen_random_uuid();
  v_partner uuid := gen_random_uuid();
  v_seller_b uuid := gen_random_uuid();
  v_parent_admin uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_instance_a uuid := gen_random_uuid();
  v_instance_a2 uuid := gen_random_uuid();
  v_instance_b uuid := gen_random_uuid();
  v_conv_a1 uuid := gen_random_uuid();
  v_conv_a2 uuid := gen_random_uuid();
  v_conv_a3 uuid := gen_random_uuid();
  v_conv_b uuid := gen_random_uuid();
  v_t timestamptz := '2026-12-05 12:00:00+00';
  v_result text;
  v_emoji text;
  v_n integer;
  v_messages integer;
  v_seen integer;
  v_seen_messages integer;
  r record;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname = 'public'
      AND p.proname = 'apply_meta_message_reaction'
      AND p.pronargs = 8
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'ACL de PUBLIC contem EXECUTE';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    JOIN pg_roles role ON role.oid = a.grantee
    WHERE n.nspname = 'public'
      AND p.proname = 'apply_meta_message_reaction'
      AND p.pronargs = 8
      AND role.rolname IN ('anon', 'authenticated')
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'ACL de anon ou authenticated contem EXECUTE';
  END IF;

  IF has_function_privilege('anon', 'public.apply_meta_message_reaction(uuid,uuid,uuid,text,text,text,timestamptz,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.apply_meta_message_reaction(uuid,uuid,uuid,text,text,text,timestamptz,text)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'anon ou authenticated herda EXECUTE';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.apply_meta_message_reaction(uuid,uuid,uuid,text,text,text,timestamptz,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role sem EXECUTE';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint fk
    JOIN pg_class rel ON rel.oid = fk.conrelid
    WHERE rel.relname = 'meta_message_reactions'
      AND fk.conname = 'mmr_conversation_fk'
      AND fk.contype = 'f'
      AND EXISTS (
        SELECT 1
        FROM pg_constraint uk
        WHERE uk.conrelid = fk.confrelid
          AND uk.contype IN ('u', 'p')
          AND uk.conkey = fk.confkey
      )
  ) THEN
    RAISE EXCEPTION 'FK sem a UNIQUE (company_id, instance_id, id)';
  END IF;

  INSERT INTO auth.users (id) VALUES
    (v_seller_a1), (v_seller_a2), (v_manager), (v_partner),
    (v_seller_b), (v_parent_admin), (v_stranger);

  INSERT INTO public.companies (id, name, company_type, meta_whatsapp_enabled, chat_visibility_by_assigned_to)
  VALUES (v_parent, 'mmr-probe-parent', 'parent', false, false);

  INSERT INTO public.companies (id, name, company_type, parent_company_id, meta_whatsapp_enabled, chat_visibility_by_assigned_to)
  VALUES
    (v_company_a, 'mmr-probe-a', 'client', v_parent, true, true),
    (v_company_b, 'mmr-probe-b', 'client', NULL, true, true);

  INSERT INTO public.company_users (company_id, user_id, role, is_active) VALUES
    (v_parent, v_parent_admin, 'super_admin', true),
    (v_company_a, v_seller_a1, 'seller', true),
    (v_company_a, v_seller_a2, 'seller', true),
    (v_company_a, v_manager, 'manager', true),
    (v_company_a, v_partner, 'partner', true),
    (v_company_b, v_seller_b, 'seller', true);

  INSERT INTO public.partner_company_assignments (partner_user_id, company_id, assigned_by, is_active)
  VALUES (v_partner, v_company_a, v_parent_admin, true);

  INSERT INTO public.meta_whatsapp_instances (id, company_id, phone_number_id, waba_id, status) VALUES
    (v_instance_a, v_company_a, 'mmr-a-' || v_instance_a::text, 'mmr-waba-a', 'connected'),
    (v_instance_a2, v_company_a, 'mmr-a2-' || v_instance_a2::text, 'mmr-waba-a2', 'connected'),
    (v_instance_b, v_company_b, 'mmr-b-' || v_instance_b::text, 'mmr-waba-b', 'connected');

  INSERT INTO public.meta_conversations (id, company_id, instance_id, wa_id, assigned_to) VALUES
    (v_conv_a1, v_company_a, v_instance_a, '15550001001', v_seller_a1),
    (v_conv_a2, v_company_a, v_instance_a, '15550001002', v_seller_a2),
    (v_conv_a3, v_company_a, v_instance_a2, '15550001003', v_seller_a1),
    (v_conv_b, v_company_b, v_instance_b, '15550002001', v_seller_b);

  INSERT INTO public.meta_messages (company_id, instance_id, conversation_id, meta_message_id, direction, message_type, body)
  VALUES
    (v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'inbound', 'text', 'a1'),
    (v_company_a, v_instance_a, v_conv_a2, 'wamid.MMR.A2', 'inbound', 'text', 'a2'),
    (v_company_b, v_instance_b, v_conv_b, 'wamid.MMR.B', 'inbound', 'text', 'b');

  SELECT count(*) INTO v_messages FROM public.meta_messages
  WHERE conversation_id IN (v_conv_a1, v_conv_a2, v_conv_a3, v_conv_b);

  CREATE TEMP TABLE mmr_conv_before ON COMMIT DROP AS
  SELECT id, unread_count, last_message_at, last_message_preview
  FROM public.meta_conversations
  WHERE id IN (v_conv_a1, v_conv_a2, v_conv_a3, v_conv_b);

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', '👍', v_t, 'wamid.MMR.SRC.A1'
  );
  IF v_result IS DISTINCT FROM 'applied' THEN
    RAISE EXCEPTION 'reacao no alvo certo: %', v_result;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_b, v_instance_b, v_conv_b, 'wamid.MMR.A1', 'customer', '😂', v_t, 'wamid.MMR.SRC.CROSS'
  );
  IF v_result IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'alvo de outra empresa: %', v_result;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a2, ' wamid.MMR.A1 ', 'customer', '😂', v_t, 'wamid.MMR.SRC.OTHERCONV'
  );
  IF v_result IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'alvo de outra conversa: %', v_result;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a2, v_conv_a3, 'wamid.MMR.A1', 'customer', '😂', v_t, 'wamid.MMR.SRC.OTHERINST'
  );
  IF v_result IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'alvo de outra instancia: %', v_result;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.MISSING', 'customer', '🙏', v_t, 'wamid.MMR.SRC.MISSING'
  );
  IF v_result IS DISTINCT FROM 'applied' THEN
    RAISE EXCEPTION 'alvo inexistente: %', v_result;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.meta_messages WHERE btrim(meta_message_id) = 'wamid.MMR.MISSING'
  ) THEN
    RAISE EXCEPTION 'alvo inexistente criou mensagem';
  END IF;

  SELECT emoji INTO v_emoji
  FROM public.meta_message_reactions
  WHERE target_wamid = 'wamid.MMR.A1' AND actor = 'customer';
  IF v_emoji IS DISTINCT FROM '👍' THEN
    RAISE EXCEPTION 'alvo alheio alterou a reacao original: %', v_emoji;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', NULL, v_t, 'wamid.MMR.SRC.REMOVE'
  );
  IF v_result IS DISTINCT FROM 'removed' THEN
    RAISE EXCEPTION 'remocao: %', v_result;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.meta_message_reactions
  WHERE company_id = v_company_a
    AND target_wamid = 'wamid.MMR.A1'
    AND actor = 'customer'
    AND emoji IS NULL;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'linha de tombstone ausente: %', v_n;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', '👍', v_t - interval '1 second', 'wamid.MMR.SRC.LATE'
  );
  IF v_result IS DISTINCT FROM 'stale' THEN
    RAISE EXCEPTION 'evento atrasado: %', v_result;
  END IF;

  SELECT count(*) INTO v_n
  FROM public.meta_message_reactions
  WHERE target_wamid = 'wamid.MMR.A1' AND actor = 'customer' AND emoji IS NULL;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'evento atrasado apagou o tombstone: %', v_n;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', '🙏', v_t + interval '1 second', 'wamid.MMR.SRC.NEW'
  );
  IF v_result IS DISTINCT FROM 'applied' THEN
    RAISE EXCEPTION 'troca posterior ao tombstone: %', v_result;
  END IF;

  SELECT emoji INTO v_emoji
  FROM public.meta_message_reactions
  WHERE target_wamid = 'wamid.MMR.A1' AND actor = 'customer';
  IF v_emoji IS DISTINCT FROM '🙏' THEN
    RAISE EXCEPTION 'troca nao gravou: %', v_emoji;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', '🙏', v_t + interval '1 second', 'wamid.MMR.SRC.NEW'
  );
  IF v_result IS DISTINCT FROM 'duplicate' THEN
    RAISE EXCEPTION 'duplicidade: %', v_result;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a2, 'wamid.MMR.A2', 'customer', '😀', v_t, 'wamid.MMR.SRC.ORDER.A'
  );
  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a2, 'wamid.MMR.A2', 'customer', '❤️', v_t, 'wamid.MMR.SRC.ORDER.B'
  );
  SELECT emoji INTO v_emoji FROM public.meta_message_reactions
  WHERE target_wamid = 'wamid.MMR.A2' AND actor = 'customer';
  IF v_emoji IS DISTINCT FROM '❤️' THEN
    RAISE EXCEPTION 'desempate A depois B: %', v_emoji;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_b, v_instance_b, v_conv_b, 'wamid.MMR.B', 'customer', '❤️', v_t, 'wamid.MMR.SRC.ORDER.B2'
  );
  v_result := public.apply_meta_message_reaction(
    v_company_b, v_instance_b, v_conv_b, 'wamid.MMR.B', 'customer', '😀', v_t, 'wamid.MMR.SRC.ORDER.A2'
  );
  SELECT emoji INTO v_emoji FROM public.meta_message_reactions
  WHERE target_wamid = 'wamid.MMR.B' AND actor = 'customer';
  IF v_emoji IS DISTINCT FROM '❤️' THEN
    RAISE EXCEPTION 'desempate B depois A: %', v_emoji;
  END IF;

  v_result := public.apply_meta_message_reaction(
    v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'business', '👍', v_t, 'wamid.MMR.SRC.BIZ'
  );
  IF v_result IS DISTINCT FROM 'applied' THEN
    RAISE EXCEPTION 'reacao do business: %', v_result;
  END IF;

  SELECT emoji INTO v_emoji FROM public.meta_message_reactions
  WHERE target_wamid = 'wamid.MMR.A1' AND actor = 'customer';
  IF v_emoji IS DISTINCT FROM '🙏' THEN
    RAISE EXCEPTION 'business substituiu o customer: %', v_emoji;
  END IF;

  BEGIN
    INSERT INTO public.meta_message_reactions (
      company_id, instance_id, conversation_id, target_wamid, actor, emoji, event_at, source_wamid
    ) VALUES (
      v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', '😂', v_t, 'wamid.MMR.SRC.RACE.DIRECT'
    );
    RAISE EXCEPTION 'chave unica do ator nao barrou o segundo insert';
  EXCEPTION
    WHEN unique_violation THEN
      NULL;
  END;

  CREATE TEMP TABLE mmr_expect (
    user_id uuid,
    company_id uuid,
    conversation_id uuid,
    expected integer
  ) ON COMMIT DROP;

  INSERT INTO mmr_expect VALUES
    (v_seller_a1, v_company_a, v_conv_a1, 3),
    (v_seller_a1, v_company_a, v_conv_a2, 0),
    (v_seller_a1, v_company_b, v_conv_b, 0),
    (v_seller_a2, v_company_a, v_conv_a2, 1),
    (v_seller_a2, v_company_a, v_conv_a1, 0),
    (v_manager, v_company_a, v_conv_a1, 3),
    (v_manager, v_company_a, v_conv_a2, 1),
    (v_manager, v_company_b, v_conv_b, 0),
    (v_partner, v_company_a, v_conv_a1, 3),
    (v_partner, v_company_a, v_conv_a2, 1),
    (v_partner, v_company_b, v_conv_b, 0),
    (v_seller_b, v_company_b, v_conv_b, 1),
    (v_seller_b, v_company_a, v_conv_a1, 0),
    (v_parent_admin, v_company_a, v_conv_a1, 3),
    (v_parent_admin, v_company_a, v_conv_a2, 1),
    (v_parent_admin, v_company_b, v_conv_b, 0),
    (v_stranger, v_company_a, v_conv_a1, 0),
    (v_stranger, v_company_b, v_conv_b, 0);

  FOR r IN SELECT * FROM mmr_expect LOOP
    PERFORM set_config('request.jwt.claim.sub', r.user_id::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_seen
    FROM public.meta_message_reactions
    WHERE company_id = r.company_id
      AND conversation_id = r.conversation_id;
    SELECT count(*) INTO v_seen_messages
    FROM public.meta_messages
    WHERE company_id = r.company_id
      AND conversation_id = r.conversation_id
      AND meta_message_id LIKE 'wamid.MMR.%';
    EXECUTE 'RESET ROLE';

    IF v_seen IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'RLS usuario % conversa % viu % esperado %', r.user_id, r.conversation_id, v_seen, r.expected;
    END IF;
    IF r.expected = 0 AND v_seen_messages IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'reacao ocultou mensagem visivel na conversa %', r.conversation_id;
    END IF;
    IF r.expected > 0 AND v_seen_messages IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'reacao visivel sem a mensagem da conversa %', r.conversation_id;
    END IF;
  END LOOP;

  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_seller_a1::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    INSERT INTO public.meta_message_reactions (
      company_id, instance_id, conversation_id, target_wamid, actor, emoji, event_at
    ) VALUES (
      v_company_a, v_instance_a, v_conv_a1, 'wamid.MMR.A1', 'customer', '😂', v_t
    );
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'authenticated gravou reacao';
  EXCEPTION
    WHEN insufficient_privilege THEN
      EXECUTE 'RESET ROLE';
  END;

  IF (
    SELECT count(*) FROM public.meta_messages
    WHERE conversation_id IN (v_conv_a1, v_conv_a2, v_conv_a3, v_conv_b)
  ) IS DISTINCT FROM v_messages THEN
    RAISE EXCEPTION 'reacao criou ou apagou mensagem';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.meta_conversations c
    JOIN mmr_conv_before b ON b.id = c.id
    WHERE c.unread_count IS DISTINCT FROM b.unread_count
       OR c.last_message_at IS DISTINCT FROM b.last_message_at
       OR c.last_message_preview IS DISTINCT FROM b.last_message_preview
  ) THEN
    RAISE EXCEPTION 'reacao alterou nao lidas ou ultima mensagem';
  END IF;
END $$;

ROLLBACK;
