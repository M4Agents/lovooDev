-- Instala a trigger compativel depois que o arquivo real de rollback
-- criou a funcao historica. Nao cria a funcao.

\ir 00_guard.sql

CREATE TRIGGER trg_sync_lead_name_from_conversation
AFTER UPDATE OF contact_name ON public.chat_conversations
FOR EACH ROW
EXECUTE FUNCTION public.sync_lead_name_from_conversation();

GRANT EXECUTE ON FUNCTION public.sync_lead_name_from_conversation()
  TO PUBLIC, anon, authenticated, service_role;
