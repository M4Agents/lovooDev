-- Agendamento do chat Meta. Aditiva. Não aplica sozinha.
-- Banco compartilhado por DEV e PROD.
-- Não altera chat_scheduled_messages, get_pending_scheduled_messages,
-- o cron da Uazapi, o motor de automação nem o CHECK de meta_messages.
-- A coluna nova em meta_messages é nula e sem DEFAULT.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint uk
    JOIN pg_class t ON t.oid = uk.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a1 ON a1.attrelid = t.oid AND a1.attnum = uk.conkey[1]
    JOIN pg_attribute a2 ON a2.attrelid = t.oid AND a2.attnum = uk.conkey[2]
    JOIN pg_attribute a3 ON a3.attrelid = t.oid AND a3.attnum = uk.conkey[3]
    WHERE n.nspname = 'public'
      AND t.relname = 'meta_conversations'
      AND uk.contype IN ('u', 'p')
      AND cardinality(uk.conkey) = 3
      AND a1.attname = 'company_id'
      AND a2.attname = 'instance_id'
      AND a3.attname = 'id'
  ) THEN
    RAISE EXCEPTION 'meta_conversations sem UNIQUE (company_id, instance_id, id)';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.meta_scheduled_messages (
  id                      UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  series_id               UUID        NOT NULL,
  company_id              UUID        NOT NULL,
  instance_id             UUID        NOT NULL,
  conversation_id         UUID        NOT NULL,
  created_by              UUID        NOT NULL,
  runtime                 TEXT        NOT NULL,
  message_kind            TEXT        NOT NULL,
  body                    TEXT,
  media_asset_id          UUID,
  template_name           TEXT,
  template_language       TEXT,
  template_components     JSONB,
  timezone                TEXT        NOT NULL,
  scheduled_local_date    DATE        NOT NULL,
  scheduled_local_time    TIME        NOT NULL,
  scheduled_for           TIMESTAMPTZ NOT NULL,
  occurrence_at           TIMESTAMPTZ NOT NULL,
  recurring_type          TEXT        NOT NULL DEFAULT 'none',
  recurring_config        JSONB       NOT NULL DEFAULT '{}'::jsonb,
  cancel_if_lead_replies  BOOLEAN     NOT NULL DEFAULT false,
  cancel_scope            TEXT        NOT NULL DEFAULT 'next_only',
  status                  TEXT        NOT NULL DEFAULT 'pending',
  cancel_requested        BOOLEAN     NOT NULL DEFAULT false,
  claimed_at              TIMESTAMPTZ,
  sent_at                 TIMESTAMPTZ,
  graph_message_id        TEXT,
  submission_started_at   TIMESTAMPTZ,
  failure_code            TEXT,
  failure_reason          TEXT,
  history_message_id      UUID,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT msm_series_occurrence_unique
    UNIQUE (series_id, occurrence_at),
  CONSTRAINT msm_company_fk
    FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE,
  CONSTRAINT msm_instance_fk
    FOREIGN KEY (company_id, instance_id)
    REFERENCES public.meta_whatsapp_instances(company_id, id) ON DELETE CASCADE,
  CONSTRAINT msm_conversation_fk
    FOREIGN KEY (company_id, instance_id, conversation_id)
    REFERENCES public.meta_conversations(company_id, instance_id, id) ON DELETE CASCADE,
  CONSTRAINT msm_runtime_check
    CHECK (runtime IN ('dev', 'prod')),
  CONSTRAINT msm_kind_check
    CHECK (message_kind IN ('text', 'image', 'video', 'audio', 'document', 'template')),
  CONSTRAINT msm_payload_check
    CHECK (
      (
        message_kind = 'text'
        AND body IS NOT NULL
        AND char_length(btrim(body)) BETWEEN 1 AND 4096
        AND media_asset_id IS NULL
        AND template_name IS NULL
        AND template_language IS NULL
        AND template_components IS NULL
      )
      OR (
        message_kind IN ('image', 'video', 'audio', 'document')
        AND media_asset_id IS NOT NULL
        AND template_name IS NULL
        AND template_language IS NULL
        AND template_components IS NULL
        AND (body IS NULL OR char_length(body) <= 1024)
      )
      OR (
        message_kind = 'template'
        AND media_asset_id IS NULL
        AND template_name IS NOT NULL
        AND template_name ~ '^[a-z0-9_]+$'
        AND char_length(template_name) <= 512
        AND template_language IS NOT NULL
        AND template_language ~ '^[a-zA-Z0-9_]+$'
        AND char_length(template_language) BETWEEN 2 AND 16
        AND (body IS NULL OR char_length(body) <= 1024)
      )
    ),
  CONSTRAINT msm_timezone_check
    CHECK (
      char_length(btrim(timezone)) BETWEEN 1 AND 64
      AND timezone !~ '://'
      AND timezone !~ '\s'
    ),
  CONSTRAINT msm_occurrence_check
    CHECK (occurrence_at = scheduled_for),
  CONSTRAINT msm_recurring_check
    CHECK (recurring_type IN ('none', 'daily', 'weekly', 'monthly')),
  CONSTRAINT msm_cancel_scope_check
    CHECK (cancel_scope IN ('next_only', 'all_future')),
  CONSTRAINT msm_status_check
    CHECK (status IN ('pending', 'processing', 'uncertain', 'sent', 'failed', 'cancelled')),
  CONSTRAINT msm_graph_check
    CHECK (
      (
        status = 'sent'
        AND graph_message_id IS NOT NULL
        AND char_length(btrim(graph_message_id)) > 0
      )
      OR (
        status = 'processing'
        AND (graph_message_id IS NULL OR char_length(btrim(graph_message_id)) > 0)
      )
      OR (
        status NOT IN ('sent', 'processing')
        AND graph_message_id IS NULL
      )
    ),
  CONSTRAINT msm_reason_check
    CHECK (
      status NOT IN ('failed', 'uncertain')
      OR (
        failure_reason IS NOT NULL
        AND char_length(btrim(failure_reason)) BETWEEN 1 AND 300
      )
    ),
  CONSTRAINT msm_failure_code_check
    CHECK (
      failure_code IS NULL
      OR failure_code IN (
        'window_closed', 'opt_out', 'template_unavailable', 'instance_disconnected',
        'media_unavailable', 'permission_denied', 'provider_rejected',
        'delivery_unconfirmed', 'cancelled', 'contact_replied'
      )
    )
);

COMMENT ON TABLE public.meta_scheduled_messages IS
  'Fila de agendamento do chat Meta. Cada ocorrência recorrente é uma linha. '
  'runtime é definido pelo backend. Resultado incerto da Graph não volta para pending.';

COMMENT ON COLUMN public.meta_scheduled_messages.media_asset_id IS
  'Referência permanente do arquivo da empresa. URL assinada não é armazenada.';

COMMENT ON COLUMN public.meta_scheduled_messages.history_message_id IS
  'Mensagem visível em meta_messages. O envio não cria outra linha.';

CREATE INDEX IF NOT EXISTS idx_msm_claim
  ON public.meta_scheduled_messages (runtime, scheduled_for, id)
  WHERE status = 'pending' AND cancel_requested = false;

CREATE INDEX IF NOT EXISTS idx_msm_conversation
  ON public.meta_scheduled_messages (company_id, instance_id, conversation_id, status);

CREATE UNIQUE INDEX IF NOT EXISTS uq_msm_history_message
  ON public.meta_scheduled_messages (history_message_id)
  WHERE history_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.meta_scheduled_series_closures (
  company_id    UUID        NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  series_id     UUID        NOT NULL,
  runtime       TEXT        NOT NULL,
  closed_reason TEXT        NOT NULL,
  closed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, series_id, runtime),
  CONSTRAINT mssc_runtime_check CHECK (runtime IN ('dev', 'prod')),
  CONSTRAINT mssc_reason_check CHECK (closed_reason = 'contact_replied')
);

COMMENT ON TABLE public.meta_scheduled_series_closures IS
  'Série all_future encerrada pela resposta do contato. Novas ocorrências do mesmo runtime são recusadas. next_only não entra aqui.';

ALTER TABLE public.meta_scheduled_series_closures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.meta_scheduled_series_closures FROM PUBLIC;
REVOKE ALL ON TABLE public.meta_scheduled_series_closures FROM anon;
REVOKE ALL ON TABLE public.meta_scheduled_series_closures FROM authenticated;
GRANT ALL ON TABLE public.meta_scheduled_series_closures TO service_role;

CREATE OR REPLACE FUNCTION public.meta_scheduled_messages_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.series_id IS NULL THEN
    NEW.series_id := NEW.id;
  END IF;
  IF NEW.occurrence_at IS NULL THEN
    NEW.occurrence_at := NEW.scheduled_for;
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtext('msm:' || NEW.conversation_id::text));
    IF EXISTS (
      SELECT 1
      FROM public.meta_scheduled_series_closures AS closed
      WHERE closed.company_id = NEW.company_id
        AND closed.series_id = NEW.series_id
        AND closed.runtime = NEW.runtime
    ) THEN
      RAISE EXCEPTION 'serie encerrada' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.series_id := OLD.series_id;
    NEW.company_id := OLD.company_id;
    NEW.instance_id := OLD.instance_id;
    NEW.conversation_id := OLD.conversation_id;
    NEW.runtime := OLD.runtime;
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
    IF NEW.submission_started_at IS DISTINCT FROM OLD.submission_started_at
       AND (OLD.cancel_requested OR OLD.submission_started_at IS NOT NULL)
    THEN
      RAISE EXCEPTION 'submissao nao autorizada' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.history_message_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.meta_messages AS message
    WHERE message.id = NEW.history_message_id
      AND message.scheduled_message_id = NEW.id
      AND message.company_id = NEW.company_id
      AND message.instance_id = NEW.instance_id
      AND message.conversation_id = NEW.conversation_id
  ) THEN
    RAISE EXCEPTION 'historico divergente' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.meta_scheduled_messages_media_tenant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.media_asset_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.company_media_library AS media
    WHERE media.id = NEW.media_asset_id
      AND media.company_id = NEW.company_id
  ) THEN
    RAISE EXCEPTION 'midia de outra empresa' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS msm_media_tenant ON public.meta_scheduled_messages;
CREATE TRIGGER msm_media_tenant
  BEFORE INSERT OR UPDATE OF media_asset_id, company_id
  ON public.meta_scheduled_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.meta_scheduled_messages_media_tenant();

DROP TRIGGER IF EXISTS msm_guard ON public.meta_scheduled_messages;
CREATE TRIGGER msm_guard
  BEFORE INSERT OR UPDATE ON public.meta_scheduled_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.meta_scheduled_messages_guard();

DROP TRIGGER IF EXISTS msm_update_updated_at ON public.meta_scheduled_messages;
CREATE TRIGGER msm_update_updated_at
  BEFORE UPDATE ON public.meta_scheduled_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.meta_messages
  ADD COLUMN IF NOT EXISTS scheduled_message_id UUID;

ALTER TABLE public.meta_messages
  DROP CONSTRAINT IF EXISTS mm_scheduled_message_fk;

ALTER TABLE public.meta_messages
  ADD CONSTRAINT mm_scheduled_message_fk
  FOREIGN KEY (scheduled_message_id)
  REFERENCES public.meta_scheduled_messages(id)
  ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_mm_scheduled_message
  ON public.meta_messages (scheduled_message_id)
  WHERE scheduled_message_id IS NOT NULL;

COMMENT ON COLUMN public.meta_messages.scheduled_message_id IS
  'Agendamento Meta que esta linha representa no histórico. Nulo nas demais mensagens.';

CREATE OR REPLACE FUNCTION public.meta_messages_schedule_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.scheduled_message_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.meta_scheduled_messages AS schedule
    WHERE schedule.id = NEW.scheduled_message_id
      AND schedule.company_id = NEW.company_id
      AND schedule.instance_id = NEW.instance_id
      AND schedule.conversation_id = NEW.conversation_id
  ) THEN
    RAISE EXCEPTION 'agendamento fora da conversa' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mm_schedule_guard ON public.meta_messages;
CREATE TRIGGER mm_schedule_guard
  BEFORE INSERT OR UPDATE OF scheduled_message_id, company_id, instance_id, conversation_id
  ON public.meta_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.meta_messages_schedule_guard();

REVOKE ALL ON FUNCTION public.meta_messages_schedule_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.meta_messages_schedule_guard() FROM anon;
GRANT EXECUTE ON FUNCTION public.meta_messages_schedule_guard() TO authenticated;
GRANT EXECUTE ON FUNCTION public.meta_messages_schedule_guard() TO service_role;

ALTER TABLE public.meta_scheduled_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "meta_scheduled_messages_select_meta_view"
  ON public.meta_scheduled_messages;

CREATE POLICY "meta_scheduled_messages_select_meta_view"
  ON public.meta_scheduled_messages
  FOR SELECT
  TO authenticated
  USING (
    (
      EXISTS (
        SELECT 1
        FROM public.companies c
        WHERE c.id = meta_scheduled_messages.company_id
          AND c.meta_whatsapp_enabled = true
      )
    )
    AND (
      (
        EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.user_id = auth.uid()
            AND cu.company_id = meta_scheduled_messages.company_id
            AND cu.is_active = true
            AND cu.role IN ('super_admin', 'system_admin', 'admin', 'manager', 'seller')
        )
      )
      OR (
        EXISTS (
          SELECT 1
          FROM public.company_users cu
          JOIN public.partner_company_assignments pca
            ON pca.partner_user_id = cu.user_id
           AND pca.company_id = cu.company_id
           AND pca.is_active = true
          WHERE cu.user_id = auth.uid()
            AND cu.company_id = meta_scheduled_messages.company_id
            AND cu.is_active = true
            AND cu.role = 'partner'
        )
      )
      OR public.auth_user_is_parent_admin(meta_scheduled_messages.company_id)
    )
    AND EXISTS (
      SELECT 1
      FROM public.meta_conversations mc
      WHERE mc.id = meta_scheduled_messages.conversation_id
        AND mc.company_id = meta_scheduled_messages.company_id
        AND (
          NOT public.auth_chat_visibility_restricted(mc.company_id)
          OR mc.assigned_to = auth.uid()
        )
    )
  );

REVOKE ALL ON TABLE public.meta_scheduled_messages FROM PUBLIC;
REVOKE ALL ON TABLE public.meta_scheduled_messages FROM anon;
REVOKE ALL ON TABLE public.meta_scheduled_messages FROM authenticated;
GRANT SELECT ON TABLE public.meta_scheduled_messages TO authenticated;
GRANT ALL ON TABLE public.meta_scheduled_messages TO service_role;

ALTER TABLE public.meta_scheduled_messages REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'meta_scheduled_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.meta_scheduled_messages;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.claim_meta_scheduled_messages(
  p_runtime text,
  p_limit integer DEFAULT 20
) RETURNS SETOF public.meta_scheduled_messages
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF p_runtime NOT IN ('dev', 'prod') OR p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'claim rejeitado' USING ERRCODE = '22023';
  END IF;

  UPDATE public.meta_scheduled_messages AS stale
  SET status = 'uncertain',
      failure_code = 'delivery_unconfirmed',
      failure_reason = 'Não foi possível confirmar o envio. Ele não será repetido.',
      updated_at = now()
  WHERE stale.runtime = p_runtime
    AND stale.status = 'processing'
    AND stale.graph_message_id IS NULL
    AND stale.claimed_at < now() - interval '2 minutes';

  UPDATE public.meta_scheduled_messages AS known
  SET status = 'sent',
      sent_at = COALESCE(known.sent_at, now()),
      updated_at = now()
  WHERE known.runtime = p_runtime
    AND known.status = 'processing'
    AND known.graph_message_id IS NOT NULL
    AND known.claimed_at < now() - interval '2 minutes';

  RETURN QUERY
  WITH claimed AS (
    UPDATE public.meta_scheduled_messages AS row
    SET status = 'processing',
        claimed_at = now(),
        updated_at = now()
    WHERE row.id IN (
      SELECT candidate.id
      FROM public.meta_scheduled_messages AS candidate
      WHERE candidate.runtime = p_runtime
        AND candidate.status = 'pending'
        AND candidate.cancel_requested = false
        AND candidate.scheduled_for <= now()
      ORDER BY candidate.scheduled_for, candidate.id
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
    )
    RETURNING row.*
  )
  SELECT * FROM claimed;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_meta_scheduled_message(
  p_id uuid,
  p_runtime text,
  p_outcome text,
  p_graph_message_id text DEFAULT NULL,
  p_failure_code text DEFAULT NULL,
  p_failure_reason text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_graph text := NULLIF(btrim(COALESCE(p_graph_message_id, '')), '');
  v_reason text := NULLIF(btrim(COALESCE(p_failure_reason, '')), '');
BEGIN
  IF p_runtime NOT IN ('dev', 'prod')
     OR p_outcome NOT IN ('sent', 'failed', 'uncertain', 'cancelled')
  THEN
    RETURN 'rejected';
  END IF;

  IF p_outcome = 'sent' AND v_graph IS NULL THEN
    RETURN 'rejected';
  END IF;
  IF p_outcome IN ('failed', 'uncertain')
     AND (v_reason IS NULL OR char_length(v_reason) > 300 OR v_graph IS NOT NULL)
  THEN
    RETURN 'rejected';
  END IF;
  IF p_outcome = 'cancelled' AND v_graph IS NOT NULL THEN
    RETURN 'rejected';
  END IF;

  UPDATE public.meta_scheduled_messages AS row
  SET status = p_outcome,
      graph_message_id = CASE WHEN p_outcome = 'sent' THEN v_graph ELSE NULL END,
      sent_at = CASE WHEN p_outcome = 'sent' THEN now() ELSE row.sent_at END,
      failure_code = CASE WHEN p_outcome = 'sent' THEN NULL ELSE p_failure_code END,
      failure_reason = CASE WHEN p_outcome = 'sent' THEN NULL ELSE v_reason END,
      updated_at = now()
  WHERE row.id = p_id
    AND row.runtime = p_runtime
    AND (
      (
        p_outcome = 'sent'
        AND row.status IN ('processing', 'uncertain')
        AND row.submission_started_at IS NOT NULL
        AND (row.graph_message_id IS NULL OR row.graph_message_id = v_graph)
      )
      OR (
        p_outcome IN ('failed', 'uncertain')
        AND row.status = 'processing'
        AND row.graph_message_id IS NULL
      )
      OR (
        p_outcome = 'cancelled'
        AND row.status = 'processing'
        AND row.cancel_requested = true
        AND row.submission_started_at IS NULL
        AND row.graph_message_id IS NULL
      )
    )
  RETURNING row.id INTO v_id;

  IF v_id IS NULL THEN
    RETURN 'conflict';
  END IF;
  RETURN p_outcome;
EXCEPTION
  WHEN check_violation THEN
    RETURN 'rejected';
END;
$$;

CREATE OR REPLACE FUNCTION public.authorize_meta_scheduled_submission(
  p_id uuid,
  p_runtime text
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_status text;
  v_cancel boolean;
  v_started timestamptz;
BEGIN
  IF p_runtime NOT IN ('dev', 'prod') THEN
    RETURN 'rejected';
  END IF;

  UPDATE public.meta_scheduled_messages AS row
  SET submission_started_at = now(),
      updated_at = now()
  WHERE row.id = p_id
    AND row.runtime = p_runtime
    AND row.status = 'processing'
    AND row.cancel_requested = false
    AND row.graph_message_id IS NULL
    AND row.submission_started_at IS NULL
  RETURNING row.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN 'authorized';
  END IF;

  SELECT row.status, row.cancel_requested, row.submission_started_at
  INTO v_status, v_cancel, v_started
  FROM public.meta_scheduled_messages AS row
  WHERE row.id = p_id
    AND row.runtime = p_runtime;

  IF NOT FOUND THEN
    RETURN 'conflict';
  END IF;
  IF v_started IS NOT NULL THEN
    RETURN 'started';
  END IF;
  IF v_cancel OR v_status = 'cancelled' THEN
    RETURN 'blocked';
  END IF;
  RETURN 'conflict';
END;
$$;

COMMENT ON FUNCTION public.authorize_meta_scheduled_submission(uuid, text) IS
  'Autoriza a submissão à Graph uma única vez. Cancelamento anterior bloqueia. Depois da autorização, a confirmação da Graph prevalece.';

CREATE OR REPLACE FUNCTION public.revise_meta_scheduled_message(
  p_company_id uuid,
  p_id uuid,
  p_runtime text,
  p_message_kind text,
  p_body text,
  p_media_asset_id uuid,
  p_template_name text,
  p_template_language text,
  p_template_components jsonb,
  p_timezone text,
  p_scheduled_local_date date,
  p_scheduled_local_time time,
  p_scheduled_for timestamptz,
  p_recurring_type text,
  p_recurring_config jsonb,
  p_cancel_if_lead_replies boolean,
  p_cancel_scope text
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  UPDATE public.meta_scheduled_messages AS row
  SET message_kind = p_message_kind,
      body = p_body,
      media_asset_id = p_media_asset_id,
      template_name = p_template_name,
      template_language = p_template_language,
      template_components = p_template_components,
      timezone = p_timezone,
      scheduled_local_date = p_scheduled_local_date,
      scheduled_local_time = p_scheduled_local_time,
      scheduled_for = p_scheduled_for,
      occurrence_at = p_scheduled_for,
      recurring_type = p_recurring_type,
      recurring_config = COALESCE(p_recurring_config, '{}'::jsonb),
      cancel_if_lead_replies = COALESCE(p_cancel_if_lead_replies, false),
      cancel_scope = COALESCE(p_cancel_scope, 'next_only'),
      updated_at = now()
  WHERE row.id = p_id
    AND row.company_id = p_company_id
    AND row.runtime = p_runtime
    AND row.status = 'pending'
    AND row.cancel_requested = false
  RETURNING row.id INTO v_id;

  IF v_id IS NULL THEN
    RETURN 'conflict';
  END IF;
  RETURN 'revised';
EXCEPTION
  WHEN check_violation OR unique_violation THEN
    RETURN 'rejected';
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_meta_scheduled_message(
  p_company_id uuid,
  p_id uuid,
  p_runtime text,
  p_reason text DEFAULT 'Agendamento cancelado.'
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_reason text := COALESCE(NULLIF(btrim(p_reason), ''), 'Agendamento cancelado.');
BEGIN
  IF p_runtime NOT IN ('dev', 'prod') OR char_length(v_reason) > 300 THEN
    RETURN 'rejected';
  END IF;

  UPDATE public.meta_scheduled_messages AS row
  SET status = 'cancelled',
      failure_code = 'cancelled',
      failure_reason = v_reason,
      updated_at = now()
  WHERE row.id = p_id
    AND row.company_id = p_company_id
    AND row.runtime = p_runtime
    AND row.status = 'pending'
  RETURNING row.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN 'cancelled';
  END IF;

  UPDATE public.meta_scheduled_messages AS row
  SET cancel_requested = true,
      failure_reason = v_reason,
      updated_at = now()
  WHERE row.id = p_id
    AND row.company_id = p_company_id
    AND row.runtime = p_runtime
    AND row.status = 'processing'
    AND row.graph_message_id IS NULL
  RETURNING row.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN 'cancel_requested';
  END IF;
  RETURN 'conflict';
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_meta_scheduled_on_reply(
  p_company_id uuid,
  p_instance_id uuid,
  p_conversation_id uuid,
  p_runtime text
) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
  v_step integer := 0;
BEGIN
  IF p_runtime NOT IN ('dev', 'prod') THEN
    RAISE EXCEPTION 'runtime rejeitado' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('msm:' || p_conversation_id::text));

  WITH next_only AS (
    SELECT DISTINCT ON (series_id) id
    FROM public.meta_scheduled_messages
    WHERE company_id = p_company_id
      AND instance_id = p_instance_id
      AND conversation_id = p_conversation_id
      AND runtime = p_runtime
      AND cancel_if_lead_replies = true
      AND cancel_scope = 'next_only'
      AND status = 'pending'
    ORDER BY series_id, scheduled_for, id
  )
  UPDATE public.meta_scheduled_messages AS row
  SET status = 'cancelled',
      failure_code = 'contact_replied',
      failure_reason = 'Cancelado porque o contato respondeu.',
      updated_at = now()
  WHERE row.id IN (SELECT id FROM next_only);
  GET DIAGNOSTICS v_step = ROW_COUNT;
  v_count := v_count + v_step;

  UPDATE public.meta_scheduled_messages AS row
  SET status = 'cancelled',
      failure_code = 'contact_replied',
      failure_reason = 'Cancelado porque o contato respondeu.',
      updated_at = now()
  WHERE row.company_id = p_company_id
    AND row.instance_id = p_instance_id
    AND row.conversation_id = p_conversation_id
    AND row.runtime = p_runtime
    AND row.cancel_if_lead_replies = true
    AND row.cancel_scope = 'all_future'
    AND row.status = 'pending';
  GET DIAGNOSTICS v_step = ROW_COUNT;
  v_count := v_count + v_step;

  UPDATE public.meta_scheduled_messages AS row
  SET cancel_requested = true,
      failure_code = 'contact_replied',
      failure_reason = 'Cancelado porque o contato respondeu.',
      updated_at = now()
  WHERE row.company_id = p_company_id
    AND row.instance_id = p_instance_id
    AND row.conversation_id = p_conversation_id
    AND row.runtime = p_runtime
    AND row.cancel_if_lead_replies = true
    AND row.status = 'processing'
    AND row.graph_message_id IS NULL;
  GET DIAGNOSTICS v_step = ROW_COUNT;
  v_count := v_count + v_step;

  INSERT INTO public.meta_scheduled_series_closures (company_id, series_id, runtime, closed_reason)
  SELECT DISTINCT row.company_id, row.series_id, row.runtime, 'contact_replied'
  FROM public.meta_scheduled_messages AS row
  WHERE row.company_id = p_company_id
    AND row.instance_id = p_instance_id
    AND row.conversation_id = p_conversation_id
    AND row.runtime = p_runtime
    AND row.cancel_if_lead_replies = true
    AND row.cancel_scope = 'all_future'
  ON CONFLICT (company_id, series_id, runtime) DO NOTHING;

  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.cancel_meta_scheduled_on_reply(uuid, uuid, uuid, text) IS
  'Cancela somente o runtime informado. O webhook real é exclusivo de PROD e deve passar prod, sem atingir agendamentos dev.';

COMMENT ON FUNCTION public.claim_meta_scheduled_messages(text, integer) IS
  'Reclama pendências do runtime informado. Processamento sem confirmação vira incerto e não é reenviado.';

REVOKE ALL ON FUNCTION public.claim_meta_scheduled_messages(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_meta_scheduled_messages(text, integer) FROM anon;
REVOKE ALL ON FUNCTION public.claim_meta_scheduled_messages(text, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.claim_meta_scheduled_messages(text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.settle_meta_scheduled_message(uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.settle_meta_scheduled_message(uuid, text, text, text, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.settle_meta_scheduled_message(uuid, text, text, text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.settle_meta_scheduled_message(uuid, text, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.authorize_meta_scheduled_submission(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.authorize_meta_scheduled_submission(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.authorize_meta_scheduled_submission(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_meta_scheduled_submission(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.revise_meta_scheduled_message(uuid, uuid, text, text, text, uuid, text, text, jsonb, text, date, time, timestamptz, text, jsonb, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revise_meta_scheduled_message(uuid, uuid, text, text, text, uuid, text, text, jsonb, text, date, time, timestamptz, text, jsonb, boolean, text) FROM anon;
REVOKE ALL ON FUNCTION public.revise_meta_scheduled_message(uuid, uuid, text, text, text, uuid, text, text, jsonb, text, date, time, timestamptz, text, jsonb, boolean, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.revise_meta_scheduled_message(uuid, uuid, text, text, text, uuid, text, text, jsonb, text, date, time, timestamptz, text, jsonb, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_meta_scheduled_message(uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_meta_scheduled_message(uuid, uuid, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.cancel_meta_scheduled_message(uuid, uuid, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_meta_scheduled_message(uuid, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_meta_scheduled_on_reply(uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_meta_scheduled_on_reply(uuid, uuid, uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.cancel_meta_scheduled_on_reply(uuid, uuid, uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_meta_scheduled_on_reply(uuid, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.meta_scheduled_messages_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.meta_scheduled_messages_guard() FROM anon;
REVOKE ALL ON FUNCTION public.meta_scheduled_messages_guard() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.meta_scheduled_messages_guard() TO service_role;

REVOKE ALL ON FUNCTION public.meta_scheduled_messages_media_tenant() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.meta_scheduled_messages_media_tenant() FROM anon;
REVOKE ALL ON FUNCTION public.meta_scheduled_messages_media_tenant() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.meta_scheduled_messages_media_tenant() TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'meta_scheduled_messages'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'meta_scheduled_messages sem RLS';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'meta_scheduled_messages'
      AND cmd <> 'SELECT'
  ) THEN
    RAISE EXCEPTION 'meta_scheduled_messages com policy de escrita';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'claim_meta_scheduled_messages',
        'settle_meta_scheduled_message',
        'authorize_meta_scheduled_submission',
        'revise_meta_scheduled_message',
        'cancel_meta_scheduled_message',
        'cancel_meta_scheduled_on_reply'
      )
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC executa funcao de agendamento Meta';
  END IF;
END $$;
