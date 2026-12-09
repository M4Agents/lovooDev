-- SEC-02.3B.2
-- Corrige a autorização interna de public.get_whatsapp_life_qrcode_rpc(uuid).
-- Não aplicar nesta rodada. Não usar db push.
-- Preserva assinatura, OID 194813 e a ACL atual. Não executa GRANT nem REVOKE.
--
-- Sem BEGIN/COMMIT. apply_migration já abre a transação.
-- O precheck aborta se o estado anterior divergir.

DO $sec02qr_pre$
DECLARE
  c_signature constant text := 'public.get_whatsapp_life_qrcode_rpc(uuid)';
  c_identity constant text := 'p_instance_id uuid';
  c_md5 constant text := 'd2d9c58dafe521e42f72de14889a82a5';
  c_expected_oid constant oid := 194813;
  v_oid oid;
  v_count integer;
  v_ok boolean;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  SELECT count(*) INTO v_count
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'get_whatsapp_life_qrcode_rpc';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'SEC-02.3B.2 precheck: overloads=%', v_count;
  END IF;

  v_oid := c_signature::regprocedure;
  IF v_oid IS DISTINCT FROM c_expected_oid THEN
    RAISE EXCEPTION 'SEC-02.3B.2 precheck: oid % diferente de %', v_oid, c_expected_oid;
  END IF;

  SELECT
        p.prosecdef
    AND r.rolname = 'postgres'
    AND l.lanname = 'plpgsql'
    AND p.prokind = 'f'
    AND p.provolatile = 'v'
    AND NOT p.proisstrict
    AND NOT p.proretset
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
    RAISE EXCEPTION 'SEC-02.3B.2 precheck: propriedades divergentes';
  END IF;

  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 5 THEN
    RAISE EXCEPTION 'SEC-02.3B.2 precheck: ACL divergente';
  END IF;
END
$sec02qr_pre$;

CREATE OR REPLACE FUNCTION public.get_whatsapp_life_qrcode_rpc(p_instance_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $qrbody$
DECLARE
  v_user_id uuid;
  v_company_id uuid;
  v_deleted_at timestamp with time zone;
  v_qr_code text;
  v_qr_expires_at timestamp with time zone;
  v_status text;
  v_parent_id uuid;
  v_direct_count integer;
  v_direct_role text;
  v_parent_count integer;
  v_expires_at timestamp with time zone;
  v_simulated text := 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAwIiBoZWlnaHQ9IjIwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZjBmMGYwIi8+PHRleHQgeD0iNTAlIiB5PSI0MCUiIGZvbnQtZmFtaWx5PSJBcmlhbCIgZm9udC1zaXplPSIxMiIgZmlsbD0iIzMzMyIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZHk9Ii4zZW0iPkVzY2FuZWllIGNvbSBXaGF0c0FwcDwvdGV4dD48dGV4dCB4PSI1MCUiIHk9IjYwJSIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjEwIiBmaWxsPSIjNjY2IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBkeT0iLjNlbSI+SW5zdMOibmNpYTogJyB8fCB2X2luc3RhbmNlLmluc3RhbmNlX25hbWUgfHwgJzwvdGV4dD48dGV4dCB4PSI1MCUiIHk9Ijc1JSIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjgiIGZpbGw9IiM5OTkiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGR5PSIuM2VtIj5RUiBDb2RlIFNpbXVsYWRvPC90ZXh0Pjwvc3ZnPg==';
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Acesso negado');
  END IF;

  SELECT wi.company_id, wi.deleted_at, wi.qr_code, wi.qr_expires_at, wi.status
    INTO v_company_id, v_deleted_at, v_qr_code, v_qr_expires_at, v_status
  FROM public.whatsapp_life_instances AS wi
  WHERE wi.id = p_instance_id;

  IF NOT FOUND OR v_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
  END IF;

  SELECT count(*)::integer, min(cu.role)
    INTO v_direct_count, v_direct_role
  FROM public.company_users AS cu
  WHERE cu.user_id = v_user_id
    AND cu.company_id = v_company_id
    AND cu.is_active IS TRUE;

  IF v_direct_count > 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Permissão insuficiente para esta operação');
  ELSIF v_direct_count = 1 AND v_direct_role IN ('admin', 'manager', 'seller', 'super_admin', 'system_admin') THEN
    NULL;
  ELSE
    SELECT c.parent_company_id
      INTO v_parent_id
    FROM public.companies AS c
    WHERE c.id = v_company_id;

    v_parent_count := 0;
    IF v_parent_id IS NOT NULL THEN
      SELECT count(*)::integer
        INTO v_parent_count
      FROM public.company_users AS cu
      WHERE cu.user_id = v_user_id
        AND cu.company_id = v_parent_id
        AND cu.is_active IS TRUE
        AND cu.role IN ('super_admin', 'system_admin');
    END IF;

    IF v_parent_count IS DISTINCT FROM 1 THEN
      IF v_direct_count = 1 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Permissão insuficiente para esta operação');
      END IF;
      RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.companies AS c
    WHERE c.id = v_company_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
  END IF;

  SELECT wi.deleted_at, wi.qr_code, wi.qr_expires_at, wi.status
    INTO v_deleted_at, v_qr_code, v_qr_expires_at, v_status
  FROM public.whatsapp_life_instances AS wi
  WHERE wi.id = p_instance_id
    AND wi.company_id = v_company_id;

  IF NOT FOUND OR v_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
  END IF;

  IF v_status = 'connected' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Instância já está conectada');
  END IF;

  IF v_qr_code IS NOT NULL AND v_qr_expires_at > pg_catalog.now() THEN
    RETURN jsonb_build_object(
      'success', true,
      'data', jsonb_build_object('qrcode', v_qr_code, 'expires_at', v_qr_expires_at)
    );
  END IF;

  SELECT count(*)::integer, min(cu.role)
    INTO v_direct_count, v_direct_role
  FROM public.company_users AS cu
  WHERE cu.user_id = v_user_id
    AND cu.company_id = v_company_id
    AND cu.is_active IS TRUE;

  IF v_direct_count > 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Permissão insuficiente para esta operação');
  ELSIF v_direct_count = 1 AND v_direct_role IN ('admin', 'manager', 'seller', 'super_admin', 'system_admin') THEN
    NULL;
  ELSE
    SELECT c.parent_company_id
      INTO v_parent_id
    FROM public.companies AS c
    WHERE c.id = v_company_id;

    v_parent_count := 0;
    IF v_parent_id IS NOT NULL THEN
      SELECT count(*)::integer
        INTO v_parent_count
      FROM public.company_users AS cu
      WHERE cu.user_id = v_user_id
        AND cu.company_id = v_parent_id
        AND cu.is_active IS TRUE
        AND cu.role IN ('super_admin', 'system_admin');
    END IF;

    IF v_parent_count IS DISTINCT FROM 1 THEN
      IF v_direct_count = 1 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Permissão insuficiente para esta operação');
      END IF;
      RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
    END IF;
  END IF;

  v_expires_at := pg_catalog.now() + interval '5 minutes';

  UPDATE public.whatsapp_life_instances
     SET qr_code = v_simulated,
         qr_expires_at = v_expires_at,
         status = 'qr_pending',
         updated_at = pg_catalog.now()
   WHERE id = p_instance_id
     AND company_id = v_company_id
     AND deleted_at IS NULL
     AND status IS DISTINCT FROM 'connected';

  IF NOT FOUND THEN
    SELECT wi.status, wi.deleted_at
      INTO v_status, v_deleted_at
    FROM public.whatsapp_life_instances AS wi
    WHERE wi.id = p_instance_id
      AND wi.company_id = v_company_id;

    IF FOUND AND v_deleted_at IS NULL AND v_status = 'connected' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Instância já está conectada');
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'data', jsonb_build_object('qrcode', v_simulated, 'expires_at', v_expires_at)
  );
END;
$qrbody$;

DO $sec02qr_post$
DECLARE
  c_signature constant text := 'public.get_whatsapp_life_qrcode_rpc(uuid)';
  c_identity constant text := 'p_instance_id uuid';
  c_md5 constant text := 'c70f6f3394949ee3d99f9706203bd595';
  c_expected_oid constant oid := 194813;
  v_oid oid := c_signature::regprocedure;
BEGIN
  IF v_oid IS DISTINCT FROM c_expected_oid THEN
    RAISE EXCEPTION 'SEC-02.3B.2 postcheck: oid alterado';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_roles AS r ON r.oid = p.proowner
    WHERE p.oid = v_oid
      AND r.rolname = 'postgres'
      AND p.prosecdef
      AND p.provolatile = 'v'
      AND pg_get_function_result(p.oid) = 'jsonb'
      AND md5(p.prosrc) = c_md5
      AND pg_get_function_identity_arguments(p.oid) = c_identity
      AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
      AND position('company_users' in p.prosrc) > 0
      AND position('is_super_admin' in p.prosrc) = 0
      AND position('provider_token' in p.prosrc) = 0
      AND position('c.user_id' in p.prosrc) = 0
      AND position('auth.uid()' in p.prosrc) > 0
      AND position('v_user_id IS NULL' in p.prosrc) > 0
      AND position('deleted_at' in p.prosrc) > 0
  ) THEN
    RAISE EXCEPTION 'SEC-02.3B.2 postcheck: corpo ou search_path divergente';
  END IF;
  IF (
    SELECT count(*)
    FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = v_oid)) AS a
  ) <> 5 THEN
    RAISE EXCEPTION 'SEC-02.3B.2 postcheck: ACL foi alterada';
  END IF;
END
$sec02qr_post$;
