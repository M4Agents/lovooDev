-- DO_NOT_APPLY
-- Contingência manual da restrição de EXECUTE de get_whatsapp_life_qrcode_rpc.
-- Fica fora de supabase/migrations. Não executa sozinha.
-- Restaura somente PUBLIC e anon. Não altera o corpo da função.

GRANT EXECUTE ON FUNCTION public.get_whatsapp_life_qrcode_rpc(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_whatsapp_life_qrcode_rpc(uuid) TO anon;
