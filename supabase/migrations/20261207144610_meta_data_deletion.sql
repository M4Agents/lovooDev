-- NÃO APLICAR sem aprovação específica.
-- Não faz backfill. A Valleron permanece com meta_user_id NULL.
-- meta_user_id guarda o HMAC-SHA256 hexadecimal do user_id.
-- A chave é META_USER_HASH_KEY_V1, estável e independente de META_APP_SECRET.
-- Não é connected_by. O banco não recebe o id cru nem o segredo.

ALTER TABLE public.meta_whatsapp_credentials
  ADD COLUMN meta_user_id text,
  ADD COLUMN meta_user_bound_at timestamptz;

ALTER TABLE public.meta_whatsapp_credentials
  ALTER COLUMN access_token_enc DROP NOT NULL;

ALTER TABLE public.meta_whatsapp_credentials
  ADD CONSTRAINT mwc_meta_user_id_check
  CHECK (meta_user_id IS NULL OR meta_user_id ~ '^[0-9a-f]{64}$');

ALTER TABLE public.meta_whatsapp_credentials
  ADD CONSTRAINT mwc_meta_user_bound_check
  CHECK ((meta_user_id IS NULL) = (meta_user_bound_at IS NULL));

ALTER TABLE public.meta_whatsapp_credentials
  ADD CONSTRAINT mwc_revoked_secret_check
  CHECK (access_token_enc IS NOT NULL OR registration_pin_enc IS NULL);

COMMENT ON COLUMN public.meta_whatsapp_credentials.meta_user_id IS
  'HMAC-SHA256, em hex, do user_id app-scoped, com META_USER_HASH_KEY_V1. Permanece após revogação para uma exclusão posterior. Nulo nas conexões antigas.';

COMMENT ON COLUMN public.meta_whatsapp_credentials.meta_user_bound_at IS
  'Momento em que esta credencial passou a representar essa autorização. Uma autorização posterior fica à frente de um callback antigo.';

CREATE INDEX idx_mwc_meta_user_id
  ON public.meta_whatsapp_credentials (meta_user_id, meta_user_bound_at)
  WHERE meta_user_id IS NOT NULL;

CREATE TABLE public.meta_whatsapp_data_deletion_requests (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  meta_user_hash    text        NOT NULL,
  source_issued_at  timestamptz NOT NULL,
  confirmation_code text        NOT NULL,
  status            text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  CONSTRAINT mwddr_meta_user_hash_check
    CHECK (meta_user_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT mwddr_confirmation_code_check
    CHECK (confirmation_code ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT mwddr_status_check
    CHECK (status IN ('completed', 'unmatched')),
  CONSTRAINT mwddr_completed_at_check
    CHECK (
      (status = 'completed' AND completed_at IS NOT NULL)
      OR (status = 'unmatched' AND completed_at IS NULL)
    ),
  CONSTRAINT mwddr_confirmation_code_key UNIQUE (confirmation_code),
  CONSTRAINT mwddr_request_key UNIQUE (meta_user_hash, source_issued_at)
);

COMMENT ON TABLE public.meta_whatsapp_data_deletion_requests IS
  'Um callback é a chave (hash, issued_at). Não há company_id: o pedido é do aplicativo. unmatched não é exclusão concluída.';

CREATE INDEX idx_mwddr_meta_user_hash
  ON public.meta_whatsapp_data_deletion_requests (meta_user_hash, source_issued_at);

ALTER TABLE public.meta_whatsapp_data_deletion_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.meta_whatsapp_data_deletion_requests FROM PUBLIC;
REVOKE ALL ON TABLE public.meta_whatsapp_data_deletion_requests FROM anon;
REVOKE ALL ON TABLE public.meta_whatsapp_data_deletion_requests FROM authenticated;
REVOKE ALL ON TABLE public.meta_whatsapp_data_deletion_requests FROM service_role;
GRANT SELECT, INSERT ON TABLE public.meta_whatsapp_data_deletion_requests TO service_role;

CREATE FUNCTION public.rpc_apply_meta_data_deletion(
  p_meta_user_hash text,
  p_issued_at timestamptz
)
RETURNS TABLE (confirmation_code text, status text)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_code text;
  v_status text;
  v_doomed integer;
  v_cleared integer;
  v_marked integer;
  v_live integer;
BEGIN
  IF p_meta_user_hash !~ '^[0-9a-f]{64}$' OR p_issued_at IS NULL THEN
    RAISE EXCEPTION 'invalid_meta_deletion_request' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('meta-deletion:' || p_meta_user_hash, 0));

  -- O protocolo não é atualizado. O lock acima serializa a chave sem exigir UPDATE.
  SELECT r.confirmation_code, r.status
    INTO v_code, v_status
  FROM public.meta_whatsapp_data_deletion_requests r
  WHERE r.meta_user_hash = p_meta_user_hash
    AND r.source_issued_at = p_issued_at;

  IF v_code IS NOT NULL THEN
    confirmation_code := v_code;
    status := v_status;
    RETURN NEXT;
    RETURN;
  END IF;

  WITH doomed AS (
    SELECT c.instance_id,
           c.access_token_enc,
           c.meta_user_bound_at,
           (i.deleted_at IS NULL) AS live
    FROM public.meta_whatsapp_credentials c
    JOIN public.meta_whatsapp_instances i ON i.id = c.instance_id
    WHERE c.meta_user_id = p_meta_user_hash
      AND c.meta_user_bound_at <= p_issued_at
    FOR UPDATE OF c, i
  ),
  cleared AS (
    UPDATE public.meta_whatsapp_credentials c
       SET access_token_enc = NULL,
           registration_pin_enc = NULL,
           meta_user_id = NULL,
           meta_user_bound_at = NULL
      FROM doomed d
     WHERE c.instance_id = d.instance_id
       AND c.access_token_enc IS NOT DISTINCT FROM d.access_token_enc
       AND c.meta_user_bound_at IS NOT DISTINCT FROM d.meta_user_bound_at
    RETURNING c.instance_id
  ),
  marked AS (
    UPDATE public.meta_whatsapp_instances i
       SET status = 'token_revoked'
      FROM doomed d
      JOIN cleared cl ON cl.instance_id = d.instance_id
     WHERE i.id = d.instance_id
       AND d.live
       AND i.deleted_at IS NULL
    RETURNING i.id
  )
  SELECT
    (SELECT count(*) FROM doomed),
    (SELECT count(*) FROM cleared),
    (SELECT count(*) FROM marked),
    (SELECT count(*) FROM doomed WHERE live)
  INTO v_doomed, v_cleared, v_marked, v_live;

  IF v_cleared <> v_doomed OR v_marked <> v_live THEN
    RAISE EXCEPTION 'partial_failure' USING ERRCODE = 'P0001';
  END IF;

  v_code := rtrim(translate(encode(gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  v_status := CASE WHEN v_doomed = 0 THEN 'unmatched' ELSE 'completed' END;

  INSERT INTO public.meta_whatsapp_data_deletion_requests (
    meta_user_hash,
    source_issued_at,
    confirmation_code,
    status,
    completed_at
  )
  VALUES (
    p_meta_user_hash,
    p_issued_at,
    v_code,
    v_status,
    CASE WHEN v_status = 'completed' THEN clock_timestamp() ELSE NULL END
  );

  confirmation_code := v_code;
  status := v_status;
  RETURN NEXT;
END;
$$;

CREATE FUNCTION public.rpc_revoke_meta_credential_if_current(
  p_instance_id uuid,
  p_company_id uuid,
  p_access_token_enc text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_instance_id IS NULL OR p_company_id IS NULL OR p_access_token_enc IS NULL THEN
    RAISE EXCEPTION 'invalid_meta_revoke' USING ERRCODE = '22023';
  END IF;

  WITH locked AS (
    SELECT c.instance_id
    FROM public.meta_whatsapp_credentials c
    JOIN public.meta_whatsapp_instances i ON i.id = c.instance_id
    WHERE c.instance_id = p_instance_id
      AND i.company_id = p_company_id
      AND i.deleted_at IS NULL
      AND c.access_token_enc = p_access_token_enc
    FOR UPDATE OF c, i
  ),
  cleared AS (
    UPDATE public.meta_whatsapp_credentials c
       SET access_token_enc = NULL,
           registration_pin_enc = NULL
      FROM locked l
     WHERE c.instance_id = l.instance_id
       AND c.access_token_enc = p_access_token_enc
    RETURNING c.instance_id
  ),
  marked AS (
    UPDATE public.meta_whatsapp_instances i
       SET status = 'token_revoked'
      FROM cleared cl
     WHERE i.id = cl.instance_id
       AND i.company_id = p_company_id
       AND i.deleted_at IS NULL
    RETURNING i.id
  )
  SELECT count(*) INTO v_count FROM marked;

  IF v_count <> 1 THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

DROP FUNCTION IF EXISTS public.rpc_connect_or_reuse_meta_whatsapp_connection(
  uuid, uuid, uuid, text, text, text, text, text, text, smallint
);

CREATE FUNCTION public.rpc_connect_or_reuse_meta_whatsapp_connection(
  p_company_id         uuid,
  p_connected_by       uuid,
  p_onboarding_id      uuid,
  p_waba_id            text,
  p_phone_number_id    text,
  p_phone_number       text,
  p_verified_name      text,
  p_display_name       text,
  p_access_token_enc   text,
  p_encryption_version smallint,
  p_meta_user_hash     text DEFAULT NULL
)
RETURNS TABLE (
  instance_id     uuid,
  phone_number_id text,
  waba_id         text,
  phone_number    text,
  verified_name   text,
  status          text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_intent_created_at timestamptz;
  v_instance_id       uuid;
  v_owner_company_id  uuid;
  v_row_updated_at    timestamptz;
  v_constraint_name   text;
  v_cred_exists       boolean;
  v_bound_at          timestamptz;
BEGIN
  IF p_company_id IS NULL
     OR p_connected_by IS NULL
     OR p_onboarding_id IS NULL THEN
    RAISE EXCEPTION 'invalid_parameter'
      USING ERRCODE = '22023';
  END IF;

  IF p_waba_id IS NULL OR p_waba_id !~ '^[0-9]+$'
     OR p_phone_number_id IS NULL OR p_phone_number_id !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'invalid_parameter'
      USING ERRCODE = '22023';
  END IF;

  IF p_access_token_enc IS NULL
     OR p_access_token_enc !~ '^v[0-9]+:.+$' THEN
    RAISE EXCEPTION 'invalid_parameter'
      USING ERRCODE = '22023';
  END IF;

  IF p_encryption_version IS NULL OR p_encryption_version < 1 THEN
    RAISE EXCEPTION 'invalid_parameter'
      USING ERRCODE = '22023';
  END IF;

  IF p_meta_user_hash IS NOT NULL AND p_meta_user_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_parameter'
      USING ERRCODE = '22023';
  END IF;

  SELECT mwo.created_at
    INTO v_intent_created_at
    FROM public.meta_whatsapp_onboarding AS mwo
   WHERE mwo.id = p_onboarding_id
     AND mwo.company_id = p_company_id
     AND mwo.user_id = p_connected_by
     AND mwo.used_at IS NOT NULL;

  IF v_intent_created_at IS NULL THEN
    RAISE EXCEPTION 'onboarding_not_usable'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('meta_wa_phone:' || p_phone_number_id, 0)
  );

  IF p_meta_user_hash IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('meta-deletion:' || p_meta_user_hash, 0)
    );
  END IF;

  v_bound_at := clock_timestamp();

  SELECT mwi.id, mwi.company_id, mwi.updated_at
    INTO v_instance_id, v_owner_company_id, v_row_updated_at
    FROM public.meta_whatsapp_instances AS mwi
   WHERE mwi.phone_number_id = p_phone_number_id
     AND mwi.deleted_at IS NULL
     FOR UPDATE;

  IF v_instance_id IS NULL THEN
    BEGIN
      INSERT INTO public.meta_whatsapp_instances (
        company_id,
        phone_number_id,
        waba_id,
        display_name,
        phone_number,
        verified_name,
        status,
        connected_by
      )
      VALUES (
        p_company_id,
        p_phone_number_id,
        p_waba_id,
        p_display_name,
        p_phone_number,
        p_verified_name,
        'connected',
        p_connected_by
      )
      RETURNING public.meta_whatsapp_instances.id INTO v_instance_id;

      INSERT INTO public.meta_whatsapp_credentials (
        instance_id,
        access_token_enc,
        encryption_version,
        meta_user_id,
        meta_user_bound_at
      )
      VALUES (
        v_instance_id,
        p_access_token_enc,
        p_encryption_version,
        p_meta_user_hash,
        CASE WHEN p_meta_user_hash IS NULL THEN NULL ELSE v_bound_at END
      );
    EXCEPTION
      WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
        IF v_constraint_name IS DISTINCT FROM 'idx_mwi_phone_number_id_owner' THEN
          RAISE;
        END IF;

        SELECT mwi.id, mwi.company_id, mwi.updated_at
          INTO v_instance_id, v_owner_company_id, v_row_updated_at
          FROM public.meta_whatsapp_instances AS mwi
         WHERE mwi.phone_number_id = p_phone_number_id
           AND mwi.deleted_at IS NULL
           FOR UPDATE;

        IF v_instance_id IS NULL THEN
          RAISE;
        END IF;

        IF v_owner_company_id IS DISTINCT FROM p_company_id THEN
          RAISE unique_violation;
        END IF;
    END;

    IF v_owner_company_id IS NULL THEN
      RETURN QUERY
      SELECT
        mwi.id,
        mwi.phone_number_id,
        mwi.waba_id,
        mwi.phone_number,
        mwi.verified_name,
        mwi.status
      FROM public.meta_whatsapp_instances AS mwi
      WHERE mwi.id = v_instance_id;
      RETURN;
    END IF;
  END IF;

  IF v_owner_company_id IS DISTINCT FROM p_company_id THEN
    RAISE unique_violation;
  END IF;

  IF v_row_updated_at > v_intent_created_at THEN
    RAISE EXCEPTION 'authorization_stale'
      USING ERRCODE = 'P0003';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.meta_whatsapp_credentials AS mwc
    WHERE mwc.instance_id = v_instance_id
  ) INTO v_cred_exists;

  IF v_cred_exists THEN
    UPDATE public.meta_whatsapp_credentials AS mwc
       SET access_token_enc = p_access_token_enc,
           encryption_version = p_encryption_version,
           meta_user_id = CASE
             WHEN p_meta_user_hash IS NULL THEN mwc.meta_user_id
             ELSE p_meta_user_hash
           END,
           meta_user_bound_at = CASE
             WHEN p_meta_user_hash IS NULL THEN mwc.meta_user_bound_at
             ELSE v_bound_at
           END
     WHERE mwc.instance_id = v_instance_id;
  ELSE
    INSERT INTO public.meta_whatsapp_credentials (
      instance_id,
      access_token_enc,
      encryption_version,
      meta_user_id,
      meta_user_bound_at
    )
    VALUES (
      v_instance_id,
      p_access_token_enc,
      p_encryption_version,
      p_meta_user_hash,
      CASE WHEN p_meta_user_hash IS NULL THEN NULL ELSE v_bound_at END
    );
  END IF;

  UPDATE public.meta_whatsapp_instances AS mwi
     SET status = 'connected',
         connected_by = p_connected_by,
         waba_id = p_waba_id,
         phone_number = p_phone_number,
         verified_name = p_verified_name,
         display_name = p_display_name
   WHERE mwi.id = v_instance_id
     AND mwi.company_id = p_company_id
     AND mwi.deleted_at IS NULL
     AND mwi.phone_number_id = p_phone_number_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'authorization_stale'
      USING ERRCODE = 'P0003';
  END IF;

  RETURN QUERY
  SELECT
    mwi.id,
    mwi.phone_number_id,
    mwi.waba_id,
    mwi.phone_number,
    mwi.verified_name,
    mwi.status
  FROM public.meta_whatsapp_instances AS mwi
  WHERE mwi.id = v_instance_id;
END;
$$;

COMMENT ON FUNCTION public.rpc_connect_or_reuse_meta_whatsapp_connection(
  uuid, uuid, uuid, text, text, text, text, text, text, smallint, text
) IS
'INSERT ou REUSE atômico. O hash informado entra na mesma escrita do ciphertext. Sem segundo vínculo.';

REVOKE ALL ON FUNCTION public.rpc_apply_meta_data_deletion(text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.rpc_revoke_meta_credential_if_current(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.rpc_connect_or_reuse_meta_whatsapp_connection(uuid, uuid, uuid, text, text, text, text, text, text, smallint, text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.rpc_apply_meta_data_deletion(text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_revoke_meta_credential_if_current(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_connect_or_reuse_meta_whatsapp_connection(uuid, uuid, uuid, text, text, text, text, text, text, smallint, text) TO service_role;
