-- SEC-02.3B.2 ACL
-- Revoga EXECUTE de PUBLIC e anon em get_whatsapp_life_qrcode_rpc(uuid).
-- Preserva authenticated, service_role e postgres.
-- Aplicar somente depois da correção do corpo e de confirmar que os hooks
-- usam sessão authenticated. Não aplicar nesta rodada.

DO $sec02qr_acl$
DECLARE
  c_signature constant text := 'public.get_whatsapp_life_qrcode_rpc(uuid)';
  c_md5 constant text := 'c70f6f3394949ee3d99f9706203bd595';
  v_oid oid := c_signature::regprocedure;
BEGIN
  IF v_oid IS DISTINCT FROM 194813::oid THEN
    RAISE EXCEPTION 'SEC-02.3B.2 ACL precheck: oid divergente';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM c_md5 THEN
    RAISE EXCEPTION 'SEC-02.3B.2 ACL precheck: corpo ainda não é a versão autorizada';
  END IF;
  IF (
    SELECT count(*) FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 5 THEN
    RAISE EXCEPTION 'SEC-02.3B.2 ACL precheck: ACL inicial divergente';
  END IF;

  REVOKE EXECUTE ON FUNCTION public.get_whatsapp_life_qrcode_rpc(uuid) FROM PUBLIC, anon;

  IF has_function_privilege('anon', v_oid, 'execute')
     OR NOT has_function_privilege('authenticated', v_oid, 'execute')
     OR NOT has_function_privilege('service_role', v_oid, 'execute')
     OR NOT has_function_privilege('postgres', v_oid, 'execute')
  THEN
    RAISE EXCEPTION 'SEC-02.3B.2 ACL postcheck: privilégios divergentes';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
    WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'SEC-02.3B.2 ACL postcheck: PUBLIC permanece';
  END IF;
  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
    JOIN pg_roles AS gr ON gr.oid = a.grantee
    WHERE a.privilege_type = 'EXECUTE'
      AND gr.rolname IN ('authenticated', 'postgres', 'service_role')
  ) <> 3
  OR (
    SELECT count(*) FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 3
  THEN
    RAISE EXCEPTION 'SEC-02.3B.2 ACL postcheck: ACL residual divergente';
  END IF;
END
$sec02qr_acl$;
