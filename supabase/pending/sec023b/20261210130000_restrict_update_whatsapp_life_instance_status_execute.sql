-- SEC-02.3B
-- Restringe EXECUTE de public.update_whatsapp_life_instance_status(uuid, text, text, text, text, text, text, text).
-- Bloqueada para aplicação. Não usar db push.
-- A Edge Function publicada respondeu 401 sem credencial e o único chamador
-- no código usa service_role. Isso não é homologação autenticada.
-- Não há projeto isolado nem usuário de teste autorizado sem credencial de produção.
-- O precheck ao vivo coincidiu com OID 194815 e MD5 1dfeb07bd0720b4b2d4b11e4705f6b42.
-- Aplicar somente depois de uma sessão autenticada real no fluxo de QR.
--
-- Sem BEGIN/COMMIT. apply_migration já abre a transação. Um DO é atômico:
-- qualquer RAISE desfaz o REVOKE.
--
-- A função é resolvida pela assinatura. O OID 194815 confere este banco.
-- Se o OID divergir, a migration aborta e não revoga outro objeto.
--
-- Não altera corpo, assinatura, defaults, owner, search_path, RLS,
-- memberships, default privileges nem outras funções.
-- service_role e postgres já possuem EXECUTE. O GRANT não é repetido.

DO $sec02b$
DECLARE
  c_signature constant text := 'public.update_whatsapp_life_instance_status(uuid,text,text,text,text,text,text,text)';
  c_identity constant text := 'p_instance_id uuid, p_status text, p_provider_instance_id text, p_provider_token text, p_phone_number text, p_profile_name text, p_profile_picture_url text, p_qr_code text';
  c_arguments constant text := 'p_instance_id uuid, p_status text DEFAULT NULL::text, p_provider_instance_id text DEFAULT NULL::text, p_provider_token text DEFAULT NULL::text, p_phone_number text DEFAULT NULL::text, p_profile_name text DEFAULT NULL::text, p_profile_picture_url text DEFAULT NULL::text, p_qr_code text DEFAULT NULL::text';
  c_md5 constant text := '1dfeb07bd0720b4b2d4b11e4705f6b42';
  c_expected_oid constant oid := 194815;
  v_oid oid;
  v_count integer;
  v_ok boolean;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  SELECT count(*)
    INTO v_count
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'update_whatsapp_life_instance_status';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-02.3B precheck: overloads=%', v_count;
  END IF;

  v_oid := c_signature::regprocedure;

  IF v_oid IS DISTINCT FROM c_expected_oid THEN
    RAISE EXCEPTION 'SEC-02.3B precheck: oid resolvido % diferente do banco alvo %', v_oid, c_expected_oid;
  END IF;

  SELECT
        p.prosecdef
    AND r.rolname = 'postgres'
    AND l.lanname = 'plpgsql'
    AND p.prokind = 'f'
    AND p.provolatile = 'v'
    AND NOT p.proisstrict
    AND NOT p.proretset
    AND NOT p.proleakproof
    AND pg_get_function_result(p.oid) = 'jsonb'
    AND p.proconfig IS NULL
    AND md5(p.prosrc) = c_md5
    AND pg_get_function_identity_arguments(p.oid) = c_identity
    AND pg_get_function_arguments(p.oid) = c_arguments
    INTO v_ok
  FROM pg_proc AS p
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE p.oid = v_oid;

  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'SEC-02.3B precheck: propriedades divergentes';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles AS auth
    JOIN pg_auth_members AS am ON am.member = auth.oid
    JOIN pg_roles AS svc ON svc.oid = am.roleid
    WHERE auth.rolname = 'authenticator'
      AND svc.rolname = 'service_role'
      AND auth.rolinherit IS FALSE
      AND am.admin_option IS FALSE
  ) THEN
    RAISE EXCEPTION 'SEC-02.3B precheck: membership de authenticator divergente';
  END IF;

  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 5
  OR (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
    LEFT JOIN pg_roles AS gr ON gr.oid = a.grantee
    LEFT JOIN pg_roles AS gtor ON gtor.oid = a.grantor
    WHERE a.privilege_type = 'EXECUTE'
      AND a.is_grantable IS FALSE
      AND gtor.rolname = 'postgres'
      AND (
        a.grantee = 0
        OR gr.rolname IN ('anon', 'authenticated', 'postgres', 'service_role')
      )
  ) <> 5
  THEN
    RAISE EXCEPTION 'SEC-02.3B precheck: ACL integral divergente';
  END IF;

  EXECUTE format(
    'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
    c_signature
  );

  IF has_function_privilege('anon', v_oid, 'execute')
     OR has_function_privilege('authenticated', v_oid, 'execute')
     OR has_function_privilege('authenticator', v_oid, 'execute')
     OR EXISTS (
       SELECT 1
       FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
       WHERE a.grantee = 0
         AND a.privilege_type = 'EXECUTE'
     )
     OR EXISTS (
       SELECT 1
       FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
       JOIN pg_roles AS gr ON gr.oid = a.grantee
       WHERE gr.rolname IN ('anon', 'authenticated', 'authenticator')
         AND a.privilege_type = 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'SEC-02.3B postcheck: EXECUTE indevido permanece';
  END IF;

  IF NOT has_function_privilege('service_role', v_oid, 'execute')
     OR NOT has_function_privilege('postgres', v_oid, 'execute')
  THEN
    RAISE EXCEPTION 'SEC-02.3B postcheck: service_role ou postgres sem EXECUTE';
  END IF;

  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 2
  OR (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
    JOIN pg_roles AS gr ON gr.oid = a.grantee
    JOIN pg_roles AS gtor ON gtor.oid = a.grantor
    WHERE a.privilege_type = 'EXECUTE'
      AND a.is_grantable IS FALSE
      AND gtor.rolname = 'postgres'
      AND gr.rolname IN ('postgres', 'service_role')
  ) <> 2
  THEN
    RAISE EXCEPTION 'SEC-02.3B postcheck: ACL residual divergente';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_roles AS r ON r.oid = p.proowner
    JOIN pg_language AS l ON l.oid = p.prolang
    WHERE p.oid = v_oid
      AND p.oid = c_expected_oid
      AND r.rolname = 'postgres'
      AND l.lanname = 'plpgsql'
      AND p.prosecdef
      AND p.prokind = 'f'
      AND p.provolatile = 'v'
      AND NOT p.proisstrict
      AND NOT p.proretset
      AND NOT p.proleakproof
      AND pg_get_function_result(p.oid) = 'jsonb'
      AND p.proconfig IS NULL
      AND md5(p.prosrc) = c_md5
      AND pg_get_function_identity_arguments(p.oid) = c_identity
      AND pg_get_function_arguments(p.oid) = c_arguments
  ) THEN
    RAISE EXCEPTION 'SEC-02.3B postcheck: propriedade da funcao alterada';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_roles AS auth
    JOIN pg_auth_members AS am ON am.member = auth.oid
    JOIN pg_roles AS svc ON svc.oid = am.roleid
    WHERE auth.rolname = 'authenticator'
      AND svc.rolname = 'service_role'
      AND auth.rolinherit IS FALSE
      AND am.admin_option IS FALSE
  ) THEN
    RAISE EXCEPTION 'SEC-02.3B postcheck: membership de authenticator alterada';
  END IF;
END
$sec02b$;
