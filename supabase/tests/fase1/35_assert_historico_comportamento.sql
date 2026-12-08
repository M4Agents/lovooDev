-- T25, comportamento historico: "." volta a ser copiado quando a condicao antiga permite.
-- Roda somente depois do arquivo real de rollback, no banco descartavel.

\ir 00_guard.sql

DO $hist$
DECLARE
  v_lead integer;
  v_name text;
BEGIN
  INSERT INTO public.leads (company_id, name, phone)
  VALUES ('11111111-1111-4111-8111-111111111111', 'Helena Hist', '5511900001035')
  RETURNING id INTO v_lead;

  INSERT INTO public.chat_conversations (company_id, contact_phone, contact_name, lead_id)
  VALUES (
    '11111111-1111-4111-8111-111111111111',
    '5511900001035',
    'Helena Hist',
    v_lead
  );

  UPDATE public.chat_conversations
     SET contact_name = '.'
   WHERE lead_id = v_lead;

  SELECT name INTO v_name FROM public.leads WHERE id = v_lead;
  IF v_name IS DISTINCT FROM '.' THEN
    RAISE EXCEPTION 'T25 falhou: o comportamento historico nao copiou o placeholder: %', v_name;
  END IF;
END;
$hist$;
