-- T28. A migration nao reescreve registros que ja existiam.

\ir 00_guard.sql

DO $t28$
DECLARE
  v_lead_diff integer;
  v_contact_diff integer;
  v_conversation_diff integer;
BEGIN
  SELECT count(*) INTO v_lead_diff
  FROM (
    SELECT id, company_id, name, phone, email, updated_at FROM public.leads
    EXCEPT
    SELECT id, company_id, name, phone, email, updated_at FROM fase1_snapshot_leads
    UNION ALL
    SELECT id, company_id, name, phone, email, updated_at FROM fase1_snapshot_leads
    EXCEPT
    SELECT id, company_id, name, phone, email, updated_at FROM public.leads
  ) d;

  SELECT count(*) INTO v_contact_diff
  FROM (
    SELECT id, company_id, phone_number, name, updated_at FROM public.chat_contacts
    EXCEPT
    SELECT id, company_id, phone_number, name, updated_at FROM fase1_snapshot_contacts
    UNION ALL
    SELECT id, company_id, phone_number, name, updated_at FROM fase1_snapshot_contacts
    EXCEPT
    SELECT id, company_id, phone_number, name, updated_at FROM public.chat_contacts
  ) d;

  SELECT count(*) INTO v_conversation_diff
  FROM (
    SELECT id, company_id, contact_phone, contact_name, lead_id, updated_at
    FROM public.chat_conversations
    EXCEPT
    SELECT id, company_id, contact_phone, contact_name, lead_id, updated_at
    FROM fase1_snapshot_conversations
    UNION ALL
    SELECT id, company_id, contact_phone, contact_name, lead_id, updated_at
    FROM fase1_snapshot_conversations
    EXCEPT
    SELECT id, company_id, contact_phone, contact_name, lead_id, updated_at
    FROM public.chat_conversations
  ) d;

  IF v_lead_diff <> 0 OR v_contact_diff <> 0 OR v_conversation_diff <> 0 THEN
    RAISE EXCEPTION
      'T28 falhou: leads=% contatos=% conversas=%',
      v_lead_diff, v_contact_diff, v_conversation_diff;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.leads WHERE id = 9101 AND name = 'Helena' AND updated_at = '2026-01-15 12:00:00+00'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.leads WHERE id = 9104 AND name = '.' AND updated_at = '2026-01-15 12:00:00+00'
  ) THEN
    RAISE EXCEPTION 'T28 falhou: nome valido ou placeholder preexistente foi alterado';
  END IF;
END;
$t28$;
