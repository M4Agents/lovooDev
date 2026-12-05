-- Mesma transação da migration. Sem \ir, sem psql e sem DATABASE_URL.
-- O executor envia o SQL da migration, este bloco e permanece no ROLLBACK final.

DO $$
DECLARE
  v_company uuid := gen_random_uuid();
  v_parent uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_seller uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_partner uuid := gen_random_uuid();
  v_partner_out uuid := gen_random_uuid();
  v_parent_admin uuid := gen_random_uuid();
  v_inactive uuid := gen_random_uuid();
  v_unassigned uuid := gen_random_uuid();
  v_instance uuid := gen_random_uuid();
  v_instance_other uuid := gen_random_uuid();
  v_conv uuid := gen_random_uuid();
  v_conv_other uuid := gen_random_uuid();
  v_due uuid := gen_random_uuid();
  v_future uuid := gen_random_uuid();
  v_prod uuid := gen_random_uuid();
  v_edit uuid := gen_random_uuid();
  v_series uuid := gen_random_uuid();
  v_first uuid := gen_random_uuid();
  v_second uuid := gen_random_uuid();
  v_all uuid := gen_random_uuid();
  v_asset uuid := gen_random_uuid();
  v_known uuid := gen_random_uuid();
  v_instance_same uuid := gen_random_uuid();
  v_history uuid := gen_random_uuid();
  v_plain uuid := gen_random_uuid();
  v_block uuid := gen_random_uuid();
  v_go uuid := gen_random_uuid();
  v_unk uuid := gen_random_uuid();
  v_stale uuid := gen_random_uuid();
  v_next_series uuid := gen_random_uuid();
  v_next_a uuid := gen_random_uuid();
  v_next_b uuid := gen_random_uuid();
  v_result text;
  v_status text;
  v_count integer;
  v_seen integer;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname = 'public'
      AND p.proname = 'claim_meta_scheduled_messages'
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC executa o claim';
  END IF;

  INSERT INTO auth.users (id) VALUES
    (v_seller), (v_stranger), (v_partner), (v_partner_out), (v_parent_admin), (v_inactive), (v_unassigned);
  INSERT INTO public.companies (id, name, company_type, meta_whatsapp_enabled, chat_visibility_by_assigned_to)
  VALUES
    (v_parent, 'msm-parent', 'parent', true, false),
    (v_other, 'msm-probe-b', 'client', true, true);
  INSERT INTO public.companies (id, name, company_type, parent_company_id, meta_whatsapp_enabled, chat_visibility_by_assigned_to)
  VALUES (v_company, 'msm-probe', 'client', v_parent, true, true);
  INSERT INTO public.company_users (company_id, user_id, role, is_active)
  VALUES
    (v_company, v_seller, 'seller', true),
    (v_company, v_unassigned, 'seller', true),
    (v_company, v_inactive, 'seller', false),
    (v_company, v_partner, 'partner', true),
    (v_company, v_partner_out, 'partner', true),
    (v_parent, v_parent_admin, 'super_admin', true);
  INSERT INTO public.partner_company_assignments (partner_user_id, company_id, assigned_by, is_active)
  VALUES (v_partner, v_company, v_parent_admin, true);
  INSERT INTO public.meta_whatsapp_instances (id, company_id, phone_number_id, waba_id, status)
  VALUES
    (v_instance, v_company, 'msm-' || v_instance::text, 'msm-waba', 'connected'),
    (v_instance_other, v_other, 'msm-' || v_instance_other::text, 'msm-waba-b', 'connected');
  INSERT INTO public.meta_conversations (id, company_id, instance_id, wa_id, assigned_to)
  VALUES
    (v_conv, v_company, v_instance, '15550002001', v_seller),
    (v_conv_other, v_other, v_instance_other, '15550002002', NULL);

  INSERT INTO public.meta_scheduled_messages (
    id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for
  ) VALUES
    (v_due, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'agora',
      'America/Sao_Paulo', DATE '2026-12-05', TIME '09:00', now() - interval '1 minute'),
    (v_future, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'depois',
      'America/Sao_Paulo', DATE '2026-12-06', TIME '09:00', now() + interval '1 day'),
    (v_prod, v_company, v_instance, v_conv, v_seller, 'prod', 'text', 'prod',
      'America/Sao_Paulo', DATE '2026-12-05', TIME '09:00', now() - interval '1 minute');

  SELECT count(*) INTO v_count FROM public.claim_meta_scheduled_messages('dev', 20);
  IF v_count IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'claim dev pegou % linhas', v_count;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.meta_scheduled_messages
    WHERE id = v_prod AND status IS DISTINCT FROM 'pending'
  ) THEN
    RAISE EXCEPTION 'claim dev alterou a fila prod';
  END IF;
  SELECT count(*) INTO v_count FROM public.claim_meta_scheduled_messages('prod', 20);
  IF v_count IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'claim prod pegou % linhas', v_count;
  END IF;
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_future;
  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'claim prod alterou pendencia dev: %', v_status;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.meta_scheduled_messages
    WHERE id = v_future AND status IS DISTINCT FROM 'pending'
  ) THEN
    RAISE EXCEPTION 'claim pegou ocorrencia futura';
  END IF;

  SELECT count(*) INTO v_count FROM public.claim_meta_scheduled_messages('dev', 20);
  IF v_count IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'segundo claim reenviou: %', v_count;
  END IF;

  v_result := public.settle_meta_scheduled_message(v_due, 'dev', 'uncertain', NULL, 'delivery_unconfirmed', 'Não foi possível confirmar o envio. Ele não será repetido.');
  IF v_result IS DISTINCT FROM 'uncertain' THEN
    RAISE EXCEPTION 'incerto: %', v_result;
  END IF;
  SELECT count(*) INTO v_count FROM public.claim_meta_scheduled_messages('dev', 20);
  IF v_count IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'incerto voltou para a fila: %', v_count;
  END IF;

  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now() - interval '3 minutes', graph_message_id = NULL
  WHERE id = v_due;
  PERFORM public.claim_meta_scheduled_messages('dev', 20);
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_due;
  IF v_status IS DISTINCT FROM 'uncertain' THEN
    RAISE EXCEPTION 'processamento antigo voltou a pending: %', v_status;
  END IF;

  INSERT INTO public.meta_scheduled_messages (
    id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for
  ) VALUES (
    v_known, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'ja enviada',
    'America/Sao_Paulo', DATE '2026-12-05', TIME '09:05', now() - interval '1 minute'
  );
  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now() - interval '3 minutes', graph_message_id = 'wamid.known'
  WHERE id = v_known;
  PERFORM public.claim_meta_scheduled_messages('dev', 20);
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_known;
  IF v_status IS DISTINCT FROM 'sent' THEN
    RAISE EXCEPTION 'wamid conhecido foi reenviado: %', v_status;
  END IF;
  SELECT count(*) INTO v_count
  FROM public.claim_meta_scheduled_messages('dev', 20) AS claimed
  WHERE claimed.id = v_known;
  IF v_count IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'sent entrou de novo no claim';
  END IF;

  v_result := public.revise_meta_scheduled_message(
    v_company, v_future, 'prod', 'text', 'editada', NULL, NULL, NULL, NULL,
    'America/Sao_Paulo', DATE '2026-12-06', TIME '10:00', now() + interval '2 days',
    'none', '{}'::jsonb, false, 'next_only'
  );
  IF v_result IS DISTINCT FROM 'conflict' THEN
    RAISE EXCEPTION 'edicao cruzou runtime: %', v_result;
  END IF;
  v_result := public.revise_meta_scheduled_message(
    v_company, v_future, 'dev', 'text', 'editada', NULL, NULL, NULL, NULL,
    'America/Sao_Paulo', DATE '2026-12-06', TIME '10:00', now() + interval '2 days',
    'none', '{}'::jsonb, false, 'next_only'
  );
  IF v_result IS DISTINCT FROM 'revised' THEN
    RAISE EXCEPTION 'edicao pendente: %', v_result;
  END IF;

  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now()
  WHERE id = v_future;
  v_result := public.revise_meta_scheduled_message(
    v_company, v_future, 'dev', 'text', 'tarde', NULL, NULL, NULL, NULL,
    'America/Sao_Paulo', DATE '2026-12-06', TIME '11:00', now() + interval '3 days',
    'none', '{}'::jsonb, false, 'next_only'
  );
  IF v_result IS DISTINCT FROM 'conflict' THEN
    RAISE EXCEPTION 'edicao durante claim: %', v_result;
  END IF;
  v_result := public.cancel_meta_scheduled_message(v_company, v_future, 'prod', 'Agendamento cancelado.');
  IF v_result IS DISTINCT FROM 'conflict' THEN
    RAISE EXCEPTION 'cancelamento cruzou runtime: %', v_result;
  END IF;
  v_result := public.cancel_meta_scheduled_message(v_company, v_future, 'dev', 'Agendamento cancelado.');
  IF v_result IS DISTINCT FROM 'cancel_requested' THEN
    RAISE EXCEPTION 'cancelamento durante claim: %', v_result;
  END IF;

  INSERT INTO public.meta_scheduled_messages (
    id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for
  ) VALUES (
    v_edit, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'cancelar',
    'America/Sao_Paulo', DATE '2026-12-07', TIME '09:00', now() + interval '2 days'
  );
  v_result := public.cancel_meta_scheduled_message(v_company, v_edit, 'dev', 'Agendamento cancelado.');
  IF v_result IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'cancelamento pendente: %', v_result;
  END IF;

  INSERT INTO public.meta_scheduled_messages (
    id, series_id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for, occurrence_at,
    recurring_type, cancel_if_lead_replies, cancel_scope
  ) VALUES
    (v_first, v_series, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'primeira',
      'America/Sao_Paulo', DATE '2026-12-08', TIME '09:00', now() + interval '3 days', now() + interval '3 days',
      'daily', true, 'next_only'),
    (v_second, v_series, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'segunda',
      'America/Sao_Paulo', DATE '2026-12-09', TIME '09:00', now() + interval '4 days', now() + interval '4 days',
      'daily', true, 'next_only'),
    (v_all, v_series, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'serie',
      'America/Sao_Paulo', DATE '2026-12-10', TIME '09:00', now() + interval '5 days', now() + interval '5 days',
      'daily', true, 'all_future');

  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      series_id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for, occurrence_at
    )
    SELECT series_id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, 'duplicada',
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for, occurrence_at
    FROM public.meta_scheduled_messages
    WHERE id = v_first;
    RAISE EXCEPTION 'ocorrencia duplicada passou';
  EXCEPTION
    WHEN unique_violation THEN
      NULL;
  END;

  PERFORM public.cancel_meta_scheduled_on_reply(v_company, v_instance, v_conv, 'prod');
  IF EXISTS (
    SELECT 1 FROM public.meta_scheduled_messages
    WHERE id IN (v_first, v_second, v_all) AND status IS DISTINCT FROM 'pending'
  ) THEN
    RAISE EXCEPTION 'webhook prod cancelou agendamento dev';
  END IF;
  PERFORM public.cancel_meta_scheduled_on_reply(v_company, v_instance, v_conv, 'dev');
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_first;
  IF v_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'proxima ocorrencia nao foi cancelada: %', v_status;
  END IF;
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_second;
  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'ocorrencia seguinte foi cancelada no next_only: %', v_status;
  END IF;
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_all;
  IF v_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'serie futura nao foi cancelada: %', v_status;
  END IF;
  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      series_id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_series, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'depois do fim',
      'America/Sao_Paulo', DATE '2026-12-28', TIME '09:00', now() + interval '23 days'
    );
    RAISE EXCEPTION 'serie encerrada aceitou ocorrencia';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
  INSERT INTO public.meta_scheduled_messages (
    id, series_id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for,
    recurring_type, cancel_if_lead_replies, cancel_scope
  ) VALUES (
    v_next_a, v_next_series, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'so a proxima',
    'America/Sao_Paulo', DATE '2026-12-18', TIME '09:00', now() + interval '13 days',
    'daily', true, 'next_only'
  );
  PERFORM public.cancel_meta_scheduled_on_reply(v_company, v_instance, v_conv, 'dev');
  INSERT INTO public.meta_scheduled_messages (
    id, series_id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for,
    recurring_type, cancel_if_lead_replies, cancel_scope
  ) VALUES (
    v_next_b, v_next_series, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'ocorrencia nova',
    'America/Sao_Paulo', DATE '2026-12-19', TIME '09:00', now() + interval '14 days',
    'daily', true, 'next_only'
  );
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_next_b;
  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'next_only bloqueou ocorrencia nova: %', v_status;
  END IF;

  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      company_id, instance_id, conversation_id, created_by, runtime, message_kind, body, media_asset_id,
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_company, v_instance, v_conv, v_seller, 'dev', 'image', NULL, NULL,
      'America/Sao_Paulo', DATE '2026-12-11', TIME '09:00', now() + interval '6 days'
    );
    RAISE EXCEPTION 'midia sem referencia permanente passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  INSERT INTO public.company_media_library (
    id, company_id, original_filename, s3_key, file_type, mime_type, file_size
  ) VALUES (
    v_asset, v_company, 'msm-probe.png', 'msm/' || v_asset::text, 'image', 'image/png', 1
  );
  INSERT INTO public.meta_scheduled_messages (
    company_id, instance_id, conversation_id, created_by, runtime, message_kind,
    media_asset_id, timezone, scheduled_local_date, scheduled_local_time, scheduled_for
  ) VALUES (
    v_company, v_instance, v_conv, v_seller, 'dev', 'image',
    v_asset, 'America/Sao_Paulo', DATE '2026-12-11', TIME '09:00', now() + interval '6 days'
  );

  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      company_id, instance_id, conversation_id, created_by, runtime, message_kind,
      template_name, template_language, timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_company, v_instance, v_conv, v_seller, 'dev', 'template',
      'https://signed.example/file', 'pt_BR', 'America/Sao_Paulo', DATE '2026-12-12', TIME '09:00', now() + interval '7 days'
    );
    RAISE EXCEPTION 'template com URL passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_company, v_instance, v_conv, v_seller, 'dev', 'text', NULL,
      'America/Sao_Paulo', DATE '2026-12-15', TIME '09:00', now() + interval '10 days'
    );
    RAISE EXCEPTION 'texto sem body passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      company_id, instance_id, conversation_id, created_by, runtime, message_kind,
      template_name, template_language, timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_company, v_instance, v_conv, v_seller, 'dev', 'template',
      NULL, NULL, 'America/Sao_Paulo', DATE '2026-12-16', TIME '09:00', now() + interval '11 days'
    );
    RAISE EXCEPTION 'template sem nome passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
  BEGIN
    UPDATE public.meta_scheduled_messages
    SET status = 'sent', graph_message_id = NULL
    WHERE id = v_edit;
    RAISE EXCEPTION 'sent sem wamid passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
  BEGIN
    UPDATE public.meta_scheduled_messages
    SET status = 'failed', failure_code = 'provider_rejected', failure_reason = NULL
    WHERE id = v_edit;
    RAISE EXCEPTION 'falha sem motivo passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  INSERT INTO public.meta_scheduled_messages (
    id, company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
    timezone, scheduled_local_date, scheduled_local_time, scheduled_for
  ) VALUES
    (v_block, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'bloquear',
      'America/Sao_Paulo', DATE '2026-12-05', TIME '09:10', now() - interval '1 minute'),
    (v_go, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'enviar',
      'America/Sao_Paulo', DATE '2026-12-05', TIME '09:11', now() - interval '1 minute'),
    (v_unk, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'incerto',
      'America/Sao_Paulo', DATE '2026-12-05', TIME '09:12', now() - interval '1 minute'),
    (v_stale, v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'antigo',
      'America/Sao_Paulo', DATE '2026-12-05', TIME '09:13', now() - interval '1 minute');
  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now(), cancel_requested = true
  WHERE id = v_block;
  v_result := public.authorize_meta_scheduled_submission(v_block, 'dev');
  IF v_result IS DISTINCT FROM 'blocked' THEN
    RAISE EXCEPTION 'cancelamento anterior autorizou envio: %', v_result;
  END IF;
  v_result := public.settle_meta_scheduled_message(v_block, 'dev', 'sent', 'wamid.blocked', NULL, NULL);
  IF v_result IS DISTINCT FROM 'conflict' THEN
    RAISE EXCEPTION 'envio sem autorizacao: %', v_result;
  END IF;
  v_result := public.settle_meta_scheduled_message(v_block, 'dev', 'cancelled', NULL, 'cancelled', 'Agendamento cancelado antes da confirmação do envio.');
  IF v_result IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'cancelamento anterior nao encerrou: %', v_result;
  END IF;

  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now()
  WHERE id = v_go;
  v_result := public.authorize_meta_scheduled_submission(v_go, 'dev');
  IF v_result IS DISTINCT FROM 'authorized' THEN
    RAISE EXCEPTION 'autorizacao: %', v_result;
  END IF;
  v_result := public.cancel_meta_scheduled_message(v_company, v_go, 'dev', 'tarde');
  IF v_result IS DISTINCT FROM 'cancel_requested' THEN
    RAISE EXCEPTION 'cancelamento apos submissao: %', v_result;
  END IF;
  v_result := public.settle_meta_scheduled_message(v_go, 'dev', 'sent', 'wamid.go', NULL, NULL);
  IF v_result IS DISTINCT FROM 'sent' THEN
    RAISE EXCEPTION 'confirmacao da Graph perdeu para o cancelamento: %', v_result;
  END IF;

  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now() - interval '3 minutes', submission_started_at = now() - interval '3 minutes', cancel_requested = true
  WHERE id = v_stale;
  PERFORM public.claim_meta_scheduled_messages('dev', 20);
  SELECT status INTO v_status FROM public.meta_scheduled_messages WHERE id = v_stale;
  IF v_status IS DISTINCT FROM 'uncertain' THEN
    RAISE EXCEPTION 'ausencia de wamid virou %', v_status;
  END IF;

  UPDATE public.meta_scheduled_messages
  SET status = 'processing', claimed_at = now(), cancel_requested = false, submission_started_at = NULL, failure_code = NULL, failure_reason = NULL
  WHERE id = v_unk;
  v_result := public.authorize_meta_scheduled_submission(v_unk, 'dev');
  IF v_result IS DISTINCT FROM 'authorized' THEN
    RAISE EXCEPTION 'autorizacao do incerto: %', v_result;
  END IF;
  PERFORM public.cancel_meta_scheduled_message(v_company, v_unk, 'dev', 'durante');
  v_result := public.settle_meta_scheduled_message(v_unk, 'dev', 'uncertain', NULL, 'delivery_unconfirmed', 'Não foi possível confirmar o envio. Ele não será repetido.');
  IF v_result IS DISTINCT FROM 'uncertain' THEN
    RAISE EXCEPTION 'resultado desconhecido: %', v_result;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_seller::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen
  FROM public.meta_scheduled_messages
  WHERE company_id = v_company AND conversation_id = v_conv;
  EXECUTE 'RESET ROLE';
  IF v_seen < 1 THEN
    RAISE EXCEPTION 'seller atribuido nao viu o agendamento';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_stranger::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_company;
  EXECUTE 'RESET ROLE';
  IF v_seen IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'estranho viu agendamento: %', v_seen;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_partner::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_company;
  EXECUTE 'RESET ROLE';
  IF v_seen < 1 THEN
    RAISE EXCEPTION 'partner atribuido nao viu o agendamento';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_partner_out::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_company;
  EXECUTE 'RESET ROLE';
  IF v_seen IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'partner sem atribuicao viu agendamento: %', v_seen;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_parent_admin::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_company;
  EXECUTE 'RESET ROLE';
  IF v_seen < 1 THEN
    RAISE EXCEPTION 'admin da parent nao viu o client';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_parent_admin::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_other;
  EXECUTE 'RESET ROLE';
  IF v_seen IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'admin da parent viu client alheio: %', v_seen;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_inactive::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_company;
  EXECUTE 'RESET ROLE';
  IF v_seen IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'usuario inativo viu agendamento: %', v_seen;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_unassigned::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_seen FROM public.meta_scheduled_messages WHERE company_id = v_company;
  EXECUTE 'RESET ROLE';
  IF v_seen IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'vendedor nao atribuido viu agendamento: %', v_seen;
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_seller::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    INSERT INTO public.meta_scheduled_messages (
      company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_company, v_instance, v_conv, v_seller, 'dev', 'text', 'direto',
      'America/Sao_Paulo', DATE '2026-12-13', TIME '09:00', now() + interval '8 days'
    );
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'authenticated gravou agendamento';
  EXCEPTION
    WHEN insufficient_privilege THEN
      EXECUTE 'RESET ROLE';
  END;

  IF EXISTS (
    SELECT 1 FROM public.chat_scheduled_messages
    WHERE company_id IN (v_company, v_other)
  ) THEN
    RAISE EXCEPTION 'agendamento Meta entrou na fila Uazapi';
  END IF;

  IF has_function_privilege('authenticated', 'public.claim_meta_scheduled_messages(text, integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.claim_meta_scheduled_messages(text, integer)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'grant do claim incorreto';
  END IF;
  v_result := public.cancel_meta_scheduled_message(v_other, v_second, 'dev', 'outra empresa');
  IF v_result IS DISTINCT FROM 'conflict' THEN
    RAISE EXCEPTION 'cancelamento cruzou empresa: %', v_result;
  END IF;

  INSERT INTO public.meta_whatsapp_instances (id, company_id, phone_number_id, waba_id, status)
  VALUES (v_instance_same, v_company, 'msm-' || v_instance_same::text, 'msm-waba-2', 'connected');
  BEGIN
    INSERT INTO public.meta_scheduled_messages (
      company_id, instance_id, conversation_id, created_by, runtime, message_kind, body,
      timezone, scheduled_local_date, scheduled_local_time, scheduled_for
    ) VALUES (
      v_company, v_instance_same, v_conv, v_seller, 'dev', 'text', 'instancia errada',
      'America/Sao_Paulo', DATE '2026-12-14', TIME '09:00', now() + interval '9 days'
    );
    RAISE EXCEPTION 'conversa de outra instancia passou';
  EXCEPTION
    WHEN foreign_key_violation THEN
      NULL;
  END;

  INSERT INTO public.meta_messages (
    id, company_id, conversation_id, instance_id, meta_message_id, direction, message_type, body
  ) VALUES (
    v_plain, v_company, v_conv, v_instance, 'wamid.atual', 'inbound', 'text', 'insert atual'
  );
  INSERT INTO public.meta_messages (
    id, company_id, conversation_id, instance_id, meta_message_id, direction, message_type, body, scheduled_message_id
  ) VALUES (
    v_history, v_company, v_conv, v_instance, 'local.scheduled.' || v_second::text, 'outbound', 'text', 'agendada', v_second
  );
  UPDATE public.meta_scheduled_messages
  SET history_message_id = v_history
  WHERE id = v_second;
  BEGIN
    UPDATE public.meta_scheduled_messages
    SET history_message_id = v_plain
    WHERE id = v_second;
    RAISE EXCEPTION 'historico sem vinculo passou';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
  BEGIN
    INSERT INTO public.meta_messages (
      company_id, conversation_id, instance_id, meta_message_id, direction, message_type, body, scheduled_message_id
    ) VALUES (
      v_other, v_conv_other, v_instance_other, 'local.scheduled.cross', 'outbound', 'text', 'cruzada', v_second
    );
    RAISE EXCEPTION 'historico cruzou empresa';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;
END $$;

ROLLBACK;
