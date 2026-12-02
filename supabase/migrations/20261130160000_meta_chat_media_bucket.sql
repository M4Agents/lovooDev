-- Bucket privado da imagem, vídeo e documento de conversa Meta.
-- Não altera policies dos demais buckets.
-- Áudio permanece no S3 e não entra neste bucket.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'meta-chat-media',
  'meta-chat-media',
  false,
  31457280,
  ARRAY['image/jpeg', 'image/png', 'video/mp4', 'video/3gpp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types
WHERE storage.buckets.id = 'meta-chat-media';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'meta_chat_media_no_direct_access'
  ) THEN
    CREATE POLICY meta_chat_media_no_direct_access
      ON storage.objects
      AS RESTRICTIVE
      FOR ALL
      TO public
      USING (bucket_id <> 'meta-chat-media')
      WITH CHECK (bucket_id <> 'meta-chat-media');
  END IF;
END $$;
