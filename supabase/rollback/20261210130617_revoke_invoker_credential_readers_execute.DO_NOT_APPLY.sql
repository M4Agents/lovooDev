-- Contingência da SEC-02.5 INVOKER. Não aplicar sem autorização específica.

DO $sec025_invoker_rb$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT signature
    FROM (VALUES
      ('public.auto_configure_instance_webhook(uuid)'),
      ('public.configure_webhook_automatically(uuid)'),
      ('public.configure_webhook_automatically_backup_20260303()'),
      ('public.test_uazapi_endpoints(uuid, uuid)')
    ) AS expected(signature)
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', r.signature);
  END LOOP;
END
$sec025_invoker_rb$;
