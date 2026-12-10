-- SEC-02.5 — leitores INVOKER da credencial.
-- Não usar db push. Não há chamador no frontend nem trigger.
-- Não converte INVOKER em DEFINER e não cria proxy.
-- Preserva postgres e service_role. PUBLIC é verificado por aclexplode (grantee = 0).

DO $sec025_invoker$
DECLARE
  r record;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  FOR r IN
    SELECT *
    FROM (VALUES
      (196831::oid, 'public.auto_configure_instance_webhook(uuid)', '367b93cd3e9126c582609e94123a7685'),
      (196841::oid, 'public.configure_webhook_automatically(uuid)', '65dceede4ff4e9b1638b286666a95057'),
      (323925::oid, 'public.configure_webhook_automatically_backup_20260303()', '39b1f5f03e9c633857cea05472471a6f'),
      (198286::oid, 'public.test_uazapi_endpoints(uuid, uuid)', '86ed7ead232619f76ea7d37d119a60ae')
    ) AS expected(oid, signature, body_md5)
  LOOP
    IF r.signature::regprocedure IS DISTINCT FROM r.oid THEN
      RAISE EXCEPTION 'SEC-02.5 precheck: oid divergente em %', r.signature;
    END IF;
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM r.body_md5
       OR (SELECT prosecdef FROM pg_proc WHERE oid = r.oid)
       OR (SELECT proowner::regrole::text FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'postgres'
    THEN
      RAISE EXCEPTION 'SEC-02.5 precheck: corpo ou atributo divergente em %', r.signature;
    END IF;
    IF NOT has_function_privilege('anon', r.oid, 'execute')
       OR NOT has_function_privilege('authenticated', r.oid, 'execute')
       OR NOT has_function_privilege('service_role', r.oid, 'execute')
       OR NOT has_function_privilege('postgres', r.oid, 'execute')
    THEN
      RAISE EXCEPTION 'SEC-02.5 precheck: ACL inicial divergente em %', r.signature;
    END IF;

    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.signature);

    IF has_function_privilege('anon', r.oid, 'execute')
       OR has_function_privilege('authenticated', r.oid, 'execute')
       OR EXISTS (
         SELECT 1
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = r.oid)) AS a
         WHERE a.grantee = 0
           AND a.privilege_type = 'EXECUTE'
       )
       OR NOT has_function_privilege('service_role', r.oid, 'execute')
       OR NOT has_function_privilege('postgres', r.oid, 'execute')
    THEN
      RAISE EXCEPTION 'SEC-02.5 postcheck: ACL resultante divergente em %', r.signature;
    END IF;
  END LOOP;
END
$sec025_invoker$;
