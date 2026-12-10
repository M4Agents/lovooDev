-- SEC-02.3B contingência manual.
-- NÃO APLICAR sem autorização específica.
-- Este arquivo fica fora de supabase/migrations de propósito.
-- Não reabre a exposição como parte de um rollback automático de código.
--
-- Restaura somente os EXECUTE removidos de PUBLIC, anon e authenticated.
-- Não altera o corpo da função, owner, search_path, RLS nem memberships.

GRANT EXECUTE ON FUNCTION public.update_whatsapp_life_instance_status(uuid, text, text, text, text, text, text, text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_whatsapp_life_instance_status(uuid, text, text, text, text, text, text, text) TO anon;
GRANT EXECUTE ON FUNCTION public.update_whatsapp_life_instance_status(uuid, text, text, text, text, text, text, text) TO authenticated;
