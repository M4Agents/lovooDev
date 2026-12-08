-- Cenario A, sessao B. Espera o bloqueio e depois grava ".".

\ir 00_guard.sql

SET statement_timeout = '30s';
BEGIN;
SET LOCAL lock_timeout = '20s';
SELECT pg_backend_pid()::text || '|BSTART_A';
UPDATE public.chat_conversations
   SET contact_name = '.'
 WHERE id = 'aaaaaaaa-0000-4000-8000-000000009121';
COMMIT;
