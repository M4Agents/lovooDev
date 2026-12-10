-- Contingência da leitura de qr_code. Não aplicar sem autorização específica.

DO $sec026_qr_rb$
BEGIN
  GRANT SELECT (qr_code) ON TABLE public.whatsapp_life_instances TO authenticated;
END
$sec026_qr_rb$;
