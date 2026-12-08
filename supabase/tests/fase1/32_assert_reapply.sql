-- T24. Segunda execucao da migration real.

\ir 00_guard.sql

DO $re$
DECLARE
  v_prev fase1_post_migration%ROWTYPE;
  v_oid text;
  v_owner text;
  v_sec boolean;
  v_vol "char";
  v_cfg text;
  v_acl text;
  v_args text;
  v_public boolean;
  v_count integer;
  v_def text;
BEGIN
  SELECT * INTO v_prev FROM fase1_post_migration;

  SELECT p.oid::text,
         pg_get_userbyid(p.proowner),
         p.prosecdef,
         p.provolatile,
         p.proconfig::text,
         p.proacl::text,
         pg_get_function_identity_arguments(p.oid),
         has_function_privilege('public', p.oid, 'EXECUTE')
    INTO v_oid, v_owner, v_sec, v_vol, v_cfg, v_acl, v_args, v_public
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sync_lead_name_from_conversation';

  SELECT count(*), min(pg_get_triggerdef(t.oid, true))
    INTO v_count, v_def
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
    AND NOT t.tgisinternal
    AND n.nspname = 'public'
    AND c.relname = 'chat_conversations';

  IF v_oid IS DISTINCT FROM v_prev.oid
     OR v_owner IS DISTINCT FROM v_prev.owner
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 'v'
     OR v_cfg IS DISTINCT FROM v_prev.proconfig
     OR v_acl IS DISTINCT FROM v_prev.acl
     OR v_args IS DISTINCT FROM v_prev.args
     OR v_public IS NOT TRUE
     OR v_count IS DISTINCT FROM 1
     OR v_def IS DISTINCT FROM v_prev.trigger_def
  THEN
    RAISE EXCEPTION 'T24 falhou na reaplicacao: oid % count % acl %', v_oid, v_count, v_acl;
  END IF;
END;
$re$;
