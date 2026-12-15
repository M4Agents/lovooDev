-- Correção local do motor S1.2.
-- Uma reserva cujo processo termina sem apply deixa lock_token preenchido,
-- next_check_at no passado e nenhum diagnóstico. A reserva seguinte
-- registrava a mesma instância de imediato e ela ocupava um lugar do lote
-- a cada minuto. Esta função registra a reserva expirada, aplica backoff
-- e só então segue para outra instância.
-- Não altera status, não apaga credencial e não edita a migration já aplicada.
-- Não aplicar no banco compartilhado sem autorização própria.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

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
  v_existing_lock uuid;
  v_previous_error text;
  v_keep_terminal boolean;
  v_backoff integer;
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

      SELECT s.failure_count, s.next_check_at, s.locked_until, s.lock_token, s.last_error_code
        INTO v_failures, v_due, v_held, v_existing_lock, v_previous_error
      FROM public.whatsapp_instance_sync_state s
      WHERE s.instance_id = v_id
        AND s.company_id = v_company
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND
         OR v_due > pg_catalog.clock_timestamp()
         OR (v_held IS NOT NULL AND v_held > pg_catalog.clock_timestamp()) THEN
        CONTINUE;
      END IF;

      IF v_existing_lock IS NOT NULL THEN
        v_keep_terminal := v_previous_error IN ('invalid_token', 'instance_not_found');
        v_backoff := CASE
          WHEN v_keep_terminal THEN 900
          WHEN COALESCE(v_failures, 0) <= 0 THEN 30
          WHEN v_failures = 1 THEN 60
          WHEN v_failures = 2 THEN 120
          WHEN v_failures = 3 THEN 240
          ELSE 900
        END;

        UPDATE public.whatsapp_instance_sync_state AS reserved_row
           SET lock_token = NULL,
               locked_until = NULL,
               reserved_status = NULL,
               reserved_token_hash = NULL,
               reserved_updated_at = NULL,
               failure_count = reserved_row.failure_count + 1,
               last_error_code = CASE
                 WHEN v_keep_terminal THEN v_previous_error
                 ELSE 'abandoned_reservation'
               END,
               next_check_at = pg_catalog.clock_timestamp()
                 + pg_catalog.make_interval(secs => v_backoff)
         WHERE reserved_row.instance_id = v_id
           AND reserved_row.company_id = v_company
           AND reserved_row.lock_token = v_existing_lock
           AND (
             reserved_row.locked_until IS NULL
             OR reserved_row.locked_until <= pg_catalog.clock_timestamp()
           );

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

REVOKE ALL ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) FROM PUBLIC;

DO $privileges$
DECLARE
  role_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) TO service_role;
  END IF;

  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END;
$privileges$;
