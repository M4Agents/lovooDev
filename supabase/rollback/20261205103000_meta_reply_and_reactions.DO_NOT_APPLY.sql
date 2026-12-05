-- Rollback manual. Não aplicar junto com a migration.
-- Remove a função, a publicação, a tabela e a coluna de citação.
-- Não apaga meta_messages nem conversas.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'meta_message_reactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.meta_message_reactions;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.apply_meta_message_reaction(
  uuid, uuid, uuid, text, text, text, timestamptz, text
);

DROP TABLE IF EXISTS public.meta_message_reactions;

DROP INDEX IF EXISTS public.idx_mm_reply_to_wamid;

ALTER TABLE public.meta_messages
  DROP CONSTRAINT IF EXISTS mm_reply_to_wamid_check;

ALTER TABLE public.meta_messages
  DROP COLUMN IF EXISTS reply_to_wamid;
