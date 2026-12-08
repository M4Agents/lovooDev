-- Estado depois da primeira aplicacao, usado para comparar a reaplicacao.

\ir 00_guard.sql

DROP TABLE IF EXISTS fase1_post_migration;
CREATE TABLE fase1_post_migration AS
SELECT p.oid::text AS oid,
       p.prosrc,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef,
       p.provolatile,
       p.proconfig::text AS proconfig,
       p.proacl::text AS acl,
       pg_get_function_identity_arguments(p.oid) AS args,
       has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
       (
         SELECT count(*)
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
           AND NOT t.tgisinternal
           AND n.nspname = 'public'
           AND c.relname = 'chat_conversations'
       ) AS trigger_count,
       (
         SELECT pg_get_triggerdef(t.oid, true)
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
           AND NOT t.tgisinternal
           AND n.nspname = 'public'
           AND c.relname = 'chat_conversations'
       ) AS trigger_def
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'sync_lead_name_from_conversation';

DO $check$
DECLARE
  v_base fase1_baseline%ROWTYPE;
  v_now fase1_post_migration%ROWTYPE;
BEGIN
  SELECT * INTO v_base FROM fase1_baseline;
  SELECT * INTO v_now FROM fase1_post_migration;

  IF v_now.prosrc NOT LIKE '%lead_name_is_real%'
     OR v_now.prosrc NOT LIKE '%public.leads%' THEN
    RAISE EXCEPTION 'T24 falhou: guarda ou public.leads ausente depois da migration';
  END IF;
  IF v_now.oid IS DISTINCT FROM v_base.oid
     OR v_now.owner IS DISTINCT FROM v_base.owner
     OR v_now.prosecdef IS DISTINCT FROM false
     OR v_now.provolatile IS DISTINCT FROM 'v'
     OR v_now.proconfig IS DISTINCT FROM v_base.proconfig
     OR v_now.args IS DISTINCT FROM v_base.args
     OR v_now.acl IS DISTINCT FROM v_base.acl
     OR v_now.public_exec IS NOT TRUE
     OR v_now.anon_exec IS NOT TRUE
     OR v_now.authenticated_exec IS NOT TRUE
     OR v_now.service_exec IS NOT TRUE
     OR v_now.trigger_count IS DISTINCT FROM 1
     OR v_now.trigger_def IS DISTINCT FROM v_base.trigger_def
  THEN
    RAISE EXCEPTION 'T24 falhou: atributo mudou na primeira aplicacao oid %->% acl %->%',
      v_base.oid, v_now.oid, v_base.acl, v_now.acl;
  END IF;
END;
$check$;
