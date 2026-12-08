-- Trigger homonima fora de public.chat_conversations.
-- A migration real deve falhar sem recriar nada.

\ir 00_guard.sql

CREATE TABLE public.fase1_trigger_probe (
  id integer,
  contact_name text
);

CREATE TRIGGER trg_sync_lead_name_from_conversation
AFTER UPDATE OF contact_name ON public.fase1_trigger_probe
FOR EACH ROW
EXECUTE FUNCTION public.sync_lead_name_from_conversation();
