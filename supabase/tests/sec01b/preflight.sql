-- SEC-01B preflight. Somente leitura.
-- Executar no projeto etzdsywunlpbgxkphuil antes da migration.
-- Não chama a RPC. Não altera privilégios.
-- A coluna ok deve ser verdadeira em todas as linhas.
-- O OID 376967 é a referência deste banco compartilhado.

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
    p.proacl,
    r.rolname AS owner,
    l.lanname AS language
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE n.nspname = 'public'
    AND p.proname = 'process_webhook_message_safe'
),
resolved AS (
  SELECT 'public.process_webhook_message_safe(uuid,uuid,text,text,text,text,text,text,text,text,text)'::regprocedure AS oid
),
acl AS (
  SELECT
    a.grantee,
    a.privilege_type,
    a.is_grantable,
    coalesce(gr.rolname, 'PUBLIC') AS grantee_name,
    gtor.rolname AS grantor_name
  FROM fn
  CROSS JOIN LATERAL aclexplode(fn.proacl) AS a
  LEFT JOIN pg_roles AS gr ON gr.oid = a.grantee
  LEFT JOIN pg_roles AS gtor ON gtor.oid = a.grantor
)
SELECT check_name, COALESCE(ok, false) AS ok
FROM (
  SELECT 'um overload' AS check_name, (SELECT count(*) = 1 FROM fn) AS ok
  UNION ALL
  SELECT 'oid do banco alvo', (SELECT oid = 376967 FROM resolved)
  UNION ALL
  SELECT 'assinatura resolve o mesmo oid', (
    SELECT (SELECT oid FROM fn) = (SELECT oid FROM resolved)
  )
  UNION ALL
  SELECT 'owner postgres', (SELECT owner = 'postgres' FROM fn)
  UNION ALL
  SELECT 'security definer', (SELECT prosecdef FROM fn)
  UNION ALL
  SELECT 'plpgsql volatil', (
    SELECT language = 'plpgsql' AND prokind = 'f' AND provolatile = 'v' FROM fn
  )
  UNION ALL
  SELECT 'retorno jsonb', (
    SELECT pg_get_function_result(oid) = 'jsonb' FROM fn
  )
  UNION ALL
  SELECT 'search_path public', (
    SELECT proconfig = ARRAY['search_path=public'] FROM fn
  )
  UNION ALL
  SELECT 'md5 do corpo', (
    SELECT md5(prosrc) = 'f5536539a956911ccf9dcb284a55a54f' FROM fn
  )
  UNION ALL
  SELECT 'defaults preservados', (
    SELECT pg_get_function_arguments(oid) =
      'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_media_url text DEFAULT NULL::text, p_reply_to_uazapi_message_id text DEFAULT NULL::text'
    FROM fn
  )
  UNION ALL
  SELECT 'acl com cinco EXECUTE', (
    SELECT count(*) = 5
      AND count(*) FILTER (
        WHERE privilege_type = 'EXECUTE'
          AND is_grantable IS FALSE
          AND grantor_name = 'postgres'
      ) = 5
      AND count(DISTINCT grantee_name) = 5
    FROM acl
  )
  UNION ALL
  SELECT 'public anon authenticated presentes', (
    SELECT count(*) FILTER (WHERE grantee = 0) = 1
      AND count(*) FILTER (WHERE grantee_name = 'anon') = 1
      AND count(*) FILTER (WHERE grantee_name = 'authenticated') = 1
    FROM acl
  )
  UNION ALL
  SELECT 'execute efetivo atual', (
    SELECT has_function_privilege('anon', oid, 'execute')
      AND has_function_privilege('authenticated', oid, 'execute')
      AND has_function_privilege('authenticator', oid, 'execute')
      AND has_function_privilege('service_role', oid, 'execute')
      AND has_function_privilege('postgres', oid, 'execute')
    FROM fn
  )
  UNION ALL
  SELECT 'authenticator membro sem heranca', (
    SELECT auth.rolinherit IS FALSE
    FROM pg_roles AS auth
    JOIN pg_auth_members AS am ON am.member = auth.oid
    JOIN pg_roles AS svc ON svc.oid = am.roleid
    WHERE auth.rolname = 'authenticator'
      AND svc.rolname = 'service_role'
  )
  UNION ALL
  SELECT 'migration ainda ausente', (
    SELECT NOT EXISTS (
      SELECT 1
      FROM supabase_migrations.schema_migrations
      WHERE version = '20261209125500'
    )
  )
) AS checks
ORDER BY ok, check_name;
