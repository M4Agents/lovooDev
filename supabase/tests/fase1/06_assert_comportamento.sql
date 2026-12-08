-- T01 a T16, T19, T20, T23 e T27.
-- T12 cria um par novo depois do T28, com nome do lead diferente do
-- contact_name anterior, para a trigger reversa nao igualar os dois lados
-- antes da operacao observada.
-- T22 nao roda aqui: o funil real nao faz parte deste schema.

\ir 00_guard.sql

DO $behavior$
DECLARE
  v_name text;
  v_lead integer;
BEGIN
  UPDATE public.chat_conversations
     SET contact_name = '.'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T01 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = NULL
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T02 falhou: %', v_name;
  END IF;
  UPDATE public.chat_conversations
     SET contact_name = 'Helena'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';

  UPDATE public.chat_conversations
     SET contact_name = ''
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T03 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = '   '
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T04 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = '...'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T05 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = 'Lead WhatsApp'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T06 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = 'Contato 123'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T07 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = '11900001001'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T08 falhou: %', v_name;
  END IF;

  UPDATE public.leads
     SET name = '.'
   WHERE id = 9101;
  UPDATE public.chat_conversations
     SET contact_name = 'Helena'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T09 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = 'Helena'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000002';
  SELECT name INTO v_name FROM public.leads WHERE id = 9102;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T10 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = 'Helena Costa'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Helena Costa' THEN
    RAISE EXCEPTION 'T11 falhou: %', v_name;
  END IF;

  INSERT INTO public.leads (company_id, name, phone)
  VALUES ('11111111-1111-4111-8111-111111111111', 'Maria', '5511900001012')
  RETURNING id INTO v_lead;
  INSERT INTO public.chat_conversations (company_id, contact_phone, contact_name, lead_id)
  VALUES ('11111111-1111-4111-8111-111111111111', '5511900001012', 'Helena', v_lead);
  UPDATE public.chat_conversations
     SET contact_name = 'Ana'
   WHERE lead_id = v_lead;
  SELECT name INTO v_name FROM public.leads WHERE id = v_lead;
  IF v_name IS DISTINCT FROM 'Maria' THEN
    RAISE EXCEPTION 'T12 falhou: %', v_name;
  END IF;

  IF NOT public.lead_name_is_real('José')
     OR NOT public.lead_name_is_real('D''Ávila')
     OR NOT public.lead_name_is_real('Anne-Marie')
     OR NOT public.lead_name_is_real('Li')
     OR NOT public.lead_name_is_real('Жанна')
     OR NOT public.lead_name_is_real('李明')
     OR NOT public.lead_name_is_real('محمد')
  THEN
    RAISE EXCEPTION 'T13/T14 falhou na classificacao';
  END IF;

  UPDATE public.leads SET name = 'Maria' WHERE id = 9101;
  UPDATE public.chat_conversations
     SET contact_name = 'José D''Ávila'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'José D''Ávila' THEN
    RAISE EXCEPTION 'T13 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = '李明'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM '李明' THEN
    RAISE EXCEPTION 'T14 falhou: %', v_name;
  END IF;

  SET LOCAL statement_timeout = '3s';
  UPDATE public.leads
     SET name = 'Ana Clara'
   WHERE id = 9101;
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Ana Clara' THEN
    RAISE EXCEPTION 'T15 falhou no lead: %', v_name;
  END IF;
  SELECT contact_name INTO v_name
  FROM public.chat_conversations
  WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  IF v_name IS DISTINCT FROM 'Ana Clara' THEN
    RAISE EXCEPTION 'T15 falhou na conversa: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = '.'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000003';
  SELECT name INTO v_name FROM public.leads WHERE id = 9103;
  IF v_name IS DISTINCT FROM 'Helena' THEN
    RAISE EXCEPTION 'T16 falhou: %', v_name;
  END IF;
  UPDATE public.chat_conversations
     SET lead_id = 9101,
         contact_name = 'Pessoa Cruzada'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000003';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Ana Clara' THEN
    RAISE EXCEPTION 'T16 falhou ao cruzar empresa: %', v_name;
  END IF;

  INSERT INTO public.chat_conversations (company_id, contact_phone, contact_name, lead_id)
  VALUES (
    '11111111-1111-4111-8111-111111111111',
    '5511900001999',
    '.',
    9101
  );
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Ana Clara' THEN
    RAISE EXCEPTION 'T19 falhou: %', v_name;
  END IF;

  UPDATE public.chat_conversations
     SET updated_at = clock_timestamp()
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001'
     AND contact_name = 'Ana Clara';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Ana Clara' THEN
    RAISE EXCEPTION 'T20 falhou: %', v_name;
  END IF;

  UPDATE public.leads
     SET phone = '5511900001888',
         email = 'outro@example.test'
   WHERE id = 9101;
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Ana Clara' THEN
    RAISE EXCEPTION 'T23 falhou: %', v_name;
  END IF;

  IF public.lead_name_is_real('Lead sem nome') IS NOT TRUE THEN
    RAISE EXCEPTION 'T27 falhou: a classificacao vigente mudou';
  END IF;
  SELECT name INTO v_name FROM public.leads WHERE id = 9105;
  IF v_name IS DISTINCT FROM 'Lead sem nome' THEN
    RAISE EXCEPTION 'T27 falhou: o registro foi alterado: %', v_name;
  END IF;
END;
$behavior$;
