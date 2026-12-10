-- SEC-02.7 — autorização interna das RPCs de instância.
-- Não aplicar nesta rodada. Não usar db push.
-- Não altera Meta, nomes, webhooks, a RPC de status nem a leitura de qr_code.
--
-- Matriz aprovada para seller: conectar, migrar conversa, excluir, renomear
-- e sincronizar. Os mesmos papéis de hoje seguem podendo operar: admin,
-- manager, seller, partner, super_admin e system_admin.
-- Partner só passa com auth_user_is_partner_for_company: vínculo ativo na
-- empresa pai e atribuição ativa da empresa alvo. Role ou vínculo, isolados,
-- não autorizam.
-- A visibilidade do chat não entra nestas operações. Ela continua só no
-- seletor já existente: seller com a flag vê instância atribuída ou
-- available_to_all. Copiá-la para excluir, renomear, sincronizar ou
-- restaurar criaria uma limitação que o seller não tem hoje.
-- Responsável, funil e available_to_all continuam fora desta matriz.
-- Restaurar e listar apagadas continuam com os membros ativos. O isolamento
-- passa a exigir a empresa da instância. Partner segue a mesma atribuição.
-- O service_role só passa na checagem de plano, que o QR já autorizou antes.

CREATE OR REPLACE FUNCTION public.auth_whatsapp_operation_allowed(
  p_company_id uuid,
  p_operation text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO public
AS $auth_whatsapp_operation_allowed$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
  v_role text;
  v_parent uuid;
  v_parent_count integer;
  v_parent_role text;
  v_allowed text[];
BEGIN
  IF v_uid IS NULL THEN
    RETURN p_operation = 'instance_connect'
      AND COALESCE(auth.jwt() ->> 'role', '') = 'service_role';
  END IF;

  IF p_operation = 'authenticated_only' THEN
    RETURN true;
  END IF;

  IF p_company_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_operation IN ('instance_operate', 'instance_connect', 'instance_chat', 'instance_restore') THEN
    v_allowed := ARRAY['admin', 'manager', 'seller', 'partner', 'super_admin', 'system_admin'];
  ELSE
    RETURN false;
  END IF;

  SELECT count(*)::integer, min(cu.role::text)
    INTO v_count, v_role
  FROM public.company_users cu
  WHERE cu.user_id = v_uid
    AND cu.company_id = p_company_id
    AND cu.is_active = true;

  IF v_count > 1 THEN
    RETURN false;
  END IF;

  IF v_count = 1 AND v_role = ANY (v_allowed) AND v_role <> 'partner' THEN
    RETURN true;
  END IF;

  IF 'partner' = ANY (v_allowed)
     AND public.auth_user_is_partner_for_company(p_company_id) THEN
    RETURN true;
  END IF;

  SELECT c.parent_company_id
    INTO v_parent
  FROM public.companies c
  WHERE c.id = p_company_id;

  IF v_parent IS NULL THEN
    RETURN false;
  END IF;

  SELECT count(*)::integer, min(cu.role::text)
    INTO v_parent_count, v_parent_role
  FROM public.company_users cu
  WHERE cu.user_id = v_uid
    AND cu.company_id = v_parent
    AND cu.is_active = true
    AND cu.role::text IN ('super_admin', 'system_admin');

  RETURN v_parent_count = 1
    AND v_parent_role IN ('super_admin', 'system_admin');
END
$auth_whatsapp_operation_allowed$;

REVOKE ALL ON FUNCTION public.auth_whatsapp_operation_allowed(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

DO $sec027_guard$
DECLARE
  r record;
  def text;
  guard text;
  pos integer;
  new_md5 text;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  IF has_function_privilege('anon', 'public.auth_whatsapp_operation_allowed(uuid, text)', 'execute')
     OR has_function_privilege('authenticated', 'public.auth_whatsapp_operation_allowed(uuid, text)', 'execute')
     OR has_function_privilege('service_role', 'public.auth_whatsapp_operation_allowed(uuid, text)', 'execute')
  THEN
    RAISE EXCEPTION 'SEC-02.7 precheck: helper exposto';
  END IF;

  IF has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'updated_at', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = 194815) IS DISTINCT FROM '1dfeb07bd0720b4b2d4b11e4705f6b42'
  THEN
    RAISE EXCEPTION 'SEC-02.7 precheck: proteção anterior divergente';
  END IF;

  FOR r IN
    SELECT *
    FROM (VALUES
      (195011::oid, '418c2881dd7c5960d0b7b7f20c5d9913', 'instance_operate', 'life_instance', 'none'),
      (195012::oid, '6005d6560b357a05a2a5ff9dc09b82d7', 'instance_operate', 'life_instance', 'none'),
      (195043::oid, 'c4bda7fa99e9a5ebf2ebccc67417209c', 'instance_operate', 'life_instance', 'none'),
      (195010::oid, '6c628178823b853562d0d2ae89c03969', 'instance_operate', 'none', 'none'),
      (347451::oid, '480e96682337db10461f87f868f68718', 'instance_operate', 'none', 'none'),
      (194811::oid, 'c3e62e748c39bf75ea5581b356e8f128', 'instance_connect', 'none', 'none'),
      (194872::oid, '536c5147d83ba72ddff248713f2e9b29', 'authenticated_only', 'none', 'none'),
      (350758::oid, '878029e12ed41ded86f442c8c8321d74', 'instance_chat', 'conversation', 'none'),
      (350757::oid, '713b05297ba236dfcb6bf8e236c90a25', 'instance_restore', 'life_instance', 'restore_update'),
      (350759::oid, '78bbb217f6fc61e45d4e9abc4fdb6692', 'instance_restore', 'none', 'deleted_list')
    ) AS expected(oid, body_md5, operation, instance_check, scope_edit)
  LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM r.body_md5
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = r.oid)
       OR (SELECT proowner::regrole::text FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'postgres'
       OR (SELECT pg_get_function_result(oid) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'jsonb'
    THEN
      RAISE EXCEPTION 'SEC-02.7 precheck: função divergente %', r.oid;
    END IF;

    guard := format(
      $guard$
    -- SEC026_GUARD %s
    IF NOT public.auth_whatsapp_operation_allowed(%s, %L) THEN
      RETURN jsonb_build_object('success', false, 'canAdd', false, 'error', 'Permissão insuficiente para esta operação');
    END IF;
$guard$,
      r.oid,
      CASE WHEN r.operation = 'authenticated_only' THEN 'NULL::uuid' ELSE 'p_company_id' END,
      r.operation
    );

    IF r.instance_check = 'life_instance' THEN
      guard := guard || $own$
    IF NOT EXISTS (
      SELECT 1
      FROM public.whatsapp_life_instances AS i
      WHERE i.id = p_instance_id
        AND i.company_id = p_company_id
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
    END IF;
$own$;
    ELSIF r.instance_check = 'conversation' THEN
      guard := guard || $own$
    IF NOT EXISTS (
      SELECT 1
      FROM public.chat_conversations AS c
      WHERE c.id = p_conversation_id
        AND c.company_id = p_company_id
    ) OR NOT EXISTS (
      SELECT 1
      FROM public.whatsapp_life_instances AS i
      WHERE i.id = p_new_instance_id
        AND i.company_id = p_company_id
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.chat_conversations AS c
      WHERE c.id = p_conversation_id
        AND c.company_id = p_company_id
        AND c.instance_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.whatsapp_life_instances AS i
          WHERE i.id = c.instance_id
            AND i.company_id = p_company_id
        )
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Instância não encontrada');
    END IF;
$own$;
    END IF;

    def := pg_get_functiondef(r.oid);

    IF r.scope_edit = 'deleted_list' THEN
      IF position('WHERE instance_id = wli.id OR last_instance_id = wli.id' in def) = 0 THEN
        RAISE EXCEPTION 'SEC-02.7 precheck: listagem de apagadas divergente %', r.oid;
      END IF;
      def := replace(
        def,
        'WHERE instance_id = wli.id OR last_instance_id = wli.id',
        'WHERE (instance_id = wli.id OR last_instance_id = wli.id) AND company_id = wli.company_id'
      );
    ELSIF r.scope_edit = 'restore_update' THEN
      IF position(E'updated_at = NOW()\n  WHERE id = p_instance_id;' in def) = 0 THEN
        RAISE EXCEPTION 'SEC-02.7 precheck: update da restauração divergente %', r.oid;
      END IF;
      def := replace(
        def,
        E'updated_at = NOW()\n  WHERE id = p_instance_id;',
        E'updated_at = NOW()\n  WHERE id = p_instance_id\n    AND company_id = p_company_id;'
      );
    END IF;

    pos := position('BEGIN' in def);
    IF pos = 0 THEN
      RAISE EXCEPTION 'SEC-02.7 precheck: BEGIN ausente em %', r.oid;
    END IF;
    def := overlay(def placing (E'BEGIN\n' || guard) from pos for 5);

    EXECUTE def;

    SELECT md5(prosrc)
      INTO new_md5
    FROM pg_proc
    WHERE oid = r.oid;

    IF new_md5 IS NOT DISTINCT FROM r.body_md5
       OR position('SEC026_GUARD' in (SELECT prosrc FROM pg_proc WHERE oid = r.oid)) = 0
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = r.oid)
       OR (SELECT pg_get_function_result(oid) FROM pg_proc WHERE oid = r.oid) IS DISTINCT FROM 'jsonb'
       OR NOT has_function_privilege('authenticated', r.oid, 'execute')
       OR has_function_privilege('anon', r.oid, 'execute')
       OR NOT has_function_privilege('service_role', r.oid, 'execute')
       OR EXISTS (
         SELECT 1
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = r.oid)) AS acl
         WHERE acl.grantee = 0
           AND acl.privilege_type = 'EXECUTE'
       )
    THEN
      RAISE EXCEPTION 'SEC-02.7 postcheck: guarda não aplicada em %', r.oid;
    END IF;

    IF r.instance_check IN ('life_instance', 'conversation')
       AND position('i.company_id = p_company_id' in (SELECT prosrc FROM pg_proc WHERE oid = r.oid)) = 0
    THEN
      RAISE EXCEPTION 'SEC-02.7 postcheck: instância sem empresa em %', r.oid;
    END IF;

    IF r.scope_edit = 'deleted_list'
       AND position('company_id = wli.company_id' in (SELECT prosrc FROM pg_proc WHERE oid = r.oid)) = 0
    THEN
      RAISE EXCEPTION 'SEC-02.7 postcheck: listagem sem empresa em %', r.oid;
    END IF;

    IF r.scope_edit = 'restore_update'
       AND position(E'WHERE id = p_instance_id\n    AND company_id = p_company_id;' in (SELECT prosrc FROM pg_proc WHERE oid = r.oid)) = 0
    THEN
      RAISE EXCEPTION 'SEC-02.7 postcheck: restauração sem empresa em %', r.oid;
    END IF;
  END LOOP;

  IF has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = 194815) IS DISTINCT FROM '1dfeb07bd0720b4b2d4b11e4705f6b42'
  THEN
    RAISE EXCEPTION 'SEC-02.7 postcheck: proteção anterior alterada';
  END IF;
END
$sec027_guard$;
