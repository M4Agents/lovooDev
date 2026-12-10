-- SEC-02.6 — leitura direta de qr_code pelo navegador.
-- Não aplicar junto com as migrations 140000–140200.
-- O banco é compartilhado. DEV e PROD precisam estar publicados sem selecionar
-- qr_code, e o canal instance-status precisa continuar recebendo UPDATE,
-- antes deste REVOKE. A RPC get_whatsapp_life_qrcode_rpc e o service_role
-- continuam lendo a coluna. O modal permanece em /api/uazapi/qr-session.

DO $sec026_qr$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  IF NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'status', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR has_column_privilege('anon', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
  THEN
    RAISE EXCEPTION 'SEC-02.6 precheck: leitura de qr_code divergente';
  END IF;

  REVOKE SELECT (qr_code) ON TABLE public.whatsapp_life_instances FROM PUBLIC, anon, authenticated;

  IF has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR has_column_privilege('anon', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'status', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'qr_code', 'UPDATE')
  THEN
    RAISE EXCEPTION 'SEC-02.6 postcheck: leitura de qr_code divergente';
  END IF;
END
$sec026_qr$;
