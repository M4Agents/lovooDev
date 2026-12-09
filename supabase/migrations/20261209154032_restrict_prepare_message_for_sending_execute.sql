-- SEC-02.3A
-- Restringe EXECUTE de public.prepare_message_for_sending(uuid, uuid).
-- Não aplicar junto com o código do envio. Não usar db push.
-- Aplicar só depois que o endpoint autenticado estiver publicado e nenhum
-- consumidor anon/authenticated permanecer. Autorização específica obrigatória.
--
-- Sem BEGIN/COMMIT. apply_migration já abre a transação. Um DO é atômico:
-- qualquer RAISE desfaz o REVOKE.
--
-- A função é resolvida pela assinatura. O OID 346005 confere este banco.
-- Se o OID divergir, a migration aborta e não revoga outro objeto.
--
-- Não altera corpo, assinatura, defaults, owner, search_path, RLS,
-- memberships, default privileges nem outras funções.
-- service_role e postgres já possuem EXECUTE. O GRANT não é repetido.

DO $sec02a$
DECLARE
  c_signature constant text := 'public.prepare_message_for_sending(uuid,uuid)';
  c_identity constant text := 'p_message_id uuid, p_company_id uuid';
  c_md5 constant text := 'd95508f68e5b840804e8cfb4496616e2';
  c_expected_oid constant oid := 346005;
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
    AND p.proname = 'prepare_message_for_sending';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-02.3A precheck: overloads=%', v_count;
  END IF;

  v_oid := c_signature::regprocedure;

  IF v_oid IS DISTINCT FROM c_expected_oid THEN
    RAISE EXCEPTION 'SEC-02.3A precheck: oid resolvido % diferente do banco alvo %', v_oid, c_expected_oid;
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
    AND pg_get_function_arguments(p.oid) = c_identity
    INTO v_ok
  FROM pg_proc AS p
  JOIN pg_roles AS r ON r.oid = p.proowner
  JOIN pg_language AS l ON l.oid = p.prolang
  WHERE p.oid = v_oid;

  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'SEC-02.3A precheck: propriedades divergentes';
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
    RAISE EXCEPTION 'SEC-02.3A precheck: membership de authenticator divergente';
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
    RAISE EXCEPTION 'SEC-02.3A precheck: ACL integral divergente';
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
    RAISE EXCEPTION 'SEC-02.3A postcheck: EXECUTE indevido permanece';
  END IF;

  IF NOT has_function_privilege('service_role', v_oid, 'execute')
     OR NOT has_function_privilege('postgres', v_oid, 'execute')
  THEN
    RAISE EXCEPTION 'SEC-02.3A postcheck: service_role ou postgres sem EXECUTE';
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
    RAISE EXCEPTION 'SEC-02.3A postcheck: ACL residual divergente';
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
      AND pg_get_function_arguments(p.oid) = c_identity
  ) THEN
    RAISE EXCEPTION 'SEC-02.3A postcheck: propriedade da funcao alterada';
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
    RAISE EXCEPTION 'SEC-02.3A postcheck: membership de authenticator alterada';
  END IF;
END
$sec02a$;
