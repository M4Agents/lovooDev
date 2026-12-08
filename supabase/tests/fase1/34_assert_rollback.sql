-- T25, parte de definicao. O arquivo real de rollback ja foi executado.

\ir 00_guard.sql

DO $rb$
DECLARE
  v_base fase1_baseline%ROWTYPE;
  v_src text;
  v_oid text;
  v_owner text;
  v_sec boolean;
  v_vol "char";
  v_cfg text;
  v_acl text;
  v_args text;
  v_count integer;
  v_def text;
BEGIN
  SELECT * INTO v_base FROM fase1_baseline;
  SELECT p.prosrc,
         p.oid::text,
         pg_get_userbyid(p.proowner),
         p.prosecdef,
         p.provolatile,
         p.proconfig::text,
         p.proacl::text,
         pg_get_function_identity_arguments(p.oid)
    INTO v_src, v_oid, v_owner, v_sec, v_vol, v_cfg, v_acl, v_args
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

  IF v_src IS DISTINCT FROM v_base.prosrc THEN
    RAISE EXCEPTION 'T25 falhou: prosrc restaurado difere do historico';
  END IF;
  IF v_src LIKE '%lead_name_is_real%' THEN
    RAISE EXCEPTION 'T25 falhou: a guarda permaneceu';
  END IF;
  IF v_oid IS DISTINCT FROM v_base.oid
     OR v_owner IS DISTINCT FROM v_base.owner
     OR v_sec IS DISTINCT FROM v_base.prosecdef
     OR v_vol IS DISTINCT FROM v_base.provolatile
     OR v_cfg IS DISTINCT FROM v_base.proconfig
     OR v_acl IS DISTINCT FROM v_base.acl
     OR v_args IS DISTINCT FROM v_base.args
     OR v_count IS DISTINCT FROM 1
     OR v_def IS DISTINCT FROM v_base.trigger_def
  THEN
    RAISE EXCEPTION 'T25 falhou: owner, ACL, atributos ou trigger divergiram';
  END IF;
END;
$rb$;
