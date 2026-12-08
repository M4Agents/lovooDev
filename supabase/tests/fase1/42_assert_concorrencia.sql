-- Resultado final do T21. As duas sessoes ja terminaram.

\ir 00_guard.sql

DO $t21$
DECLARE
  v_name text;
  v_contact text;
BEGIN
  SELECT l.name, c.contact_name
    INTO v_name, v_contact
  FROM public.leads l
  JOIN public.chat_conversations c ON c.lead_id = l.id
  WHERE l.id = 9121
    AND c.id = 'aaaaaaaa-0000-4000-8000-000000009121';
  IF v_name IS DISTINCT FROM 'Helena Costa' OR v_contact IS DISTINCT FROM '.' THEN
    RAISE EXCEPTION 'T21A falhou: lead=% conversa=%', v_name, v_contact;
  END IF;

  SELECT l.name, c.contact_name
    INTO v_name, v_contact
  FROM public.leads l
  JOIN public.chat_conversations c ON c.lead_id = l.id
  WHERE l.id = 9122
    AND c.id = 'aaaaaaaa-0000-4000-8000-000000009122';
  IF v_name IS DISTINCT FROM 'Helena B' OR v_contact IS DISTINCT FROM 'Helena B' THEN
    RAISE EXCEPTION 'T21B falhou: lead=% conversa=%', v_name, v_contact;
  END IF;
  IF v_name = '.' THEN
    RAISE EXCEPTION 'T21B falhou: placeholder substituiu o resultado final';
  END IF;
END;
$t21$;
