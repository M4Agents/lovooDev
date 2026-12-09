-- SEC-01C postcheck. Somente leitura.
-- Executar depois da aplicação. Não chama a RPC.
-- O registro é conferido pelo nome, não pelo timestamp provisório do arquivo.
-- A coluna ok deve ser verdadeira em todas as linhas.

WITH fn AS (
  SELECT p.oid, p.prosrc, p.proconfig, p.prosecdef, p.prokind, p.provolatile
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE p.oid = 376967 AND r.rolname = 'postgres' AND l.lanname = 'plpgsql'
),
acl AS (
  SELECT a.privilege_type, a.is_grantable, gr.rolname AS grantee_name, gtor.rolname AS grantor_name
  FROM fn
  CROSS JOIN LATERAL aclexplode((SELECT proacl FROM pg_proc WHERE oid = 376967)) AS a
  JOIN pg_roles AS gr ON gr.oid = a.grantee
  JOIN pg_roles AS gtor ON gtor.oid = a.grantor
)
SELECT check_name, COALESCE(ok, false) AS ok
FROM (
  SELECT 'oid preservado' AS check_name, (SELECT oid = 376967 FROM fn) AS ok
  UNION ALL SELECT 'md5 novo', (SELECT md5(prosrc) = '2df86e527eb36e0cdfc7b923d4fb5511' FROM fn)
  UNION ALL SELECT 'validacao antes da deduplicacao', (
    SELECT strpos(prosrc, 'invalid_request') > 0
      AND strpos(prosrc, 'whatsapp_life_instances') < strpos(prosrc, 'p_uazapi_message_id IS NOT NULL')
      AND strpos(prosrc, 'invalid_request') < strpos(prosrc, 'UPDATE chat_conversations')
    FROM fn
  )
  UNION ALL SELECT 'propriedades preservadas', (
    SELECT prosecdef AND prokind = 'f' AND provolatile = 'v' AND proconfig = ARRAY['search_path=public']
      AND pg_get_function_result(oid) = 'jsonb'
    FROM fn
  )
  UNION ALL SELECT 'acl da SEC-01B preservada', (
    SELECT count(*) = 2
      AND count(*) FILTER (WHERE privilege_type = 'EXECUTE' AND is_grantable IS FALSE AND grantor_name = 'postgres' AND grantee_name IN ('postgres', 'service_role')) = 2
    FROM acl
  )
  UNION ALL SELECT 'execute efetivo restrito', (
    SELECT NOT has_function_privilege('anon', oid, 'execute')
      AND NOT has_function_privilege('authenticated', oid, 'execute')
      AND NOT has_function_privilege('authenticator', oid, 'execute')
      AND has_function_privilege('service_role', oid, 'execute')
      AND has_function_privilege('postgres', oid, 'execute')
    FROM fn
  )
  UNION ALL SELECT 'fase 1 intacta', (
    SELECT md5(sp.prosrc) = '92bc81821cb1b467c20ff3c91240fe50' AND NOT sp.prosecdef AND t.tgenabled = 'O'
    FROM pg_trigger AS t JOIN pg_proc AS sp ON sp.oid = t.tgfoid
    WHERE t.tgname = 'trg_sync_lead_name_from_conversation' AND NOT t.tgisinternal
  )
  UNION ALL SELECT 'registro unico pelo nome', (
    SELECT count(*) = 1 FROM supabase_migrations.schema_migrations
    WHERE name = 'validate_whatsapp_message_tenant'
  )
) AS checks
ORDER BY ok, check_name;
