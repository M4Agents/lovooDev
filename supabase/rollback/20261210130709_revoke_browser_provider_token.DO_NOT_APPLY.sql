-- Contingência da proteção de provider_token. Não aplicar sem autorização específica.
-- Restaura o SELECT de tabela para anon e authenticated e a escrita das duas colunas.

DO $sec025_columns_rb$
BEGIN
  GRANT SELECT ON TABLE public.whatsapp_life_instances TO anon, authenticated;
  GRANT INSERT (provider_token), UPDATE (provider_token) ON TABLE public.whatsapp_life_instances TO authenticated;
  GRANT INSERT (qr_code), UPDATE (qr_code) ON TABLE public.whatsapp_life_instances TO authenticated;
END
$sec025_columns_rb$;
