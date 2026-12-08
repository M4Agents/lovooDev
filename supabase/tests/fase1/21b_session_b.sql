-- Cenario B, sessao B. Nome valido depois do placeholder.

\ir 00_guard.sql

SET statement_timeout = '30s';
BEGIN;
SET LOCAL lock_timeout = '20s';
SELECT pg_backend_pid()::text || '|BSTART_B';
UPDATE public.chat_conversations
   SET contact_name = 'Helena B'
 WHERE id = 'aaaaaaaa-0000-4000-8000-000000009122';
COMMIT;
