-- S1.2-A — estado operacional da sincronização de status Uazapi.
-- Aditiva. Não grava token, telefone, mensagem nem corpo do provedor.
-- A impressão do token existe só enquanto a reserva está aberta e é apagada
-- ao concluí-la. A tabela não entra no Realtime.
-- Não aplicar no banco compartilhado sem autorização própria.
-- lock_timeout limita a espera por whatsapp_life_instances. A migration
-- inteira precisa correr numa transação: qualquer erro desfaz a tabela.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.whatsapp_instance_sync_state (
  instance_id uuid PRIMARY KEY REFERENCES public.whatsapp_life_instances(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  next_check_at timestamptz NOT NULL,
  locked_until timestamptz,
  lock_token uuid,
  failure_count integer NOT NULL DEFAULT 0,
  last_error_code text,
  reserved_status text,
  reserved_token_hash text,
  reserved_updated_at timestamp,
  CONSTRAINT whatsapp_instance_sync_state_failure_count_check CHECK (failure_count >= 0),
  CONSTRAINT whatsapp_instance_sync_state_error_code_check CHECK (
    last_error_code IS NULL OR char_length(last_error_code) <= 32
  )
);

CREATE INDEX idx_whatsapp_instance_sync_state_due
  ON public.whatsapp_instance_sync_state (next_check_at, company_id, instance_id);

ALTER TABLE public.whatsapp_instance_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_instance_sync_state FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_instance_sync_state FROM PUBLIC;

INSERT INTO public.whatsapp_instance_sync_state (instance_id, company_id, next_check_at)
SELECT i.id, i.company_id, pg_catalog.clock_timestamp()
FROM public.whatsapp_life_instances i
WHERE i.deleted_at IS NULL
ON CONFLICT (instance_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.sync_whatsapp_instance_state_from_instance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $sync_state$
BEGIN
  -- A operação de origem já bloqueou whatsapp_life_instances.
  -- Esta função só bloqueia whatsapp_instance_sync_state depois disso.
  IF TG_OP IS NULL THEN
    RAISE EXCEPTION 'sync_whatsapp_instance_state_from_instance is trigger only';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.deleted_at IS NULL THEN
      INSERT INTO public.whatsapp_instance_sync_state (instance_id, company_id, next_check_at)
      VALUES (NEW.id, NEW.company_id, pg_catalog.clock_timestamp())
      ON CONFLICT (instance_id) DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    INSERT INTO public.whatsapp_instance_sync_state (
      instance_id, company_id, next_check_at, lock_token, locked_until,
      reserved_status, reserved_token_hash, failure_count
    ) VALUES (
      NEW.id, NEW.company_id, pg_catalog.clock_timestamp(), NULL, NULL, NULL, NULL, 0
    )
    ON CONFLICT (instance_id) DO UPDATE
      SET company_id = EXCLUDED.company_id,
          next_check_at = EXCLUDED.next_check_at,
          lock_token = NULL,
          locked_until = NULL,
          reserved_status = NULL,
          reserved_token_hash = NULL, reserved_updated_at = NULL;
    RETURN NEW;
  END IF;

  IF NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.provider_token IS DISTINCT FROM OLD.provider_token THEN
    UPDATE public.whatsapp_instance_sync_state
       SET company_id = NEW.company_id,
           next_check_at = pg_catalog.clock_timestamp()
     WHERE instance_id = NEW.id;
    IF NOT FOUND AND NEW.deleted_at IS NULL THEN
      INSERT INTO public.whatsapp_instance_sync_state (instance_id, company_id, next_check_at)
      VALUES (NEW.id, NEW.company_id, pg_catalog.clock_timestamp())
      ON CONFLICT (instance_id) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$sync_state$;

DROP TRIGGER IF EXISTS whatsapp_life_instances_sync_state ON public.whatsapp_life_instances;

CREATE TRIGGER whatsapp_life_instances_sync_state
AFTER INSERT OR UPDATE OF deleted_at, company_id, provider_token
ON public.whatsapp_life_instances
FOR EACH ROW
EXECUTE FUNCTION public.sync_whatsapp_instance_state_from_instance();

CREATE OR REPLACE FUNCTION public.reserve_whatsapp_instance_sync(
  p_limit integer,
  p_ttl_seconds integer,
  p_company_id uuid DEFAULT NULL
) RETURNS TABLE (
  instance_id uuid,
  company_id uuid,
  lock_token uuid,
  locked_until timestamptz,
  instance_status text,
  instance_name text,
  provider_token text,
  failure_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '3s'
SET statement_timeout = '8s'
AS $reserve$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 10);
  v_ttl integer := LEAST(GREATEST(COALESCE(p_ttl_seconds, 12), 8), 30);
  v_pass integer;
  v_picked integer := 0;
  v_companies uuid[] := ARRAY[]::uuid[];
  v_seen uuid[] := ARRAY[]::uuid[];
  v_id uuid;
  v_company uuid;
  v_status text;
  v_name text;
  v_provider_token text;
  v_failures integer;
  v_row_updated timestamp;
  v_deleted timestamptz;
  v_provider text;
  v_due timestamptz;
  v_held timestamptz;
  v_lock uuid;
  v_until timestamptz;
BEGIN
  -- Bloqueia primeiro a instância e só depois a fila, a mesma ordem do trigger.
  -- Cron e atualização manual obedecem next_check_at: Retry-After, backoff e
  -- o intervalo de 300s após sucesso, que já cobre o piso de 60s.
  FOR v_pass IN 1..2 LOOP
    LOOP
      EXIT WHEN v_picked >= v_limit;

      SELECT s.instance_id
        INTO v_id
      FROM public.whatsapp_instance_sync_state s
      JOIN public.whatsapp_life_instances i
        ON i.id = s.instance_id
       AND i.company_id = s.company_id
      WHERE i.deleted_at IS NULL
        AND i.provider_type = 'uazapi'
        AND i.provider_token IS NOT NULL
        AND pg_catalog.btrim(i.provider_token) <> ''
        AND i.status IN ('connected', 'disconnected', 'connecting')
        AND (p_company_id IS NULL OR s.company_id = p_company_id)
        AND s.next_check_at <= pg_catalog.clock_timestamp()
        AND (s.locked_until IS NULL OR s.locked_until <= pg_catalog.clock_timestamp())
        AND NOT (s.instance_id = ANY(v_seen))
        AND (
          v_pass = 2
          OR NOT (s.company_id = ANY(v_companies))
        )
      ORDER BY s.next_check_at, s.company_id, s.instance_id
      LIMIT 1;

      EXIT WHEN NOT FOUND;

      v_seen := v_seen || v_id;

      SELECT i.company_id, i.status, i.instance_name, i.provider_token, i.updated_at,
             i.deleted_at, i.provider_type
        INTO v_company, v_status, v_name, v_provider_token, v_row_updated, v_deleted, v_provider
      FROM public.whatsapp_life_instances i
      WHERE i.id = v_id
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND
         OR v_deleted IS NOT NULL
         OR v_provider IS DISTINCT FROM 'uazapi'
         OR v_provider_token IS NULL
         OR pg_catalog.btrim(v_provider_token) = ''
         OR v_status NOT IN ('connected', 'disconnected', 'connecting')
         OR (p_company_id IS NOT NULL AND v_company IS DISTINCT FROM p_company_id) THEN
        CONTINUE;
      END IF;

      SELECT s.failure_count, s.next_check_at, s.locked_until
        INTO v_failures, v_due, v_held
      FROM public.whatsapp_instance_sync_state s
      WHERE s.instance_id = v_id
        AND s.company_id = v_company
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND
         OR v_due > pg_catalog.clock_timestamp()
         OR (v_held IS NOT NULL AND v_held > pg_catalog.clock_timestamp()) THEN
        CONTINUE;
      END IF;

      v_lock := pg_catalog.gen_random_uuid();
      v_until := pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => v_ttl);

      UPDATE public.whatsapp_instance_sync_state AS reserved_row
         SET lock_token = v_lock,
             locked_until = v_until,
             last_attempt_at = pg_catalog.clock_timestamp(),
             reserved_status = v_status,
             reserved_token_hash = pg_catalog.md5(v_provider_token),
             reserved_updated_at = v_row_updated
       WHERE reserved_row.instance_id = v_id
         AND reserved_row.company_id = v_company;

      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      instance_id := v_id;
      company_id := v_company;
      lock_token := v_lock;
      locked_until := v_until;
      instance_status := v_status;
      instance_name := v_name;
      provider_token := v_provider_token;
      failure_count := v_failures;
      RETURN NEXT;

      v_picked := v_picked + 1;
      IF v_pass = 1 THEN
        v_companies := v_companies || v_company;
      END IF;
    END LOOP;
  END LOOP;
END;
$reserve$;

CREATE OR REPLACE FUNCTION public.apply_whatsapp_instance_sync_result(
  p_instance_id uuid,
  p_company_id uuid,
  p_lock_token uuid,
  p_observed_status text,
  p_error_code text,
  p_retry_seconds integer
) RETURNS TABLE (
  result_code text,
  status_changed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '15s'
SET statement_timeout = '20s'
AS $apply$
DECLARE
  v_lock uuid;
  v_until timestamptz;
  v_company uuid;
  v_reserved_status text;
  v_hash text;
  v_reserved_updated timestamp;
  v_live_updated timestamp;
  v_live_company uuid;
  v_live_status text;
  v_live_hash text;
  v_deleted timestamptz;
  v_provider text;
  v_observed text := p_observed_status;
  v_error text := left(COALESCE(p_error_code, ''), 32);
  v_retry integer := GREATEST(COALESCE(p_retry_seconds, 30), 0);
  v_updated integer := 0;
BEGIN
  status_changed := false;

  SELECT i.company_id, i.status, i.deleted_at, i.provider_type,
         pg_catalog.md5(COALESCE(i.provider_token, '')), i.updated_at
    INTO v_live_company, v_live_status, v_deleted, v_provider, v_live_hash, v_live_updated
  FROM public.whatsapp_life_instances i
  WHERE i.id = p_instance_id
  FOR UPDATE;

  IF NOT FOUND THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'not_found';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT s.lock_token, s.locked_until, s.company_id, s.reserved_status, s.reserved_token_hash,
         s.reserved_updated_at
    INTO v_lock, v_until, v_company, v_reserved_status, v_hash, v_reserved_updated
  FROM public.whatsapp_instance_sync_state s
  WHERE s.instance_id = p_instance_id
  FOR UPDATE;

  IF NOT FOUND THEN
    result_code := 'not_found';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_lock IS DISTINCT FROM p_lock_token THEN
    result_code := 'lock_mismatch';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_until IS NULL OR v_until <= pg_catalog.clock_timestamp() THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           last_error_code = 'expired_lock',
           next_check_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => 30)
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'expired_lock';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_company IS DISTINCT FROM p_company_id
     OR v_live_company IS DISTINCT FROM p_company_id THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           next_check_at = pg_catalog.clock_timestamp()
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'company_changed';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_deleted IS NOT NULL THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'deleted';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_provider IS DISTINCT FROM 'uazapi' THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           next_check_at = pg_catalog.clock_timestamp()
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'provider_mismatch';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_hash IS DISTINCT FROM v_live_hash THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           next_check_at = pg_catalog.clock_timestamp()
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'credential_changed';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_live_status IS DISTINCT FROM v_reserved_status THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           next_check_at = pg_catalog.clock_timestamp()
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'instance_changed';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_live_updated IS DISTINCT FROM v_reserved_updated THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           next_check_at = pg_catalog.clock_timestamp()
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'instance_changed';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_observed IS NOT NULL AND v_observed NOT IN ('connected', 'disconnected') THEN
    v_observed := NULL;
    v_error := 'invalid_response';
  END IF;

  IF v_observed IS NULL THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           failure_count = failure_count + 1,
           last_error_code = NULLIF(v_error, ''),
           next_check_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => v_retry)
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'retry';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_observed = v_live_status THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           failure_count = 0,
           last_error_code = NULL,
           last_success_at = pg_catalog.clock_timestamp(),
           next_check_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => 300)
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'unchanged';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT s.lock_token, s.locked_until
    INTO v_lock, v_until
  FROM public.whatsapp_instance_sync_state s
  WHERE s.instance_id = p_instance_id;

  IF v_lock IS DISTINCT FROM p_lock_token THEN
    result_code := 'lock_mismatch';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_until IS NULL OR v_until <= pg_catalog.clock_timestamp() THEN
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL,
           locked_until = NULL,
           reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           last_error_code = 'expired_lock',
           next_check_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => 30)
     WHERE instance_id = p_instance_id
       AND lock_token = p_lock_token;
    result_code := 'expired_lock';
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.whatsapp_life_instances
     SET status = v_observed,
         connected_at = CASE
           WHEN v_observed = 'connected' AND status IS DISTINCT FROM 'connected' THEN pg_catalog.now()
           ELSE connected_at
         END,
         updated_at = pg_catalog.now()
   WHERE id = p_instance_id
     AND company_id = p_company_id
     AND provider_type = 'uazapi'
     AND deleted_at IS NULL
     AND status = v_reserved_status
     AND status IS DISTINCT FROM v_observed;
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  UPDATE public.whatsapp_instance_sync_state
     SET lock_token = NULL,
         locked_until = NULL,
         reserved_status = NULL,
         reserved_token_hash = NULL, reserved_updated_at = NULL,
         failure_count = CASE WHEN v_updated > 0 THEN 0 ELSE failure_count END,
         last_error_code = NULL,
         last_success_at = CASE WHEN v_updated > 0 THEN pg_catalog.clock_timestamp() ELSE last_success_at END,
         next_check_at = pg_catalog.clock_timestamp() + CASE
           WHEN v_updated > 0 THEN pg_catalog.make_interval(secs => 300)
           ELSE pg_catalog.make_interval(secs => 0)
         END
   WHERE instance_id = p_instance_id
     AND lock_token = p_lock_token;

  status_changed := v_updated > 0;
  result_code := CASE WHEN v_updated > 0 THEN 'applied' ELSE 'instance_changed' END;
  RETURN NEXT;
END;
$apply$;

CREATE OR REPLACE FUNCTION public.whatsapp_instance_sync_queue_stats()
RETURNS TABLE (
  eligible integer,
  pending integer,
  lag_seconds integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $stats$
  SELECT
    count(*) FILTER (
      WHERE i.deleted_at IS NULL
        AND i.provider_type = 'uazapi'
        AND i.provider_token IS NOT NULL
        AND pg_catalog.btrim(i.provider_token) <> ''
        AND i.status IN ('connected', 'disconnected', 'connecting')
    )::integer,
    count(*) FILTER (
      WHERE i.deleted_at IS NULL
        AND i.provider_type = 'uazapi'
        AND i.provider_token IS NOT NULL
        AND pg_catalog.btrim(i.provider_token) <> ''
        AND i.status IN ('connected', 'disconnected', 'connecting')
        AND s.next_check_at <= pg_catalog.clock_timestamp()
        AND (s.locked_until IS NULL OR s.locked_until <= pg_catalog.clock_timestamp())
    )::integer,
    GREATEST(
      COALESCE(
        floor(extract(epoch FROM (
          pg_catalog.clock_timestamp() - min(s.next_check_at) FILTER (
            WHERE i.deleted_at IS NULL
              AND i.provider_type = 'uazapi'
              AND i.provider_token IS NOT NULL
              AND pg_catalog.btrim(i.provider_token) <> ''
              AND i.status IN ('connected', 'disconnected', 'connecting')
              AND s.next_check_at <= pg_catalog.clock_timestamp()
              AND (s.locked_until IS NULL OR s.locked_until <= pg_catalog.clock_timestamp())
          )
        )))::integer,
        0
      ),
      0
    )
  FROM public.whatsapp_instance_sync_state s
  JOIN public.whatsapp_life_instances i
    ON i.id = s.instance_id
   AND i.company_id = s.company_id;
$stats$;

REVOKE ALL ON FUNCTION public.sync_whatsapp_instance_state_from_instance() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_whatsapp_instance_sync_result(uuid, uuid, uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.whatsapp_instance_sync_queue_stats() FROM PUBLIC;

DO $privileges$
DECLARE
  role_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.whatsapp_instance_sync_state TO service_role;
    GRANT EXECUTE ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.apply_whatsapp_instance_sync_result(uuid, uuid, uuid, text, text, integer) TO service_role;
    GRANT EXECUTE ON FUNCTION public.whatsapp_instance_sync_queue_stats() TO service_role;
    REVOKE ALL ON FUNCTION public.sync_whatsapp_instance_state_from_instance() FROM service_role;
  END IF;

  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.whatsapp_instance_sync_state FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) FROM %I', role_name);
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.apply_whatsapp_instance_sync_result(uuid, uuid, uuid, text, text, integer) FROM %I',
        role_name
      );
      EXECUTE format('REVOKE ALL ON FUNCTION public.whatsapp_instance_sync_queue_stats() FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION public.sync_whatsapp_instance_state_from_instance() FROM %I', role_name);
    END IF;
  END LOOP;

END;
$privileges$;
