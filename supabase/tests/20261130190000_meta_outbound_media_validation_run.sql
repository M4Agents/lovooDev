DO $validation$
DECLARE
  failures text[] := ARRAY[]::text[];
  company uuid;
  instance uuid;
  conversation uuid;
  operation uuid := gen_random_uuid();
  duplicate_operation uuid := gen_random_uuid();
  probe_wamid text := 'wamid.validation.' || replace(gen_random_uuid()::text, '-', '');
  object_key text;
  grants_ok boolean;
  policy_hash text;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  IF to_regclass('public.meta_outbound_media_operations') IS NOT NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED tabela ja existia';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mwi_company_id_id_unique' AND contype = 'u'
      AND conrelid = 'public.meta_whatsapp_instances'::regclass
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mc_company_instance_id_unique' AND contype = 'u'
      AND conrelid = 'public.meta_conversations'::regclass
  ) OR to_regprocedure('public.update_updated_at_column()') IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED prerequisito ausente';
  END IF;

  SELECT md5(pol.polcmd::text || '|' || COALESCE(pg_get_expr(pol.polqual, pol.polrelid), '') || '|' || COALESCE(pg_get_expr(pol.polwithcheck, pol.polrelid), ''))
  INTO policy_hash
  FROM pg_policy pol
  JOIN pg_class c ON c.oid = pol.polrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage' AND c.relname = 'objects'
    AND pol.polname = 'meta_chat_media_no_direct_access';
  IF policy_hash IS DISTINCT FROM 'b4365c04deca5b02c755345fa4280e98' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED policy alterada antes do teste';
  END IF;

  EXECUTE $ddl$
CREATE TABLE public.meta_outbound_media_operations (
  id               UUID        NOT NULL DEFAULT gen_random_uuid(),
  company_id       UUID        NOT NULL,
  operation_id     UUID        NOT NULL,
  user_id          UUID        NOT NULL,
  instance_id      UUID        NOT NULL,
  conversation_id  UUID        NOT NULL,
  object_key       TEXT        NOT NULL,
  original_filename TEXT       NOT NULL,
  mime_type        TEXT        NOT NULL,
  file_type        TEXT        NOT NULL,
  size_bytes       BIGINT      NOT NULL,
  caption          TEXT        NULL,
  status           TEXT        NOT NULL,
  graph_media_id   TEXT        NULL,
  wamid            TEXT        NULL,
  error_code       TEXT        NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  graph_started_at TIMESTAMPTZ NULL,
  completed_at     TIMESTAMPTZ NULL,
  CONSTRAINT momo_pkey PRIMARY KEY (id),
  CONSTRAINT momo_company_operation_unique UNIQUE (company_id, operation_id),
  CONSTRAINT momo_company_object_unique UNIQUE (company_id, object_key),
  CONSTRAINT momo_company_fk
    FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE,
  CONSTRAINT momo_company_instance_fk
    FOREIGN KEY (company_id, instance_id)
    REFERENCES public.meta_whatsapp_instances(company_id, id) ON DELETE CASCADE,
  CONSTRAINT momo_company_instance_conversation_fk
    FOREIGN KEY (company_id, instance_id, conversation_id)
    REFERENCES public.meta_conversations(company_id, instance_id, id) ON DELETE CASCADE,
  CONSTRAINT momo_filename_check
    CHECK (char_length(btrim(original_filename)) BETWEEN 1 AND 200),
  CONSTRAINT momo_mime_check
    CHECK (mime_type IN ('image/jpeg', 'image/png', 'video/mp4', 'video/3gpp', 'application/pdf')),
  CONSTRAINT momo_file_type_check
    CHECK (
      (file_type = 'image' AND mime_type IN ('image/jpeg', 'image/png') AND size_bytes BETWEEN 1 AND 5242880)
      OR (file_type = 'video' AND mime_type IN ('video/mp4', 'video/3gpp') AND size_bytes BETWEEN 1 AND 16777216)
      OR (file_type = 'document' AND mime_type = 'application/pdf' AND size_bytes BETWEEN 1 AND 31457280)
    ),
  CONSTRAINT momo_object_key_check
    CHECK (
      object_key = 'biblioteca/companies/' || company_id::text || '/meta-outbound/' || operation_id::text || '/'
      || CASE mime_type
        WHEN 'image/jpeg' THEN 'media.jpg'
        WHEN 'image/png' THEN 'media.png'
        WHEN 'video/mp4' THEN 'media.mp4'
        WHEN 'video/3gpp' THEN 'media.3gp'
        ELSE 'media.pdf'
      END
    ),
  CONSTRAINT momo_caption_check
    CHECK (caption IS NULL OR char_length(caption) <= 1024),
  CONSTRAINT momo_error_code_check
    CHECK (error_code IS NULL OR char_length(error_code) <= 100),
  CONSTRAINT momo_status_check
    CHECK (status IN (
      'upload_authorized', 'uploaded', 'graph_in_flight', 'graph_accepted',
      'completed', 'unknown', 'abandoned'
    )),
  CONSTRAINT momo_status_coherence_check
    CHECK (
      (status IN ('upload_authorized', 'uploaded')
        AND wamid IS NULL AND graph_started_at IS NULL AND completed_at IS NULL AND error_code IS NULL)
      OR (status = 'graph_in_flight'
        AND wamid IS NULL AND graph_started_at IS NOT NULL AND completed_at IS NULL)
      OR (status = 'graph_accepted'
        AND wamid IS NOT NULL AND btrim(wamid) <> '' AND graph_started_at IS NOT NULL AND completed_at IS NULL)
      OR (status = 'completed'
        AND wamid IS NOT NULL AND btrim(wamid) <> '' AND graph_started_at IS NOT NULL AND completed_at IS NOT NULL)
      OR (status = 'unknown'
        AND wamid IS NULL AND graph_started_at IS NOT NULL AND completed_at IS NULL)
      OR (status = 'abandoned'
        AND wamid IS NULL AND graph_started_at IS NULL AND completed_at IS NULL AND error_code = 'abandoned')
    )
)
$ddl$;
  EXECUTE 'CREATE UNIQUE INDEX momo_instance_wamid_unique ON public.meta_outbound_media_operations (instance_id, wamid) WHERE wamid IS NOT NULL';
  EXECUTE 'CREATE INDEX momo_company_created_at ON public.meta_outbound_media_operations (company_id, created_at DESC)';
  EXECUTE 'CREATE INDEX momo_abandon_candidates ON public.meta_outbound_media_operations (created_at) WHERE status IN (''upload_authorized'', ''uploaded'')';
  EXECUTE 'CREATE TRIGGER momo_update_updated_at BEFORE UPDATE ON public.meta_outbound_media_operations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column()';
  EXECUTE 'ALTER TABLE public.meta_outbound_media_operations ENABLE ROW LEVEL SECURITY';
  EXECUTE 'REVOKE ALL ON TABLE public.meta_outbound_media_operations FROM PUBLIC';
  EXECUTE 'REVOKE ALL ON TABLE public.meta_outbound_media_operations FROM anon';
  EXECUTE 'REVOKE ALL ON TABLE public.meta_outbound_media_operations FROM authenticated';
  EXECUTE 'GRANT ALL ON TABLE public.meta_outbound_media_operations TO service_role';

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'meta_outbound_media_operations' AND c.relrowsecurity
  ) THEN failures := failures || 'rls desligado'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'meta_outbound_media_operations'
  ) THEN failures := failures || 'policy propria'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'momo_update_updated_at' AND tgrelid = 'public.meta_outbound_media_operations'::regclass
  ) THEN failures := failures || 'trigger ausente'; END IF;
  IF (
    SELECT count(*) FROM pg_constraint
    WHERE conrelid = 'public.meta_outbound_media_operations'::regclass
      AND conname IN (
        'momo_company_fk', 'momo_company_instance_fk', 'momo_company_instance_conversation_fk',
        'momo_company_operation_unique', 'momo_company_object_unique',
        'momo_status_check', 'momo_status_coherence_check', 'momo_object_key_check'
      )
  ) <> 8 THEN failures := failures || 'constraints ausentes'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'momo_instance_wamid_unique' AND i.indisunique AND i.indpred IS NOT NULL
  ) THEN failures := failures || 'indice parcial de wamid ausente'; END IF;

  SELECT
    has_table_privilege('anon', 'public.meta_outbound_media_operations', 'SELECT') = false
    AND has_table_privilege('anon', 'public.meta_outbound_media_operations', 'INSERT') = false
    AND has_table_privilege('anon', 'public.meta_outbound_media_operations', 'UPDATE') = false
    AND has_table_privilege('anon', 'public.meta_outbound_media_operations', 'DELETE') = false
    AND has_table_privilege('authenticated', 'public.meta_outbound_media_operations', 'SELECT') = false
    AND has_table_privilege('authenticated', 'public.meta_outbound_media_operations', 'INSERT') = false
    AND has_table_privilege('authenticated', 'public.meta_outbound_media_operations', 'UPDATE') = false
    AND has_table_privilege('authenticated', 'public.meta_outbound_media_operations', 'DELETE') = false
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'SELECT')
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'INSERT')
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'UPDATE')
    AND has_table_privilege('service_role', 'public.meta_outbound_media_operations', 'DELETE')
  INTO grants_ok;
  IF grants_ok IS NOT TRUE THEN failures := failures || 'grants divergentes'; END IF;

  SELECT c.company_id, c.instance_id, c.id
  INTO company, instance, conversation
  FROM public.meta_conversations c
  JOIN public.meta_whatsapp_instances i ON i.company_id = c.company_id AND i.id = c.instance_id
  JOIN public.companies co ON co.id = c.company_id
  LIMIT 1;
  IF company IS NULL THEN failures := failures || 'fk real indisponivel'; END IF;

  IF company IS NOT NULL THEN
    object_key := 'biblioteca/companies/' || company::text || '/meta-outbound/' || operation::text || '/media.jpg';
    INSERT INTO public.meta_outbound_media_operations (
      company_id, operation_id, user_id, instance_id, conversation_id, object_key,
      original_filename, mime_type, file_type, size_bytes, status
    ) VALUES (
      company, operation, gen_random_uuid(), instance, conversation, object_key,
      'foto.jpg', 'image/jpeg', 'image', 4, 'upload_authorized'
    );

    DECLARE
      fake_company uuid := gen_random_uuid();
      fake_operation uuid := gen_random_uuid();
      wrong_instance uuid := gen_random_uuid();
      wrong_operation uuid := gen_random_uuid();
    BEGIN
      BEGIN
        INSERT INTO public.meta_outbound_media_operations (
          company_id, operation_id, user_id, instance_id, conversation_id, object_key,
          original_filename, mime_type, file_type, size_bytes, status
        ) VALUES (
          fake_company, fake_operation, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
          'biblioteca/companies/' || fake_company::text || '/meta-outbound/' || fake_operation::text || '/media.jpg',
          'foto.jpg', 'image/jpeg', 'image', 4, 'upload_authorized'
        );
        failures := failures || 'fk sintetica aceita';
      EXCEPTION WHEN foreign_key_violation THEN NULL;
        WHEN OTHERS THEN failures := failures || ('fk sintetica: ' || SQLSTATE);
      END;

      BEGIN
        INSERT INTO public.meta_outbound_media_operations (
          company_id, operation_id, user_id, instance_id, conversation_id, object_key,
          original_filename, mime_type, file_type, size_bytes, status
        ) VALUES (
          company, wrong_operation, gen_random_uuid(), wrong_instance, conversation,
          'biblioteca/companies/' || company::text || '/meta-outbound/' || wrong_operation::text || '/media.jpg',
          'foto.jpg', 'image/jpeg', 'image', 4, 'upload_authorized'
        );
        failures := failures || 'fk de instancia aceita';
      EXCEPTION WHEN foreign_key_violation THEN NULL;
        WHEN OTHERS THEN failures := failures || ('fk instancia: ' || SQLSTATE);
      END;
    END;

    BEGIN
      UPDATE public.meta_outbound_media_operations
      SET status = 'graph_in_flight' WHERE operation_id = operation;
      failures := failures || 'in_flight sem inicio aceito';
    EXCEPTION WHEN check_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('in_flight sem inicio: ' || SQLSTATE);
    END;

    UPDATE public.meta_outbound_media_operations
    SET status = 'uploaded' WHERE operation_id = operation;
    UPDATE public.meta_outbound_media_operations
    SET status = 'graph_in_flight', graph_started_at = now() WHERE operation_id = operation;

    BEGIN
      UPDATE public.meta_outbound_media_operations
      SET status = 'unknown', wamid = probe_wamid WHERE operation_id = operation;
      failures := failures || 'unknown com wamid aceito';
    EXCEPTION WHEN check_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('unknown com wamid: ' || SQLSTATE);
    END;

    BEGIN
      UPDATE public.meta_outbound_media_operations
      SET status = 'abandoned', error_code = 'abandoned' WHERE operation_id = operation;
      failures := failures || 'abandoned durante in_flight aceito';
    EXCEPTION WHEN check_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('abandoned in_flight: ' || SQLSTATE);
    END;

    BEGIN
      UPDATE public.meta_outbound_media_operations
      SET status = 'graph_accepted' WHERE operation_id = operation;
      failures := failures || 'accepted sem wamid aceito';
    EXCEPTION WHEN check_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('accepted sem wamid: ' || SQLSTATE);
    END;

    UPDATE public.meta_outbound_media_operations
    SET status = 'graph_accepted', wamid = probe_wamid WHERE operation_id = operation;

    BEGIN
      INSERT INTO public.meta_outbound_media_operations (
        company_id, operation_id, user_id, instance_id, conversation_id, object_key,
        original_filename, mime_type, file_type, size_bytes, status, graph_started_at, wamid
      ) VALUES (
        company, duplicate_operation, gen_random_uuid(), instance, conversation,
        'biblioteca/companies/' || company::text || '/meta-outbound/' || duplicate_operation::text || '/media.jpg',
        'foto.jpg', 'image/jpeg', 'image', 4, 'graph_accepted', now(), probe_wamid
      );
      failures := failures || 'wamid duplicado aceito';
    EXCEPTION WHEN unique_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('wamid duplicado: ' || SQLSTATE);
    END;

    BEGIN
      UPDATE public.meta_outbound_media_operations
      SET status = 'completed' WHERE operation_id = operation;
      failures := failures || 'completed sem data aceito';
    EXCEPTION WHEN check_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('completed sem data: ' || SQLSTATE);
    END;

    UPDATE public.meta_outbound_media_operations
    SET status = 'completed', completed_at = now() WHERE operation_id = operation;

    BEGIN
      UPDATE public.meta_outbound_media_operations
      SET status = 'unknown' WHERE operation_id = operation;
      failures := failures || 'unknown com wamid preservado aceito';
    EXCEPTION WHEN check_violation THEN NULL;
      WHEN OTHERS THEN failures := failures || ('unknown com wamid preservado: ' || SQLSTATE);
    END;

    IF (SELECT status FROM public.meta_outbound_media_operations WHERE operation_id = operation) IS DISTINCT FROM 'completed' THEN
      failures := failures || 'transicao legal nao persistiu na transacao';
    END IF;
  END IF;

  BEGIN
    DELETE FROM public.meta_outbound_media_operations;
    EXECUTE $rb$
DO $inner$
DECLARE
  row_count bigint;
BEGIN
  IF to_regclass('public.meta_outbound_media_operations') IS NULL THEN
    RETURN;
  END IF;
  SELECT count(*) INTO row_count FROM public.meta_outbound_media_operations;
  IF row_count <> 0 THEN
    RAISE EXCEPTION 'rollback recusado: meta_outbound_media_operations possui % operacoes', row_count;
  END IF;
  DROP TABLE public.meta_outbound_media_operations;
END
$inner$
$rb$;
    IF to_regclass('public.meta_outbound_media_operations') IS NOT NULL THEN
      RAISE EXCEPTION 'rollback vazio manteve a tabela';
    END IF;
    RAISE EXCEPTION 'empty_drop_undo';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM IS DISTINCT FROM 'empty_drop_undo' THEN
        failures := failures || ('rollback vazio: ' || SQLERRM);
      END IF;
  END;

  IF to_regclass('public.meta_outbound_media_operations') IS NULL
     OR (SELECT count(*) FROM public.meta_outbound_media_operations) <> 1 THEN
    failures := failures || 'rollback vazio nao foi desfeito';
  END IF;

  BEGIN
    EXECUTE $rb$
DO $inner$
DECLARE
  row_count bigint;
BEGIN
  SELECT count(*) INTO row_count FROM public.meta_outbound_media_operations;
  IF row_count <> 0 THEN
    RAISE EXCEPTION 'rollback recusado: meta_outbound_media_operations possui % operacoes', row_count;
  END IF;
  DROP TABLE public.meta_outbound_media_operations;
END
$inner$
$rb$;
    failures := failures || 'rollback nao recusou tabela nao vazia';
  EXCEPTION
    WHEN OTHERS THEN
      IF position('rollback recusado:' in SQLERRM) = 0 THEN
        failures := failures || ('rollback nao vazio: ' || SQLERRM);
      END IF;
  END;

  IF to_regclass('public.meta_outbound_media_operations') IS NULL
     OR (SELECT count(*) FROM public.meta_outbound_media_operations) <> 1 THEN
    failures := failures || 'rollback nao vazio alterou a tabela';
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261130190000') THEN
    failures := failures || 'schema_migrations alterado';
  END IF;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED %', array_to_string(failures, ' | ');
  END IF;
  RAISE EXCEPTION 'VALIDATION_OK_ROLLBACK';
END
$validation$;
