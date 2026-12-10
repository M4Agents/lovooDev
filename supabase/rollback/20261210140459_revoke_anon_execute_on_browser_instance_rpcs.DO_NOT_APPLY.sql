-- Contingência da SEC-02.6. Não aplicar sem autorização específica.
-- Devolve EXECUTE anônimo e de PUBLIC. Não mexe em authenticated.

DO $sec026_browser_rb$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT signature
    FROM (VALUES
      ('public.check_whatsapp_life_plan_limit(uuid)'),
      ('public.confirm_whatsapp_connection(text, uuid, text, text, text)'),
      ('public.check_whatsapp_connection_status(text)'),
      ('public.sync_instances_with_uazapi(uuid)'),
      ('public.delete_whatsapp_instance(uuid, uuid)'),
      ('public.update_instance_name(uuid, uuid, text)'),
      ('public.sync_instance_profile_data(uuid, uuid)'),
      ('public.sync_all_instances_status(uuid)'),
      ('public.restore_whatsapp_instance(uuid, uuid)'),
      ('public.migrate_conversation_to_instance(uuid, uuid, uuid, uuid, text)'),
      ('public.get_deleted_instances(uuid)'),
      ('public.change_conversation_instance(uuid, uuid, uuid, boolean)'),
      ('public.update_instance_assigned_user(uuid, uuid, uuid)')
    ) AS expected(signature)
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC, anon', r.signature);
  END LOOP;
END
$sec026_browser_rb$;
