-- Suíte isolada do filtro de tags v2.
-- Não é migration. Não apontar para o Supabase compartilhado.
-- Não contém dados de clientes. Os nomes e UUIDs são fictícios.
--
-- Esta suíte ainda não foi executada. O plano do EXPLAIN ANALYZE
-- e o comportamento de RLS abaixo só ficam demonstrados depois de
-- rodarem em um Postgres descartável.
--
-- A política RLS deste arquivo é um modelo da restrição do vendedor.
-- Ela não reproduz leads_member_or_parent_admin.
--
-- Como rodar, em um banco vazio diferente do banco da suíte de exportação:
--   psql "postgres://postgres@127.0.0.1:55432/lovoo_tags_isolated" \
--     -v ON_ERROR_STOP=1 -v lead_tag_v2_isolated=1 \
--     -f supabase/tests/lead_tag_filter_mode_v2.isolated.sql
--
-- O script recusa seguir se public.leads já tiver linhas.

\if :{?lead_tag_v2_isolated}
\else
\echo 'ABORTADO: use psql -v lead_tag_v2_isolated=1 em um Postgres descartável.'
\quit
\endif

\set ON_ERROR_STOP on
SELECT set_config('lead_tag_v2.isolated', :'lead_tag_v2_isolated', false);

DO $$
BEGIN
  IF current_setting('lead_tag_v2.isolated', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'execução recusada';
  END IF;

  IF to_regclass('public.leads') IS NOT NULL THEN
    IF (SELECT count(*) FROM public.leads) > 0 THEN
      RAISE EXCEPTION 'public.leads já tem linhas. Use um banco vazio.';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS proc
    JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
    WHERE namespace.nspname = 'public'
      AND proc.proname IN (
        'list_lead_ids_for_filters',
        'get_lead_dashboard_stats',
        'get_lead_reentries_list'
      )
  ) THEN
    RAISE EXCEPTION 'RPCs de produção presentes. Use um banco sem elas.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
END $$;

-- Espelha o USAGE já concedido em 20261105152944.
-- A migration v2 não repete este GRANT.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.leads (
  id integer PRIMARY KEY,
  company_id uuid NOT NULL,
  name text,
  phone text,
  email text,
  company_name text,
  phone_normalized text,
  status text,
  origin text,
  responsible_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.lead_tags (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS public.lead_tag_assignments (
  lead_id integer NOT NULL,
  tag_id uuid NOT NULL,
  PRIMARY KEY (lead_id, tag_id)
);

CREATE TABLE IF NOT EXISTS public.lead_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  lead_id integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_leads_company_created_active
  ON public.leads (company_id, created_at)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_lead_tag_assignments_lead_id
  ON public.lead_tag_assignments (lead_id);
CREATE INDEX IF NOT EXISTS idx_lead_tag_assignments_tag_id
  ON public.lead_tag_assignments (tag_id);
CREATE INDEX IF NOT EXISTS idx_lead_entries_company_lead
  ON public.lead_entries (company_id, lead_id);
CREATE INDEX IF NOT EXISTS idx_lead_entries_company_created
  ON public.lead_entries (company_id, created_at);

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leads FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tags FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tag_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tag_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_entries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leads_fixture_visibility ON public.leads;
CREATE POLICY leads_fixture_visibility ON public.leads
  FOR SELECT TO authenticated
  USING (
    company_id = NULLIF(current_setting('test.company_id', true), '')::uuid
    AND (
      current_setting('test.view_all', true) = '1'
      OR responsible_user_id = NULLIF(current_setting('test.user_id', true), '')::uuid
    )
  );

DROP POLICY IF EXISTS lead_tags_fixture_company ON public.lead_tags;
CREATE POLICY lead_tags_fixture_company ON public.lead_tags
  FOR SELECT TO authenticated
  USING (company_id = NULLIF(current_setting('test.company_id', true), '')::uuid);

DROP POLICY IF EXISTS lead_tag_assignments_fixture_via_lead ON public.lead_tag_assignments;
CREATE POLICY lead_tag_assignments_fixture_via_lead ON public.lead_tag_assignments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.leads AS lead
      WHERE lead.id = lead_tag_assignments.lead_id
    )
  );

DROP POLICY IF EXISTS lead_entries_fixture_company ON public.lead_entries;
CREATE POLICY lead_entries_fixture_company ON public.lead_entries
  FOR SELECT TO authenticated
  USING (
    company_id = NULLIF(current_setting('test.company_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.leads AS lead
      WHERE lead.id = lead_entries.lead_id
        AND lead.company_id = lead_entries.company_id
    )
  );

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.leads, public.lead_tags, public.lead_tag_assignments, public.lead_entries
  TO authenticated;

\ir ../migrations/20261216211342_add_lead_tag_filter_mode_v2.sql

CREATE OR REPLACE FUNCTION pg_temp.expect_text(p_expected text, p_actual text, p_label text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_expected IS DISTINCT FROM p_actual THEN
    RAISE EXCEPTION '%: esperado [%], obtido [%]', p_label, p_expected, p_actual;
  END IF;
END;
$$;

DO $$
DECLARE
  helper record;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS proc
    JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
    WHERE namespace.nspname = 'public'
      AND proc.proname IN ('lead_tag_ids_belong_to_company', 'lead_matches_tag_mode')
  ) THEN
    RAISE EXCEPTION 'auxiliar exposta em public';
  END IF;

  FOR helper IN
    SELECT proc.proname, proc.prosecdef, proc.proconfig
    FROM pg_proc AS proc
    JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
    WHERE namespace.nspname = 'private'
      AND proc.proname IN ('lead_tag_ids_belong_to_company', 'lead_matches_tag_mode')
  LOOP
    IF helper.prosecdef THEN
      RAISE EXCEPTION '% não deve ser SECURITY DEFINER', helper.proname;
    END IF;
    IF helper.proconfig IS NOT NULL THEN
      RAISE EXCEPTION '% não deve definir search_path', helper.proname;
    END IF;
  END LOOP;

  IF (
    SELECT count(*)
    FROM pg_proc AS proc
    JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
    WHERE namespace.nspname = 'public'
      AND proc.proname IN (
        'list_lead_ids_for_filters_v2',
        'get_lead_dashboard_stats_v2',
        'get_lead_reentries_list_v2'
      )
      AND proc.prosecdef = false
      AND proc.proconfig @> ARRAY['search_path=pg_catalog']
  ) <> 3 THEN
    RAISE EXCEPTION 'as três RPCs v2 devem ser INVOKER com search_path pg_catalog';
  END IF;

  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('anon', 'private.lead_tag_ids_belong_to_company(uuid,uuid[])'::regprocedure, 'EXECUTE')::text,
    'anon não executa belong'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('anon', 'private.lead_matches_tag_mode(integer,uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'anon não executa match'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('public', 'private.lead_matches_tag_mode(integer,uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'public não executa match'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('service_role', 'private.lead_matches_tag_mode(integer,uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'service_role não executa match'
  );
  PERFORM pg_temp.expect_text(
    'true',
    has_function_privilege('authenticated', 'private.lead_tag_ids_belong_to_company(uuid,uuid[])'::regprocedure, 'EXECUTE')::text,
    'authenticated executa belong'
  );
  PERFORM pg_temp.expect_text(
    'true',
    has_function_privilege('authenticated', 'private.lead_matches_tag_mode(integer,uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'authenticated executa match'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('anon', 'private.lead_ids_matching_tags(uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'anon não executa o conjunto de tags'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('public', 'private.lead_ids_matching_tags(uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'public não executa o conjunto de tags'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_function_privilege('service_role', 'private.lead_ids_matching_tags(uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'service_role não executa o conjunto de tags'
  );
  PERFORM pg_temp.expect_text(
    'true',
    has_function_privilege('authenticated', 'private.lead_ids_matching_tags(uuid,uuid[],text)'::regprocedure, 'EXECUTE')::text,
    'authenticated executa o conjunto de tags'
  );
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS proc
    JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
    WHERE namespace.nspname = 'private'
      AND proc.proname = 'lead_ids_matching_tags'
      AND (
        proc.prosecdef
        OR NOT (proc.proconfig @> ARRAY['search_path=pg_catalog'])
      )
  ) THEN
    RAISE EXCEPTION 'lead_ids_matching_tags deve ser INVOKER com search_path pg_catalog';
  END IF;
  PERFORM pg_temp.expect_text(
    'true',
    has_schema_privilege('authenticated', 'private', 'USAGE')::text,
    'authenticated já pode usar o schema private'
  );
  PERFORM pg_temp.expect_text(
    'false',
    has_schema_privilege('authenticated', 'private', 'CREATE')::text,
    'authenticated não cria objetos em private'
  );
  PERFORM pg_temp.expect_text(
    'false',
    EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'lead_tag_assignments'
        AND column_name = 'company_id'
    )::text,
    'a atribuição não tem company_id; o isolamento usa lead_tags'
  );
END $$;

BEGIN;

INSERT INTO public.leads (
  id, company_id, name, status, origin, responsible_user_id, created_at
) VALUES
  (1, '11111111-1111-4111-8111-111111111111', 'Ana Sintética', 'novo', 'manual',
    '33333333-3333-4333-8333-333333333333', '2026-01-10 12:00:00+00'),
  (2, '11111111-1111-4111-8111-111111111111', 'Bruno Sintético', 'novo', 'whatsapp',
    '44444444-4444-4444-8444-444444444444', '2026-01-10 12:00:00+00'),
  (3, '11111111-1111-4111-8111-111111111111', 'Carla Sintética', 'convertido', 'manual',
    '33333333-3333-4333-8333-333333333333', '2026-01-11 12:00:00+00'),
  (4, '11111111-1111-4111-8111-111111111111', 'Diego Sintético', 'novo', 'manual',
    '33333333-3333-4333-8333-333333333333', '2026-01-08 12:00:00+00'),
  (5, '22222222-2222-4222-8222-222222222222', 'Eva Sintética', 'novo', 'manual',
    '33333333-3333-4333-8333-333333333333', '2026-01-10 12:00:00+00'),
  (6, '11111111-1111-4111-8111-111111111111', 'Lead Excluído', 'novo', 'manual',
    '33333333-3333-4333-8333-333333333333', '2026-01-10 12:00:00+00');

UPDATE public.leads SET deleted_at = '2026-01-12 12:00:00+00' WHERE id = 6;

INSERT INTO public.lead_tags (id, company_id, name, is_active) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Cliente', true),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '11111111-1111-4111-8111-111111111111', 'Interessado', true),
  ('ffffffff-ffff-4fff-8fff-ffffffffffff', '11111111-1111-4111-8111-111111111111', 'Extra', true),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '11111111-1111-4111-8111-111111111111', 'Inativa', false),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '22222222-2222-4222-8222-222222222222', 'Outra empresa', true);

INSERT INTO public.lead_tag_assignments (lead_id, tag_id) VALUES
  (1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (1, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  (1, 'ffffffff-ffff-4fff-8fff-ffffffffffff'),
  (2, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (3, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  (4, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
  (5, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  (6, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (6, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

INSERT INTO public.lead_entries (company_id, lead_id, created_at) VALUES
  ('11111111-1111-4111-8111-111111111111', 1, '2026-01-01 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 1, '2026-01-02 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 1, '2026-01-03 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 2, '2026-01-01 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 2, '2026-01-02 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 2, '2026-01-03 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 3, '2026-01-01 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 3, '2026-01-02 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 4, '2026-01-01 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 6, '2026-01-01 12:00:00+00'),
  ('11111111-1111-4111-8111-111111111111', 6, '2026-01-02 12:00:00+00'),
  ('22222222-2222-4222-8222-222222222222', 5, '2026-01-02 12:00:00+00'),
  ('22222222-2222-4222-8222-222222222222', 1, '2026-01-04 12:00:00+00');

DO $$
DECLARE
  company_a uuid := '11111111-1111-4111-8111-111111111111';
  company_b uuid := '22222222-2222-4222-8222-222222222222';
  tag_cliente uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  tag_interessado uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  tag_inativa uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  tag_outra uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  tag_inexistente uuid := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  stats jsonb;
  ids int[];
  total bigint;
  empty_lead boolean;
BEGIN
  SELECT coalesce(array_agg(page.lead_id ORDER BY page.lead_id), '{}'), max(page.total_count)
    INTO ids, total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_interessado], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'and'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('1', total::text, 'AND total');
  PERFORM pg_temp.expect_text('{1}', ids::text, 'AND inclui a tag extra e não duplica');

  SELECT coalesce(array_agg(page.lead_id ORDER BY page.lead_id), '{}'), max(page.total_count)
    INTO ids, total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_interessado], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'or'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('3', total::text, 'OR total');
  PERFORM pg_temp.expect_text('{1,2,3}', ids::text, 'OR não duplica lead com várias tags');

  SELECT coalesce(array_agg(page.lead_id ORDER BY page.lead_id), '{}'), max(page.total_count)
    INTO ids, total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_cliente], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'and'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('2', total::text, 'tag duplicada no array');
  PERFORM pg_temp.expect_text('{1,2}', ids::text, 'tag duplicada não duplica lead');

  SELECT page.total_count, page.lead_id IS NULL
    INTO total, empty_lead
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_inexistente], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'or'
  ) AS page;
  PERFORM pg_temp.expect_text('0', total::text, 'tag inexistente zera o total');
  PERFORM pg_temp.expect_text('true', empty_lead::text, 'tag inexistente não devolve lead');

  SELECT max(page.total_count) INTO total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, NULL], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'or'
  ) AS page;
  PERFORM pg_temp.expect_text('0', total::text, 'elemento nulo invalida o conjunto');

  SELECT max(page.total_count) INTO total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_outra], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'or'
  ) AS page;
  PERFORM pg_temp.expect_text('0', total::text, 'tag de outra empresa invalida inclusive o OU');

  SELECT coalesce(array_agg(page.lead_id ORDER BY page.lead_id), '{}')
    INTO ids
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_inativa], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 100, 0, 'and'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('{4}', ids::text, 'tag inativa ainda corresponde, como na RPC atual');

  SELECT array_agg(page.lead_id ORDER BY page.created_ord), max(page.total_count)
    INTO ids, total
  FROM (
    SELECT lead_id, total_count, row_number() OVER () AS created_ord
    FROM public.list_lead_ids_for_filters_v2(
      company_a, ARRAY[tag_cliente, tag_interessado], NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, 0, 'or'
    )
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('3', total::text, 'total estável na primeira página');
  PERFORM pg_temp.expect_text('{3}', ids::text, 'desempate created_at, id');

  SELECT array_agg(page.lead_id), max(page.total_count)
    INTO ids, total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_interessado], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, 1, 'or'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('3', total::text, 'total estável na segunda página');
  PERFORM pg_temp.expect_text('{2}', ids::text, 'segunda página não repete a primeira');

  SELECT array_agg(page.lead_id), max(page.total_count)
    INTO ids, total
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_interessado], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, 2, 'or'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('{1}', ids::text, 'terceira página');

  SELECT page.total_count, page.lead_id IS NULL
    INTO STRICT total, empty_lead
  FROM public.list_lead_ids_for_filters_v2(
    company_a, ARRAY[tag_cliente, tag_interessado], NULL, NULL,
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, 3, 'or'
  ) AS page;
  PERFORM pg_temp.expect_text('3', total::text, 'página vazia preserva o total');
  PERFORM pg_temp.expect_text('true', empty_lead::text, 'página vazia não devolve lead');

  stats := public.get_lead_dashboard_stats_v2(company_a, NULL, NULL, NULL, NULL, NULL, NULL, 'and');
  PERFORM pg_temp.expect_text('4', stats->>'total_leads', 'total sem tag ignora excluído e outra empresa');
  PERFORM pg_temp.expect_text('9', stats->>'total_entries', 'entrada de outra empresa não entra no JOIN');
  PERFORM pg_temp.expect_text('4', stats->>'new_leads', 'sem período, novos repetem o total');
  PERFORM pg_temp.expect_text('3', stats->>'reentry_leads', 'reentradas sem período');

  stats := public.get_lead_dashboard_stats_v2(
    company_a, NULL, NULL, ARRAY[tag_cliente, tag_interessado], NULL, NULL, NULL, 'and'
  );
  PERFORM pg_temp.expect_text('1', stats->>'total_leads', 'contador AND');
  PERFORM pg_temp.expect_text('3', stats->>'total_entries', 'entradas AND');

  stats := public.get_lead_dashboard_stats_v2(
    company_a, NULL, NULL, ARRAY[tag_cliente, tag_interessado], NULL, NULL, NULL, 'or'
  );
  PERFORM pg_temp.expect_text('3', stats->>'total_leads', 'contador OR');
  PERFORM pg_temp.expect_text('8', stats->>'total_entries', 'entradas OR');

  stats := public.get_lead_dashboard_stats_v2(
    company_a, NULL, NULL, ARRAY[tag_cliente, tag_outra], NULL, NULL, NULL, 'or'
  );
  PERFORM pg_temp.expect_text('0', stats->>'total_leads', 'contador rejeita tag de outra empresa');

  stats := public.get_lead_dashboard_stats_v2(company_b, NULL, NULL, NULL, NULL, NULL, NULL, 'and');
  PERFORM pg_temp.expect_text('1', stats->>'total_leads', 'empresa B');
  PERFORM pg_temp.expect_text('1', stats->>'total_entries', 'entrada cruzada não conta na empresa B');

  SELECT array_agg(item.lead_id ORDER BY item.page_ord)
    INTO ids
  FROM (
    SELECT lead_id, row_number() OVER () AS page_ord
    FROM public.get_lead_reentries_list_v2(
      company_a, NULL, NULL, NULL, 1, 0, NULL, NULL, NULL, 'and'
    )
  ) AS item;
  PERFORM pg_temp.expect_text('{2}', ids::text, 'reentrada desempata por id');

  SELECT array_agg(item.lead_id)
    INTO ids
  FROM public.get_lead_reentries_list_v2(
    company_a, NULL, NULL, NULL, 1, 1, NULL, NULL, NULL, 'and'
  ) AS item;
  PERFORM pg_temp.expect_text('{1}', ids::text, 'segunda página de reentrada não repete');

  SELECT array_agg(item.lead_id)
    INTO ids
  FROM public.get_lead_reentries_list_v2(
    company_a, NULL, NULL, NULL, 1, 2, NULL, NULL, NULL, 'and'
  ) AS item;
  PERFORM pg_temp.expect_text('{3}', ids::text, 'terceira reentrada');

  SELECT array_agg(item.lead_id ORDER BY item.lead_id)
    INTO ids
  FROM public.get_lead_reentries_list_v2(
    company_a,
    '2026-01-03 00:00:00+00',
    '2026-01-04 00:00:00+00',
    NULL, 10, 0, NULL, NULL, NULL, 'and'
  ) AS item;
  PERFORM pg_temp.expect_text('{1,2}', ids::text, 'reentrada no período exige entrada anterior');
END $$;

DO $$
BEGIN
  PERFORM public.list_lead_ids_for_filters_v2(
    '11111111-1111-4111-8111-111111111111',
    ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[],
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    10, 0, 'xor'
  );
  RAISE EXCEPTION 'modo inválido deveria falhar';
EXCEPTION
  WHEN invalid_parameter_value THEN
    NULL;
END $$;

CREATE TEMP TABLE leads (id integer);
DO $$
DECLARE
  total bigint;
BEGIN
  SELECT max(page.total_count) INTO total
  FROM public.list_lead_ids_for_filters_v2(
    '11111111-1111-4111-8111-111111111111',
    ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[],
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    10, 0, 'and'
  ) AS page;
  PERFORM pg_temp.expect_text('2', total::text, 'tabela temporária leads não sombreia a RPC');
END $$;
DROP TABLE pg_temp.leads;

GRANT EXECUTE ON FUNCTION pg_temp.expect_text(text, text, text) TO authenticated;

SELECT set_config('test.company_id', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('test.user_id', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('test.view_all', '0', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  ids int[];
  total bigint;
  visible int;
  belongs boolean;
BEGIN
  SELECT count(*) INTO visible FROM public.leads;
  PERFORM pg_temp.expect_text(
    '4',
    visible::text,
    'RLS do vendedor oculta outro responsável e outra empresa; o excluído próprio continua visível à política'
  );

  SELECT coalesce(array_agg(page.lead_id ORDER BY page.lead_id), '{}'), max(page.total_count)
    INTO ids, total
  FROM public.list_lead_ids_for_filters_v2(
    '11111111-1111-4111-8111-111111111111',
    ARRAY[
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    ]::uuid[],
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    100, 0, 'or'
  ) AS page
  WHERE page.lead_id IS NOT NULL;
  PERFORM pg_temp.expect_text('2', total::text, 'RPC do vendedor não amplia a RLS');
  PERFORM pg_temp.expect_text('{1,3}', ids::text, 'vendedor vê só os próprios leads com tag');

  SELECT private.lead_tag_ids_belong_to_company(
    '11111111-1111-4111-8111-111111111111',
    ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[]
  ) INTO STRICT belongs;
  IF NOT belongs THEN
    RAISE EXCEPTION 'authenticated deveria conseguir chamar a auxiliar';
  END IF;
END $$;

RESET ROLE;
SELECT set_config('test.view_all', '1', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  total bigint;
BEGIN
  SELECT max(page.total_count) INTO total
  FROM public.list_lead_ids_for_filters_v2(
    '11111111-1111-4111-8111-111111111111',
    ARRAY[
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    ]::uuid[],
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    100, 0, 'or'
  ) AS page;
  PERFORM pg_temp.expect_text('3', total::text, 'visão ampla inclui o outro responsável');
END $$;

RESET ROLE;

INSERT INTO public.leads (
  id, company_id, name, status, origin, responsible_user_id, created_at
)
SELECT
  id,
  '11111111-1111-4111-8111-111111111111',
  'Lead sintético ' || id,
  'novo',
  'manual',
  '44444444-4444-4444-8444-444444444444',
  timestamptz '2026-06-01 00:00:00+00' + (id || ' seconds')::interval
FROM generate_series(1000, 4999) AS id;

INSERT INTO public.lead_tag_assignments (lead_id, tag_id)
SELECT id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
FROM generate_series(1000, 4999) AS id
WHERE id % 2 = 0;

INSERT INTO public.lead_entries (company_id, lead_id, created_at)
SELECT
  '11111111-1111-4111-8111-111111111111',
  id,
  timestamptz '2026-06-01 00:00:00+00' + (id || ' seconds')::interval
FROM generate_series(1000, 4999) AS id;

INSERT INTO public.lead_entries (company_id, lead_id, created_at)
SELECT
  '11111111-1111-4111-8111-111111111111',
  id,
  timestamptz '2026-06-02 00:00:00+00' + (id || ' seconds')::interval
FROM generate_series(1000, 4999) AS id
WHERE id % 3 = 0;

ANALYZE public.leads;
ANALYZE public.lead_tags;
ANALYZE public.lead_tag_assignments;
ANALYZE public.lead_entries;

SELECT set_config('test.view_all', '1', true);
SET LOCAL ROLE authenticated;

EXPLAIN (ANALYZE, BUFFERS)
SELECT *
FROM public.list_lead_ids_for_filters_v2(
  '11111111-1111-4111-8111-111111111111',
  ARRAY[
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  ]::uuid[],
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  100, 0, 'or'
);

EXPLAIN (ANALYZE, BUFFERS)
SELECT public.get_lead_dashboard_stats_v2(
  '11111111-1111-4111-8111-111111111111',
  NULL, NULL,
  ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[],
  NULL, NULL, NULL, 'and'
);

EXPLAIN (ANALYZE, BUFFERS)
SELECT *
FROM public.get_lead_reentries_list_v2(
  '11111111-1111-4111-8111-111111111111',
  NULL, NULL,
  ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[],
  100, 0, NULL, NULL, NULL, 'or'
);

RESET ROLE;
ROLLBACK;
