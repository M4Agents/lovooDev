-- SEC-02.3A contingência manual.
-- NÃO APLICAR sem autorização específica.
-- Este arquivo fica fora de supabase/migrations de propósito.
-- Não reabre a exposição como parte de um rollback automático de código.
--
-- Restaura somente os EXECUTE removidos de PUBLIC, anon e authenticated.
-- Não altera o corpo da função, owner, search_path, RLS nem memberships.

GRANT EXECUTE ON FUNCTION public.prepare_message_for_sending(uuid, uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_message_for_sending(uuid, uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.prepare_message_for_sending(uuid, uuid) TO authenticated;
