-- SEC-02.5 — leitura e escrita de provider_token pelo navegador.
-- Pronta para a próxima autorização. Não aplicar nesta rodada. Não usar db push.
-- O SELECT de tabela cobre todas as colunas. A allowlist devolve ao membro
-- autenticado as colunas já usadas pela interface, sem provider_token.
-- qr_code continua legível por authenticated porque a tela de instâncias o seleciona.
-- INSERT e UPDATE de qr_code e provider_token saem de anon e authenticated.
-- service_role, postgres, RLS e as demais colunas graváveis permanecem.

DO $sec025_columns$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  IF NOT has_table_privilege('authenticated', 'public.whatsapp_life_instances', 'SELECT')
     OR NOT has_table_privilege('anon', 'public.whatsapp_life_instances', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
  THEN
    RAISE EXCEPTION 'SEC-02.5 precheck: privilegio inicial divergente';
  END IF;

  REVOKE SELECT (provider_token) ON TABLE public.whatsapp_life_instances FROM PUBLIC, anon, authenticated;
  REVOKE SELECT ON TABLE public.whatsapp_life_instances FROM PUBLIC, anon, authenticated;

  GRANT SELECT (
    id,
    company_id,
    instance_name,
    phone_number,
    profile_name,
    profile_picture_url,
    status,
    provider_type,
    provider_instance_id,
    qr_code,
    qr_expires_at,
    connected_at,
    last_activity_at,
    created_at,
    updated_at,
    deleted_at,
    restriction_key,
    restriction_since,
    restriction_checked_at,
    restriction_payload,
    assigned_user_id,
    available_to_all,
    default_funnel_id,
    default_stage_id,
    lead_funnel_override_enabled
  ) ON TABLE public.whatsapp_life_instances TO authenticated;

  REVOKE INSERT (provider_token), UPDATE (provider_token) ON TABLE public.whatsapp_life_instances FROM PUBLIC, anon, authenticated;
  REVOKE INSERT (qr_code), UPDATE (qr_code) ON TABLE public.whatsapp_life_instances FROM PUBLIC, anon, authenticated;

  IF has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'INSERT')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR has_column_privilege('anon', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR has_column_privilege('anon', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'INSERT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'status', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'qr_code', 'UPDATE')
  THEN
    RAISE EXCEPTION 'SEC-02.5 postcheck: privilegio resultante divergente';
  END IF;
END
$sec025_columns$;
