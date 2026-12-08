-- A transacao da migration incompativel foi desfeita.

\ir 00_guard.sql

DO $atomic$
DECLARE
  v_src text;
  v_chat integer;
  v_probe integer;
BEGIN
  SELECT p.prosrc INTO v_src
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sync_lead_name_from_conversation';

  IF v_src LIKE '%lead_name_is_real%' THEN
    RAISE EXCEPTION 'atomicidade falhou: a funcao protegida permaneceu apos o erro';
  END IF;
  IF has_function_privilege(
       'public',
       'public.sync_lead_name_from_conversation()'::regprocedure,
       'EXECUTE'
     ) IS NOT TRUE
  THEN
    RAISE EXCEPTION 'atomicidade falhou: EXECUTE efetivo de PUBLIC nao permaneceu';
  END IF;

  SELECT count(*) INTO v_chat
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
    AND NOT t.tgisinternal
    AND n.nspname = 'public'
    AND c.relname = 'chat_conversations';

  SELECT count(*) INTO v_probe
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
    AND NOT t.tgisinternal
    AND n.nspname = 'public'
    AND c.relname = 'fase1_trigger_probe';

  IF v_chat IS DISTINCT FROM 1 OR v_probe IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'atomicidade falhou: triggers chat=% probe=%', v_chat, v_probe;
  END IF;
END;
$atomic$;
