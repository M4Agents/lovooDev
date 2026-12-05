-- NÃO APLICAR sem autorização.
-- Remove somente o agendamento Meta. Não mexe na fila da Uazapi.

DROP FUNCTION IF EXISTS public.claim_meta_scheduled_messages(text, integer);
DROP FUNCTION IF EXISTS public.settle_meta_scheduled_message(uuid, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.authorize_meta_scheduled_submission(uuid, text);
DROP FUNCTION IF EXISTS public.revise_meta_scheduled_message(uuid, uuid, text, text, text, uuid, text, text, jsonb, text, date, time, timestamptz, text, jsonb, boolean, text);
DROP FUNCTION IF EXISTS public.cancel_meta_scheduled_message(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.cancel_meta_scheduled_on_reply(uuid, uuid, uuid, text);

DROP TRIGGER IF EXISTS mm_schedule_guard ON public.meta_messages;
DROP FUNCTION IF EXISTS public.meta_messages_schedule_guard();

ALTER TABLE public.meta_messages
  DROP CONSTRAINT IF EXISTS mm_scheduled_message_fk;

DROP INDEX IF EXISTS public.uq_mm_scheduled_message;

ALTER TABLE public.meta_messages
  DROP COLUMN IF EXISTS scheduled_message_id;

DROP TRIGGER IF EXISTS msm_guard ON public.meta_scheduled_messages;
DROP TRIGGER IF EXISTS msm_media_tenant ON public.meta_scheduled_messages;
DROP TRIGGER IF EXISTS msm_update_updated_at ON public.meta_scheduled_messages;
DROP FUNCTION IF EXISTS public.meta_scheduled_messages_guard();
DROP FUNCTION IF EXISTS public.meta_scheduled_messages_media_tenant();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'meta_scheduled_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.meta_scheduled_messages;
  END IF;
END $$;

DROP TABLE IF EXISTS public.meta_scheduled_messages;
DROP TABLE IF EXISTS public.meta_scheduled_series_closures;
