-- Operações de imagem, vídeo e documento outbound da API Oficial.
-- service_role only. Não altera o bucket meta-chat-media nem as policies de storage.
-- Não publica Realtime. A mensagem visível continua em meta_messages.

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
);

CREATE UNIQUE INDEX momo_instance_wamid_unique
  ON public.meta_outbound_media_operations (instance_id, wamid)
  WHERE wamid IS NOT NULL;

CREATE INDEX momo_company_created_at
  ON public.meta_outbound_media_operations (company_id, created_at DESC);

CREATE INDEX momo_abandon_candidates
  ON public.meta_outbound_media_operations (created_at)
  WHERE status IN ('upload_authorized', 'uploaded');

CREATE TRIGGER momo_update_updated_at
  BEFORE UPDATE ON public.meta_outbound_media_operations
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.meta_outbound_media_operations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.meta_outbound_media_operations FROM PUBLIC;
REVOKE ALL ON TABLE public.meta_outbound_media_operations FROM anon;
REVOKE ALL ON TABLE public.meta_outbound_media_operations FROM authenticated;
GRANT ALL ON TABLE public.meta_outbound_media_operations TO service_role;

COMMENT ON TABLE public.meta_outbound_media_operations IS
'Idempotência de imagem, vídeo e documento outbound Meta. '
'UNIQUE (company_id, operation_id) e UNIQUE (company_id, object_key). '
'Claim somente uploaded → graph_in_flight. unknown e abandoned não reenviam à Graph. '
'service_role-only. Não altera a policy do bucket meta-chat-media.';
