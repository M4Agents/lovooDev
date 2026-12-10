-- Contingência da SEC-02.6 de colunas. Não aplicar sem autorização específica.
-- Devolve ao authenticated o UPDATE das colunas revogadas. Não devolve provider_token
-- nem qr_code para anon, e não restaura a leitura de provider_token.

DO $sec026_update_rb$
BEGIN
  GRANT UPDATE (
    id,
    company_id,
    instance_name,
    phone_number,
    profile_name,
    profile_picture_url,
    status,
    provider_type,
    provider_instance_id,
    qr_expires_at,
    connected_at,
    last_activity_at,
    created_at,
    deleted_at,
    restriction_key,
    restriction_since,
    restriction_checked_at,
    restriction_payload,
    assigned_user_id
  ) ON TABLE public.whatsapp_life_instances TO authenticated;
END
$sec026_update_rb$;
