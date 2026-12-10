-- SEC-02.6 — fecha o EXECUTE anônimo das RPCs de instância usadas pelo navegador.
-- Não usar db push. Não revoga authenticated: o CRM autenticado continua chamando
-- estas funções. Não altera corpo, owner nem search_path.
-- A validação interna de membership ainda falta em parte delas e fica fora desta migration.
-- Não inclui webhooks, gatilhos nem update_whatsapp_life_instance_status.

DO $sec026_browser$
DECLARE
  r record;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  FOR r IN
    SELECT *
    FROM (VALUES
      (194811::oid, 'public.check_whatsapp_life_plan_limit(uuid)', 'c3e62e748c39bf75ea5581b356e8f128'),
      (194871::oid, 'public.confirm_whatsapp_connection(text, uuid, text, text, text)', '5e7dfe89938f9b84331130992d977cf8'),
      (194872::oid, 'public.check_whatsapp_connection_status(text)', '536c5147d83ba72ddff248713f2e9b29'),
      (195010::oid, 'public.sync_instances_with_uazapi(uuid)', '6c628178823b853562d0d2ae89c03969'),
      (195011::oid, 'public.delete_whatsapp_instance(uuid, uuid)', '418c2881dd7c5960d0b7b7f20c5d9913'),
      (195012::oid, 'public.update_instance_name(uuid, uuid, text)', '6005d6560b357a05a2a5ff9dc09b82d7'),
      (195043::oid, 'public.sync_instance_profile_data(uuid, uuid)', 'c4bda7fa99e9a5ebf2ebccc67417209c'),
      (347451::oid, 'public.sync_all_instances_status(uuid)', '480e96682337db10461f87f868f68718'),
      (350757::oid, 'public.restore_whatsapp_instance(uuid, uuid)', '713b05297ba236dfcb6bf8e236c90a25'),
      (350758::oid, 'public.migrate_conversation_to_instance(uuid, uuid, uuid, uuid, text)', '878029e12ed41ded86f442c8c8321d74'),
      (350759::oid, 'public.get_deleted_instances(uuid)', '78bbb217f6fc61e45d4e9abc4fdb6692'),
      (389640::oid, 'public.change_conversation_instance(uuid, uuid, uuid, boolean)', 'ac6508c7d6a6cc7de71308aeffb3d04f'),
      (395376::oid, 'public.update_instance_assigned_user(uuid, uuid, uuid)', '228d0bebde66d430cf864258cdc85ef4')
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

    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.signature);

    IF has_function_privilege('anon', r.oid, 'execute')
       OR NOT has_function_privilege('authenticated', r.oid, 'execute')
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
$sec026_browser$;
