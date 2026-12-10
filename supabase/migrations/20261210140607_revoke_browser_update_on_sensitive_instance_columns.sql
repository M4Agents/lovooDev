-- SEC-02.6 — o navegador deixa de gravar colunas sensíveis de whatsapp_life_instances.
-- Não usar db push. A RLS não substitui o privilégio de coluna.
-- Permanece o UPDATE autenticado de available_to_all, usado pelo toggle da tela,
-- e de updated_at, porque o gatilho de atualização é INVOKER.
-- Não revoga a leitura de qr_code. Não altera service_role nem postgres.

DO $sec026_update$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  IF NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'status', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'updated_at', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'status', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.whatsapp_life_instances', 'UPDATE')
  THEN
    RAISE EXCEPTION 'SEC-02.6 precheck: privilegio inicial divergente';
  END IF;

  REVOKE UPDATE (
    id,
    company_id,
    instance_name,
    phone_number,
    profile_name,
    profile_picture_url,
    status,
    provider_type,
    provider_instance_id,
    provider_token,
    qr_code,
    qr_expires_at,
    connected_at,
    last_activity_at,
    created_at,
    deleted_at,
    restriction_key,
    restriction_since,
    restriction_checked_at,
    restriction_payload,
    assigned_user_id,
    default_funnel_id,
    default_stage_id,
    lead_funnel_override_enabled
  ) ON TABLE public.whatsapp_life_instances FROM PUBLIC, anon, authenticated;

  IF has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'status', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'company_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_instance_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'phone_number', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'assigned_user_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'restriction_key', 'UPDATE')
     OR has_column_privilege('anon', 'public.whatsapp_life_instances', 'status', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'available_to_all', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'updated_at', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'qr_code', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_life_instances', 'status', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'status', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'provider_token', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.whatsapp_life_instances', 'qr_code', 'UPDATE')
  THEN
    RAISE EXCEPTION 'SEC-02.6 postcheck: privilegio resultante divergente';
  END IF;
END
$sec026_update$;
