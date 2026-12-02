-- Não remove o bucket, os objetos nem a policy restritiva.
-- Não republica mídia no bucket público.
-- A mídia nova continua legível pelo assinador publicado.

UPDATE storage.buckets
SET public = false
WHERE id = 'meta-chat-media';
