-- S1.3 — broadcast privado de mudança real de status Uazapi.
-- Não publica whatsapp_life_instances nem whatsapp_instance_sync_state.
-- Não grava token, telefone, hash, lock_token nem corpo do provedor.
-- Arquivo local. Não aplicar no banco compartilhado nesta entrega.
-- A migration inteira precisa correr numa transação.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE OR REPLACE FUNCTION public.auth_user_can_receive_whatsapp_instance_status(
  p_company_id uuid,
  p_instance_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $receive$
DECLARE
  v_roles text[];
  v_role text;
BEGIN
  IF p_company_id IS NULL OR p_instance_id IS NULL OR auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  SELECT pg_catalog.array_agg(cu.role)
    INTO v_roles
  FROM public.company_users cu
  WHERE cu.user_id = auth.uid()
    AND cu.company_id = p_company_id
    AND cu.is_active IS TRUE;

  IF v_roles IS NOT NULL AND pg_catalog.cardinality(v_roles) > 1 THEN
    RETURN false;
  END IF;

  IF public.auth_user_is_parent_admin(p_company_id) THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.whatsapp_life_instances i
      WHERE i.id = p_instance_id
        AND i.company_id = p_company_id
        AND i.deleted_at IS NULL
    );
  END IF;

  IF v_roles IS NULL OR pg_catalog.cardinality(v_roles) <> 1 THEN
    RETURN false;
  END IF;

  v_role := v_roles[1];
  IF v_role NOT IN ('admin', 'manager', 'seller', 'super_admin', 'system_admin') THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.whatsapp_life_instances i
    WHERE i.id = p_instance_id
      AND i.company_id = p_company_id
      AND i.deleted_at IS NULL
      AND (
        v_role <> 'seller'
        OR i.assigned_user_id = auth.uid()
        OR i.available_to_all IS TRUE
      )
  );
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$receive$;

CREATE OR REPLACE FUNCTION public.whatsapp_instance_status_topic_allowed(p_topic text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $topic$
DECLARE
  v_company text;
  v_instance text;
BEGIN
  IF p_topic IS NULL OR p_topic !~ '^wi-status:[0-9a-fA-F-]{36}:[0-9a-fA-F-]{36}$' THEN
    RETURN false;
  END IF;
  v_company := pg_catalog.split_part(p_topic, ':', 2);
  v_instance := pg_catalog.split_part(p_topic, ':', 3);
  IF v_company !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR v_instance !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  RETURN public.auth_user_can_receive_whatsapp_instance_status(v_company::uuid, v_instance::uuid);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$topic$;

REVOKE ALL ON FUNCTION public.auth_user_can_receive_whatsapp_instance_status(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.whatsapp_instance_status_topic_allowed(text) FROM PUBLIC;

DO $privileges$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.auth_user_can_receive_whatsapp_instance_status(uuid, uuid) FROM %I',
        role_name
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.whatsapp_instance_status_topic_allowed(text) FROM %I',
        role_name
      );
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.auth_user_can_receive_whatsapp_instance_status(uuid, uuid) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.whatsapp_instance_status_topic_allowed(text) TO authenticated;
  END IF;
END;
$privileges$;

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
      pg_catalog.jsonb_build_object(
        'instanceId', NEW.id,
        'companyId', NEW.company_id,
        'status', NEW.status,
        'connectedAt', NEW.connected_at,
        'instanceName', NEW.instance_name,
        'version', pg_catalog.to_char(NEW.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ),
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

DROP TRIGGER IF EXISTS whatsapp_life_instances_status_broadcast ON public.whatsapp_life_instances;

CREATE TRIGGER whatsapp_life_instances_status_broadcast
AFTER UPDATE OF status ON public.whatsapp_life_instances
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.broadcast_whatsapp_instance_status();

DROP POLICY IF EXISTS whatsapp_instance_status_broadcast_receive ON realtime.messages;

CREATE POLICY whatsapp_instance_status_broadcast_receive
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  realtime.messages.extension = 'broadcast'
  AND realtime.messages.private IS TRUE
  AND realtime.messages.topic = realtime.topic()
  AND public.whatsapp_instance_status_topic_allowed(realtime.topic())
);
