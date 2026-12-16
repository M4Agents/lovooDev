-- S1.3 — o broadcast privado passa a ser só um sinal.
-- O nome, o status, o horário e os identificadores saem do payload.
-- A leitura posterior usa a mesma autorização do canal, inclusive para seller.
-- Não altera a policy SELECT de whatsapp_life_instances.
-- Não publica a tabela no Realtime e não relê o provedor.
-- Preparada localmente. Não aplicar neste arquivo sem aprovação explícita.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE OR REPLACE FUNCTION public.broadcast_whatsapp_instance_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $broadcast$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RETURN NEW;
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.provider_type IS DISTINCT FROM 'uazapi' OR NEW.deleted_at IS NOT NULL OR NEW.status IS NULL THEN
    RETURN NEW;
  END IF;

  BEGIN
    PERFORM realtime.send(
      pg_catalog.jsonb_build_object('signal', 1),
      'instance_status',
      'wi-status:' || NEW.company_id::text || ':' || NEW.id::text,
      true
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'whatsapp_instance_status_broadcast_failed';
  END;

  RETURN NEW;
END;
$broadcast$;

REVOKE ALL ON FUNCTION public.broadcast_whatsapp_instance_status() FROM PUBLIC;

DO $broadcast_privileges$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.broadcast_whatsapp_instance_status() FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$broadcast_privileges$;

CREATE OR REPLACE FUNCTION public.read_whatsapp_instance_status_signal(
  p_company_id uuid,
  p_instance_id uuid
)
RETURNS TABLE (
  status text,
  connected_at timestamp,
  instance_name text,
  version text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $read$
BEGIN
  IF NOT public.auth_user_can_receive_whatsapp_instance_status(p_company_id, p_instance_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    i.status::text,
    i.connected_at,
    i.instance_name::text,
    pg_catalog.to_char(i.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  FROM public.whatsapp_life_instances i
  WHERE i.id = p_instance_id
    AND i.company_id = p_company_id
    AND i.deleted_at IS NULL
    AND i.provider_type = 'uazapi'
    AND i.status IS NOT NULL;
END;
$read$;

REVOKE ALL ON FUNCTION public.read_whatsapp_instance_status_signal(uuid, uuid) FROM PUBLIC;

DO $read_privileges$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.read_whatsapp_instance_status_signal(uuid, uuid) FROM %I',
        role_name
      );
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.read_whatsapp_instance_status_signal(uuid, uuid) TO authenticated;
  END IF;
END;
$read_privileges$;
