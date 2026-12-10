-- Contingência da SEC-02.6 interna. Não aplicar sem autorização específica.

DO $sec026_unused_rb$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT signature
    FROM (VALUES
      ('public.test_uazapi_instance_connect(text, integer)'),
      ('public.sync_instance_profile_data_backup_20260303(uuid, uuid)'),
      ('public.delete_whatsapp_instance_backup_20260303(uuid, uuid)')
    ) AS expected(signature)
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC, anon, authenticated', r.signature);
  END LOOP;
END
$sec026_unused_rb$;
