-- Atributos da funcao historica, antes da migration.

\ir 00_guard.sql

DROP TABLE IF EXISTS fase1_baseline;
CREATE TABLE fase1_baseline AS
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
BEGIN
  IF (SELECT public_exec FROM fase1_baseline) IS NOT TRUE THEN
    RAISE EXCEPTION 'baseline: EXECUTE efetivo de PUBLIC ausente';
  END IF;
  IF (SELECT trigger_count FROM fase1_baseline) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'baseline: quantidade de triggers %', (SELECT trigger_count FROM fase1_baseline);
  END IF;
  IF (SELECT prosrc LIKE '%lead_name_is_real%' FROM fase1_baseline) THEN
    RAISE EXCEPTION 'baseline: a funcao historica ja contem a guarda';
  END IF;
END;
$check$;
