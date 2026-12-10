-- SEC-02.6 — funções de instância sem consumidor no frontend, na API ou na Edge.
-- Não usar db push. Restringe ao postgres e ao service_role.
-- Não altera corpos. Não inclui webhooks nem gatilhos.

DO $sec026_unused$
DECLARE
  r record;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  FOR r IN
    SELECT *
    FROM (VALUES
      (194887::oid, 'public.test_uazapi_instance_connect(text, integer)', '9c3b665c2043264090e72a5275c77f22'),
      (323888::oid, 'public.sync_instance_profile_data_backup_20260303(uuid, uuid)', 'e17e44621e64de920d9bda43dfb4f8c3'),
      (323929::oid, 'public.delete_whatsapp_instance_backup_20260303(uuid, uuid)', 'c69bb6e87038ae2d84940edf04cc4561')
    ) AS expected(oid, signature, body_md5)
  LOOP
    IF r.signature::regprocedure IS DISTINCT FROM r.oid THEN
      RAISE EXCEPTION 'SEC-02.6 precheck: oid divergente em %', r.signature;
    END IF;
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM r.body_md5
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = r.oid)
       OR (SELECT proowner::regrole::text FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'postgres'
    THEN
      RAISE EXCEPTION 'SEC-02.6 precheck: corpo ou atributo divergente em %', r.signature;
    END IF;
    IF NOT has_function_privilege('anon', r.oid, 'execute')
       OR NOT has_function_privilege('authenticated', r.oid, 'execute')
       OR NOT has_function_privilege('service_role', r.oid, 'execute')
       OR NOT has_function_privilege('postgres', r.oid, 'execute')
       OR NOT EXISTS (
         SELECT 1
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = r.oid)) AS a
         WHERE a.grantee = 0
           AND a.privilege_type = 'EXECUTE'
       )
    THEN
      RAISE EXCEPTION 'SEC-02.6 precheck: ACL inicial divergente em %', r.signature;
    END IF;

    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      r.signature
    );

    IF has_function_privilege('anon', r.oid, 'execute')
       OR has_function_privilege('authenticated', r.oid, 'execute')
       OR NOT has_function_privilege('service_role', r.oid, 'execute')
       OR NOT has_function_privilege('postgres', r.oid, 'execute')
       OR EXISTS (
         SELECT 1
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = r.oid)) AS a
         WHERE a.grantee = 0
           AND a.privilege_type = 'EXECUTE'
       )
    THEN
      RAISE EXCEPTION 'SEC-02.6 postcheck: ACL resultante divergente em %', r.signature;
    END IF;
  END LOOP;
END
$sec026_unused$;
