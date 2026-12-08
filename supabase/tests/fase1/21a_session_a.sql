-- Cenario A, sessao A. Nome valido, transacao aberta, depois COMMIT.

\ir 00_guard.sql

SET statement_timeout = '30s';
BEGIN;
UPDATE public.chat_conversations
   SET contact_name = 'Helena Costa'
 WHERE id = 'aaaaaaaa-0000-4000-8000-000000009121';
SELECT pg_backend_pid()::text || '|HOLDING_A';
SELECT pg_sleep(8);
COMMIT;
