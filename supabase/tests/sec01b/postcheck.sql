-- SEC-01B postcheck. Somente leitura.
-- Executar no projeto etzdsywunlpbgxkphuil depois da migration.
-- Não chama a RPC. Não altera privilégios.
-- PUBLIC é grantee 0. has_function_privilege não recebe PUBLIC.
-- A coluna ok deve ser verdadeira em todas as linhas.

WITH fn AS (
  SELECT
    p.oid,
    p.prosrc,
    p.proconfig,
    p.prosecdef,
    p.prokind,
    p.provolatile,
    p.proisstrict,
    p.proretset,
    p.proleakproof,
    p.proacl
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE n.nspname = 'public'
    AND p.proname = 'process_webhook_message_safe'
    AND r.rolname = 'postgres'
    AND l.lanname = 'plpgsql'
),
acl AS (
  SELECT
    a.grantee,
    a.privilege_type,
    a.is_grantable,
    gr.rolname AS grantee_name,
    gtor.rolname AS grantor_name
  FROM fn
  CROSS JOIN LATERAL aclexplode(fn.proacl) AS a
  LEFT JOIN pg_roles AS gr ON gr.oid = a.grantee
  LEFT JOIN pg_roles AS gtor ON gtor.oid = a.grantor
)
SELECT check_name, COALESCE(ok, false) AS ok
FROM (
  SELECT 'oid preservado' AS check_name, (SELECT oid = 376967 FROM fn) AS ok
  UNION ALL
  SELECT 'assinatura preservada', (
    SELECT oid = 'public.process_webhook_message_safe(uuid,uuid,text,text,text,text,text,text,text,text,text)'::regprocedure
    FROM fn
  )
  UNION ALL
  SELECT 'corpo e propriedades preservados', (
    SELECT prosecdef
      AND prokind = 'f'
      AND provolatile = 'v'
      AND NOT proisstrict
      AND NOT proretset
      AND NOT proleakproof
      AND proconfig = ARRAY['search_path=public']
      AND md5(prosrc) = 'f5536539a956911ccf9dcb284a55a54f'
      AND pg_get_function_result(oid) = 'jsonb'
      AND pg_get_function_arguments(oid) =
        'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_media_url text DEFAULT NULL::text, p_reply_to_uazapi_message_id text DEFAULT NULL::text'
    FROM fn
  )
  UNION ALL
  SELECT 'public sem execute', (
    SELECT count(*) = 0
    FROM acl
    WHERE grantee = 0
      AND privilege_type = 'EXECUTE'
  )
  UNION ALL
  SELECT 'anon authenticated authenticator sem execute efetivo', (
    SELECT NOT has_function_privilege('anon', oid, 'execute')
      AND NOT has_function_privilege('authenticated', oid, 'execute')
      AND NOT has_function_privilege('authenticator', oid, 'execute')
    FROM fn
  )
  UNION ALL
  SELECT 'service_role e postgres com execute', (
    SELECT has_function_privilege('service_role', oid, 'execute')
      AND has_function_privilege('postgres', oid, 'execute')
    FROM fn
  )
  UNION ALL
  SELECT 'acl residual exata', (
    SELECT count(*) = 2
      AND count(*) FILTER (
        WHERE privilege_type = 'EXECUTE'
          AND is_grantable IS FALSE
          AND grantor_name = 'postgres'
          AND grantee_name IN ('postgres', 'service_role')
      ) = 2
    FROM acl
  )
  UNION ALL
  SELECT 'authenticator ainda pode assumir service_role', (
    SELECT auth.rolinherit IS FALSE
    FROM pg_roles AS auth
    JOIN pg_auth_members AS am ON am.member = auth.oid
    JOIN pg_roles AS svc ON svc.oid = am.roleid
    WHERE auth.rolname = 'authenticator'
      AND svc.rolname = 'service_role'
  )
  UNION ALL
  SELECT 'migration registrada', (
    SELECT EXISTS (
      SELECT 1
      FROM supabase_migrations.schema_migrations
      WHERE version = '20261209125500'
    )
  )
) AS checks
ORDER BY ok, check_name;
