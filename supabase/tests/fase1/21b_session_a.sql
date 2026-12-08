-- Cenario B, sessao A. Placeholder, transacao aberta, depois COMMIT.
-- O lead 9122 ja esta com nome ".". A condicao original permite que a
-- sessao B, depois do COMMIT, copie um nome valido. Isso nao e alterado.

\ir 00_guard.sql

SET statement_timeout = '30s';
BEGIN;
UPDATE public.chat_conversations
   SET contact_name = '.'
 WHERE id = 'aaaaaaaa-0000-4000-8000-000000009122';
SELECT pg_backend_pid()::text || '|HOLDING_B';
SELECT pg_sleep(8);
COMMIT;
