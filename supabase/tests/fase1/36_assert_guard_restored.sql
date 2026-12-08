-- T25, protecao depois de reaplicar a migration real.

\ir 00_guard.sql

DO $again$
DECLARE
  v_lead integer;
  v_name text;
  v_src text;
BEGIN
  SELECT p.prosrc INTO v_src
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sync_lead_name_from_conversation';
  IF v_src NOT LIKE '%lead_name_is_real%' OR v_src NOT LIKE '%public.leads%' THEN
    RAISE EXCEPTION 'T25 falhou: a reaplicacao nao restaurou a guarda';
  END IF;

  INSERT INTO public.leads (company_id, name, phone)
  VALUES ('11111111-1111-4111-8111-111111111111', 'Helena Nova', '5511900001036')
  RETURNING id INTO v_lead;
  INSERT INTO public.chat_conversations (company_id, contact_phone, contact_name, lead_id)
  VALUES (
    '11111111-1111-4111-8111-111111111111',
    '5511900001036',
    'Helena Nova',
    v_lead
  );
  UPDATE public.chat_conversations
     SET contact_name = '.'
   WHERE lead_id = v_lead;
  SELECT name INTO v_name FROM public.leads WHERE id = v_lead;
  IF v_name IS DISTINCT FROM 'Helena Nova' THEN
    RAISE EXCEPTION 'T25 falhou: a protecao reaplicada nao segurou o nome: %', v_name;
  END IF;
END;
$again$;
