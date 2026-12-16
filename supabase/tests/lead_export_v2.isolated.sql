-- Suíte isolada da exportação de leads v2.
-- Não é migration. Não apontar para o Supabase compartilhado.
-- Não contém dados de clientes. Os nomes e UUIDs são fictícios.
--
-- Esta suíte ainda não foi executada. O comportamento de RLS, o plano
-- e o privilégio abaixo só ficam demonstrados em um Postgres descartável.
-- A política RLS deste arquivo é um modelo. Ela não reproduz
-- leads_member_or_parent_admin nem o caminho real de admin da empresa pai.
--
-- Ordem, quando houver aprovação para um banco vazio:
--   1. A migration de tags entra por este script.
--   2. A migration da exportação entra em seguida.
--   3. As asserções rodam só aqui.
-- Não aplicar nenhuma das duas no banco compartilhado por este arquivo.
--
-- Como rodar, em um banco vazio diferente do banco da suíte de tags:
--   psql "postgres://postgres@127.0.0.1:55432/lovoo_export_isolated" \
--     -v ON_ERROR_STOP=1 -v lead_export_v2_isolated=1 \
--     -f supabase/tests/lead_export_v2.isolated.sql
--
-- O script recusa seguir se public.leads já tiver linhas.

\if :{?lead_export_v2_isolated}
\else
\echo 'ABORTADO: use psql -v lead_export_v2_isolated=1 em um Postgres descartável.'
\quit
\endif

\set ON_ERROR_STOP on
SELECT set_config('lead_export_v2.isolated', :'lead_export_v2_isolated', false);

DO $$
BEGIN
  IF current_setting('lead_export_v2.isolated', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'execução recusada';
  END IF;
  IF to_regclass('public.leads') IS NOT NULL THEN
    IF (SELECT count(*) FROM public.leads) > 0 THEN
      RAISE EXCEPTION 'public.leads já tem linhas. Use um banco vazio.';
    END IF;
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

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('test.user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION private.lead_member_company_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT NULLIF(current_setting('test.member_company_id', true), '')::uuid
  WHERE NULLIF(current_setting('test.member_company_id', true), '') IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION private.lead_parent_admin_company_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT NULLIF(current_setting('test.parent_company_id', true), '')::uuid
  WHERE NULLIF(current_setting('test.parent_company_id', true), '') IS NOT NULL;
$$;

CREATE TABLE IF NOT EXISTS public.leads (
  id integer PRIMARY KEY,
  company_id uuid NOT NULL,
  name text,
  phone text,
  email text,
  interest text,
  company_name text,
  phone_normalized text,
  status text,
  origin text,
  responsible_user_id uuid,
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz,
  company_cnpj text,
  company_razao_social text,
  company_telefone text,
  company_email text,
  company_site text,
  company_cep text,
  company_endereco text,
  company_cidade text,
  company_estado text,
  utm_source text,
  utm_medium text,
  campanha text,
  conjunto_anuncio text,
  anuncio text,
  is_over_plan boolean NOT NULL DEFAULT false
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

CREATE TABLE IF NOT EXISTS public.lead_custom_fields (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL
);

CREATE TABLE IF NOT EXISTS public.lead_custom_values (
  lead_id integer NOT NULL,
  field_id uuid NOT NULL,
  value text,
  PRIMARY KEY (lead_id, field_id)
);

CREATE TABLE IF NOT EXISTS public.company_users (
  user_id uuid NOT NULL,
  company_id uuid NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  permissions jsonb,
  PRIMARY KEY (user_id, company_id)
);

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leads FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tags FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tag_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_tag_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_custom_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_custom_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE public.lead_custom_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_custom_values FORCE ROW LEVEL SECURITY;
ALTER TABLE public.company_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_users FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leads_export_fixture ON public.leads;
CREATE POLICY leads_export_fixture ON public.leads
  FOR SELECT TO authenticated
  USING (
    company_id = NULLIF(current_setting('test.company_id', true), '')::uuid
    AND (
      current_setting('test.view_all', true) = '1'
      OR responsible_user_id = NULLIF(current_setting('test.user_id', true), '')::uuid
    )
  );

DROP POLICY IF EXISTS lead_tags_export_fixture ON public.lead_tags;
CREATE POLICY lead_tags_export_fixture ON public.lead_tags
  FOR SELECT TO authenticated
  USING (company_id = NULLIF(current_setting('test.company_id', true), '')::uuid);

DROP POLICY IF EXISTS lead_tag_assignments_export_fixture ON public.lead_tag_assignments;
CREATE POLICY lead_tag_assignments_export_fixture ON public.lead_tag_assignments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.leads AS lead
      WHERE lead.id = lead_tag_assignments.lead_id
    )
  );

DROP POLICY IF EXISTS lead_custom_fields_export_fixture ON public.lead_custom_fields;
CREATE POLICY lead_custom_fields_export_fixture ON public.lead_custom_fields
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS lead_custom_values_export_fixture ON public.lead_custom_values;
CREATE POLICY lead_custom_values_export_fixture ON public.lead_custom_values
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.leads AS lead
      WHERE lead.id = lead_custom_values.lead_id
    )
  );

DROP POLICY IF EXISTS company_users_export_fixture ON public.company_users;
CREATE POLICY company_users_export_fixture ON public.company_users
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
GRANT SELECT ON public.leads, public.lead_tags, public.lead_tag_assignments,
  public.lead_entries, public.lead_custom_fields, public.lead_custom_values, public.company_users
  TO authenticated;

\ir ../migrations/20261216211342_add_lead_tag_filter_mode_v2.sql
\ir ../migrations/20261216211354_add_lead_export_v2.sql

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
  fn record;
BEGIN
  SELECT proc.prosecdef, proc.proconfig
    INTO fn
  FROM pg_proc AS proc
  JOIN pg_namespace AS namespace ON namespace.oid = proc.pronamespace
  WHERE namespace.nspname = 'public'
    AND proc.proname = 'export_leads_page_v2';
  IF fn.prosecdef THEN
    RAISE EXCEPTION 'export_leads_page_v2 não pode ser SECURITY DEFINER';
  END IF;
  IF fn.proconfig::text NOT LIKE '%search_path=pg_catalog%' THEN
    RAISE EXCEPTION 'search_path inesperado: %', fn.proconfig;
  END IF;

  PERFORM pg_temp.expect_text('false',
    has_function_privilege('anon', 'public.export_leads_page_v2(uuid,text,text[],text,text,text,timestamptz,timestamptz,uuid[],text,timestamptz,timestamptz,integer,integer,boolean,boolean)', 'EXECUTE')::text,
    'anon sem EXECUTE');
  PERFORM pg_temp.expect_text('false',
    has_function_privilege('service_role', 'public.export_leads_count_v2(uuid,text,text[],text,text,text,timestamptz,timestamptz,uuid[],text,timestamptz)', 'EXECUTE')::text,
    'service_role sem EXECUTE');
  PERFORM pg_temp.expect_text('true',
    has_function_privilege('authenticated', 'public.export_leads_page_v2(uuid,text,text[],text,text,text,timestamptz,timestamptz,uuid[],text,timestamptz,timestamptz,integer,integer,boolean,boolean)', 'EXECUTE')::text,
    'authenticated com EXECUTE');
END $$;

INSERT INTO public.company_users (user_id, company_id, is_active, permissions)
VALUES ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', true, '{}'::jsonb);

INSERT INTO public.lead_tags (id, company_id, name) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Cliente'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '11111111-1111-4111-8111-111111111111', 'Interessado');

INSERT INTO public.leads (
  id, company_id, name, phone, email, phone_normalized, status, origin,
  responsible_user_id, created_at, company_name, company_cnpj, company_razao_social,
  company_telefone, company_email, company_site, company_cep, company_endereco,
  company_cidade, company_estado, utm_source, utm_medium, campanha, conjunto_anuncio,
  anuncio, is_over_plan
) VALUES
  (1, '11111111-1111-4111-8111-111111111111', 'Ana', '5511999998888', 'ana@example.com', '5511999998888', 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', '2026-01-02 10:00:00+00', 'M4', '01234567000199', 'M4 Digital Ltda',
   '1133334444', 'financeiro@m4.example', 'https://m4.example', '01310100', 'Rua A',
   'São Paulo', 'SP', 'google', 'cpc', 'campanha-a', 'conteudo-a', 'termo-a', false),
  (2, '11111111-1111-4111-8111-111111111111', 'Bruno', '5511888887777', 'bruno@example.com', '5511888887777', 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', '2026-06-01 12:00:00+00', 'M4', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
  (3, '11111111-1111-4111-8111-111111111111', 'Carla', NULL, NULL, NULL, 'novo', 'manual',
   '44444444-4444-4444-8444-444444444444', '2026-06-01 12:00:00+00', 'M4', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
  (4, '11111111-1111-4111-8111-111111111111', 'Apagado', NULL, NULL, NULL, 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', '2026-01-03 10:00:00+00', 'M4', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
  (5, '11111111-1111-4111-8111-111111111111', 'Sem data', NULL, NULL, NULL, 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', NULL, 'M4', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
  (6, '11111111-1111-4111-8111-111111111111', 'Futuro', NULL, NULL, NULL, 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', '2026-12-01 10:00:00+00', 'M4', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
  (7, '11111111-1111-4111-8111-111111111111', 'Restrito', '5511777776666', 'restrito@example.com', '5511777776666', 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', '2026-01-04 10:00:00+00', 'Empresa restrita', '99999999000199', 'Restrita Ltda',
   '1144445555', 'restrita@example.com', 'https://restrita.example', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true),
  (8, '22222222-2222-4222-8222-222222222222', 'Outra empresa', NULL, NULL, NULL, 'novo', 'manual',
   '33333333-3333-4333-8333-333333333333', '2026-01-04 10:00:00+00', 'Outra', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false),
  (9, '11111111-1111-4111-8111-111111111111', 'Sem responsável', NULL, NULL, NULL, 'novo', 'manual',
   NULL, '2026-01-05 10:00:00+00', 'M4', NULL, NULL,
   NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false);

UPDATE public.leads SET deleted_at = '2026-02-01 00:00:00+00' WHERE id = 4;

INSERT INTO public.lead_tag_assignments (lead_id, tag_id) VALUES
  (1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (2, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  (2, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

INSERT INTO public.lead_custom_fields (id, company_id)
VALUES
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '22222222-2222-4222-8222-222222222222');

INSERT INTO public.lead_custom_values (lead_id, field_id, value)
VALUES
  (1, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'valor tardio'),
  (1, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'valor de outra empresa');

INSERT INTO public.leads (id, company_id, name, responsible_user_id, created_at, is_over_plan)
SELECT 1000 + item, '11111111-1111-4111-8111-111111111111', 'Lote ' || item,
       '33333333-3333-4333-8333-333333333333',
       timestamptz '2025-01-01 00:00:00+00' + (item || ' seconds')::interval,
       false
FROM generate_series(1, 501) AS item;

GRANT EXECUTE ON FUNCTION pg_temp.expect_text(text, text, text) TO authenticated;
SELECT set_config('test.user_id', '33333333-3333-4333-8333-333333333333', false);
SELECT set_config('test.member_company_id', '11111111-1111-4111-8111-111111111111', false);
SELECT set_config('test.parent_company_id', '', false);
SELECT set_config('test.company_id', '11111111-1111-4111-8111-111111111111', false);
SELECT set_config('test.view_all', '1', false);
SET ROLE authenticated;

DO $$
DECLARE
  total bigint;
  as_of timestamptz;
  ids int[];
  page_count int;
  has_more boolean;
  phone text;
  email text;
  cnpj text;
  company_phone text;
  company_email text;
  company_name text;
  custom_value text;
  tags text;
  utm text;
BEGIN
  SELECT counted.total_count, counted.as_of
    INTO total, as_of
  FROM public.export_leads_count_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL,
    '2026-01-01 00:00:00+00', '2026-06-02 00:00:00+00',
    NULL, NULL, '2026-06-02 00:00:00+00'
  ) AS counted;
  PERFORM pg_temp.expect_text('5', total::text, 'contagem exclui apagado, sem data, futuro e outra empresa');

  SELECT array_agg(item.id ORDER BY item.created_at DESC, item.id DESC), bool_and(item.has_more)
    INTO ids, has_more
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL,
    '2026-01-01 00:00:00+00', '2026-06-02 00:00:00+00',
    NULL, NULL, as_of, NULL, NULL, 500
  ) AS item;
  PERFORM pg_temp.expect_text('{3,2,9,7,1}', ids::text, 'ordem created_at desc, id desc');
  PERFORM pg_temp.expect_text('false', has_more::text, 'página completa sem has_more');

  SELECT item.phone, item.email, item.company_cnpj, item.company_telefone, item.company_email, item.company_name
    INTO phone, email, cnpj, company_phone, company_email, company_name
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, '33333333-3333-4333-8333-333333333333',
    NULL, NULL, NULL, NULL, as_of, NULL, NULL, 500
  ) AS item
  WHERE item.id = 7;
  PERFORM pg_temp.expect_text('', coalesce(phone, ''), 'plano anula telefone');
  PERFORM pg_temp.expect_text('', coalesce(email, ''), 'plano anula e-mail');
  PERFORM pg_temp.expect_text('', coalesce(cnpj, ''), 'plano anula CNPJ');
  PERFORM pg_temp.expect_text('', coalesce(company_phone, ''), 'plano anula telefone da empresa');
  PERFORM pg_temp.expect_text('', coalesce(company_email, ''), 'plano anula e-mail da empresa');
  PERFORM pg_temp.expect_text('Empresa restrita', company_name, 'plano preserva o nome da empresa');

  SELECT item.tags, item.custom_values ->> 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', item.campanha
    INTO tags, custom_value, utm
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    'Ana', ARRAY['5511999998888']::text[], NULL, NULL, NULL,
    NULL, NULL, NULL, NULL, as_of, NULL, NULL, 500
  ) AS item;
  PERFORM pg_temp.expect_text('Cliente', tags, 'tags da empresa');
  PERFORM pg_temp.expect_text('valor tardio', custom_value, 'campo personalizado');
  PERFORM pg_temp.expect_text(
    '',
    COALESCE((
      SELECT item.custom_values ->> 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
      FROM public.export_leads_page_v2(
        '11111111-1111-4111-8111-111111111111',
        'Ana', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, as_of, NULL, NULL, 10
      ) AS item
      WHERE item.id = 1
    ), ''),
    'campo de outra empresa fica de fora'
  );
  PERFORM pg_temp.expect_text('campanha-a', utm, 'UTM canônico em campanha');

  SELECT counted.total_count INTO total
  FROM public.export_leads_count_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']::uuid[],
    'and', as_of
  ) AS counted;
  PERFORM pg_temp.expect_text('1', total::text, 'tags em E');

  SELECT counted.total_count INTO total
  FROM public.export_leads_count_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, 'unassigned', NULL, NULL, NULL, NULL, as_of
  ) AS counted;
  PERFORM pg_temp.expect_text('1', total::text, 'sem responsável');

  SELECT array_agg(item.id), bool_or(item.has_more) INTO ids, has_more
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL,
    '2026-06-01 12:00:00+00', '2026-06-01 12:00:00+00',
    NULL, NULL, as_of, NULL, NULL, 1
  ) AS item;
  PERFORM pg_temp.expect_text('{3}', ids::text, 'empate de data devolve o maior id');
  PERFORM pg_temp.expect_text('true', has_more::text, 'has_more com lote de 1');

  SELECT array_agg(item.id), bool_or(item.has_more) INTO ids, has_more
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL,
    '2026-06-01 12:00:00+00', '2026-06-01 12:00:00+00',
    NULL, NULL, as_of, '2026-06-01 12:00:00+00', 3, 1
  ) AS item;
  PERFORM pg_temp.expect_text('{2}', ids::text, 'cursor não repete o id 3');
  PERFORM pg_temp.expect_text('false', has_more::text, 'segunda página encerra');

  SELECT count(*), bool_or(item.has_more) INTO page_count, has_more
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL,
    '2025-01-01 00:00:00+00', '2025-01-02 00:00:00+00',
    NULL, NULL, '2025-12-31 00:00:00+00', NULL, NULL, 5000
  ) AS item;
  PERFORM pg_temp.expect_text('500', page_count::text, 'limite efetivo permanece 500');
  PERFORM pg_temp.expect_text('true', has_more::text, '501 registros deixam has_more');

  SELECT item.tags, item.custom_values->>'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  INTO tags, custom_value
  FROM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    'Ana', NULL, NULL, NULL, NULL, NULL, NULL,
    NULL, NULL, as_of, NULL, NULL, 10, false, false
  ) AS item
  WHERE item.id = 1;
  PERFORM pg_temp.expect_text('', COALESCE(tags, '<nulo>'), 'não agrega tags quando a coluna não foi selecionada');
  PERFORM pg_temp.expect_text('', COALESCE(custom_value, ''), 'não agrega campo personalizado quando a coluna não foi selecionada');
END $$;

DO $$
BEGIN
  PERFORM public.export_leads_page_v2(
    '22222222-2222-4222-8222-222222222222',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    '2026-06-02 00:00:00+00', NULL, NULL, 500
  );
  RAISE EXCEPTION 'outra empresa deveria falhar';
EXCEPTION
  WHEN insufficient_privilege THEN
    NULL;
END $$;

DO $$
BEGIN
  PERFORM public.export_leads_page_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
    NULL, NULL, NULL, 500
  );
  RAISE EXCEPTION 'página sem as_of deveria falhar';
EXCEPTION
  WHEN invalid_parameter_value THEN
    NULL;
END $$;

RESET ROLE;
UPDATE public.company_users
SET permissions = '{"export_leads": false}'::jsonb
WHERE user_id = '33333333-3333-4333-8333-333333333333';
SET ROLE authenticated;

DO $$
BEGIN
  PERFORM public.export_leads_count_v2(
    '11111111-1111-4111-8111-111111111111',
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  );
  RAISE EXCEPTION 'export_leads false deveria falhar';
EXCEPTION
  WHEN insufficient_privilege THEN
    NULL;
END $$;

RESET ROLE;
