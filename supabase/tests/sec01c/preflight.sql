-- SEC-01C preflight. Somente leitura.
-- Executar no projeto etzdsywunlpbgxkphuil antes da migration.
-- Não chama a RPC. Não altera privilégios.
-- A coluna ok deve ser verdadeira em todas as linhas.

WITH fn AS (
  SELECT p.oid, p.prosrc, p.proacl, p.proconfig, p.prosecdef, p.prokind, p.provolatile,
         p.proisstrict, p.proretset, p.proleakproof, r.rolname AS owner, l.lanname AS language
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE n.nspname = 'public' AND p.proname = 'process_webhook_message_safe'
),
acl AS (
  SELECT a.privilege_type, a.is_grantable, gr.rolname AS grantee_name, gtor.rolname AS grantor_name
  FROM fn
  CROSS JOIN LATERAL aclexplode(fn.proacl) AS a
  JOIN pg_roles AS gr ON gr.oid = a.grantee
  JOIN pg_roles AS gtor ON gtor.oid = a.grantor
)
SELECT check_name, COALESCE(ok, false) AS ok
FROM (
  SELECT 'um overload' AS check_name, (SELECT count(*) = 1 FROM fn) AS ok
  UNION ALL SELECT 'oid do banco alvo', (SELECT oid = 376967 FROM fn)
  UNION ALL SELECT 'owner postgres', (SELECT owner = 'postgres' FROM fn)
  UNION ALL SELECT 'security definer', (SELECT prosecdef FROM fn)
  UNION ALL SELECT 'plpgsql volatil', (SELECT language = 'plpgsql' AND prokind = 'f' AND provolatile = 'v' FROM fn)
  UNION ALL SELECT 'search_path public', (SELECT proconfig = ARRAY['search_path=public'] FROM fn)
  UNION ALL SELECT 'md5 anterior', (SELECT md5(prosrc) = 'f5536539a956911ccf9dcb284a55a54f' FROM fn)
  UNION ALL SELECT 'validacao ainda ausente', (SELECT strpos(prosrc, 'invalid_request') = 0 FROM fn)
  UNION ALL SELECT 'defaults preservados', (
    SELECT pg_get_function_arguments(oid) = 'p_company_id uuid, p_instance_id uuid, p_phone_number text, p_sender_name text, p_content text, p_message_type text, p_direction text, p_uazapi_message_id text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_media_url text DEFAULT NULL::text, p_reply_to_uazapi_message_id text DEFAULT NULL::text' FROM fn
  )
  UNION ALL SELECT 'acl restrita da SEC-01B', (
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
  UNION ALL SELECT 'nome da migration ainda ausente', (
    SELECT NOT EXISTS (
      SELECT 1 FROM supabase_migrations.schema_migrations
      WHERE name = 'validate_whatsapp_message_tenant'
    )
  )
) AS checks
ORDER BY ok, check_name;
