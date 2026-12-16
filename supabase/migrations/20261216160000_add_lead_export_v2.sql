-- Exportação paginada de leads.
-- Aditiva: não altera exportações, listagens nem RPCs já publicadas.
-- Depende da migration de tags 20261216150000 e das funções
-- private.lead_member_company_ids e private.lead_parent_admin_company_ids
-- criadas em 20261105152944. Não concede USAGE em private.
--
-- Não foi aplicada no banco compartilhado.
--
-- O instante as_of nasce em clock_timestamp() na contagem e volta em
-- todas as páginas. created_at posterior a esse instante fica de fora.
-- created_at nulo também fica de fora da contagem e das páginas.
-- Em produção a coluna é NOT NULL; o filtro evita um cursor que não anda.
--
-- A paginação é created_at DESC, id DESC. O predicado do cursor é
-- estrito: o último registro devolvido não volta na página seguinte.
-- O limite interno é o pedido mais um, no máximo 501. A função devolve
-- até 500 e has_more calculado no banco.
--
-- Isso não é um snapshot transacional. A contagem e cada página são
-- leituras separadas. Duplicata, cursor parado e quantidade diferente
-- da contagem inicial são detectáveis. A troca de um lead por outro,
-- ou a alteração de um campo depois que a linha já foi lida, não é.
--
-- A página devolve o conjunto fixo de colunas escalares permitido.
-- p_include_tags e p_include_custom só evitam as agregações de tags e
-- campos personalizados quando o usuário não selecionou essas colunas.
-- Não há lista dinâmica de colunas. Cancelar a requisição HTTP no
-- cliente não prova que o PostgreSQL interrompeu a consulta.
--
-- export_leads ausente ou verdadeiro não bloqueia. Só false explícito
-- na membership ativa da empresa recusa. Quem não é membro nem admin
-- da empresa pai recebe 42501. A visibilidade da linha continua na RLS.
-- max_exports_per_day não é aplicado: não há contador persistido.
--
-- is_over_plan anula e-mail, telefone, CNPJ, telefone e e-mail da
-- empresa antes de a linha sair do banco. Campos personalizados não
-- entram nessa máscara porque a listagem também não os apaga.
-- As tags não entram no predicado por linha. A contagem e a página
-- juntam uma vez private.lead_ids_matching_tags. Os parâmetros de tag
-- do predicado escalar continuam na assinatura e não filtram sozinhos.
-- A agregação só inclui lead_custom_fields da mesma company_id do lead.
-- utm_source é varchar(255) e utm_medium é varchar; ambos saem como text.
-- O SELECT final de export_leads_page_v2 inclui company_name entre
-- tags e company_cnpj, na mesma posição do RETURNS TABLE.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('private.lead_matches_tag_mode(integer,uuid,uuid[],text)') IS NULL
     OR to_regprocedure('private.lead_ids_matching_tags(uuid,uuid[],text)') IS NULL
     OR to_regprocedure('private.lead_tag_ids_belong_to_company(uuid,uuid[])') IS NULL
     OR to_regprocedure('private.lead_member_company_ids()') IS NULL
     OR to_regprocedure('private.lead_parent_admin_company_ids()') IS NULL
  THEN
    RAISE EXCEPTION
      'aplique antes 20261216150000 e mantenha as funções de visibilidade de 20261105152944';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.lead_export_context(
  p_company_id uuid,
  p_responsible_user_id text,
  p_tag_ids uuid[],
  p_tag_mode text,
  p_as_of timestamptz,
  p_require_as_of boolean
)
RETURNS TABLE (
  as_of timestamptz,
  tag_mode text,
  empty_result boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_permissions jsonb;
  v_has_tags boolean;
BEGIN
  IF p_company_id IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Exportação não autorizada'
      USING ERRCODE = '42501';
  END IF;

  IF NOT (
    p_company_id IN (SELECT private.lead_member_company_ids())
    OR p_company_id IN (SELECT private.lead_parent_admin_company_ids())
  ) THEN
    RAISE EXCEPTION 'Exportação não autorizada para esta empresa'
      USING ERRCODE = '42501';
  END IF;

  -- company_users_select_own permite ao próprio usuário ler a sua linha.
  -- A função permanece INVOKER e não amplia esse privilégio.
  SELECT cu.permissions
  INTO v_permissions
  FROM public.company_users AS cu
  WHERE cu.user_id = auth.uid()
    AND cu.company_id = p_company_id
    AND cu.is_active IS TRUE;

  IF FOUND
     AND v_permissions ? 'export_leads'
     AND COALESCE((v_permissions ->> 'export_leads')::boolean, false) IS DISTINCT FROM TRUE
  THEN
    RAISE EXCEPTION 'Exportação de leads não permitida'
      USING ERRCODE = '42501';
  END IF;

  IF p_responsible_user_id IS NOT NULL
     AND p_responsible_user_id <> ''
     AND p_responsible_user_id <> 'unassigned'
     AND p_responsible_user_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    RAISE EXCEPTION 'invalid input syntax for type uuid: "%"', p_responsible_user_id
      USING ERRCODE = '22P02';
  END IF;

  v_has_tags := p_tag_ids IS NOT NULL AND pg_catalog.cardinality(p_tag_ids) > 0;
  IF v_has_tags AND p_tag_mode IS NOT NULL AND p_tag_mode NOT IN ('and', 'or') THEN
    RAISE EXCEPTION 'p_tag_mode inválido: %. Use and ou or.', p_tag_mode
      USING ERRCODE = '22023';
  END IF;

  IF p_require_as_of AND p_as_of IS NULL THEN
    RAISE EXCEPTION 'p_as_of é obrigatório'
      USING ERRCODE = '22023';
  END IF;

  as_of := COALESCE(p_as_of, pg_catalog.clock_timestamp());
  tag_mode := CASE WHEN v_has_tags THEN COALESCE(p_tag_mode, 'and') ELSE NULL END;
  empty_result := v_has_tags
    AND NOT private.lead_tag_ids_belong_to_company(p_company_id, p_tag_ids);
  RETURN NEXT;
END;
$$;

-- Nomes qualificados e sem SET search_path, no mesmo padrão das
-- auxiliares de tag, para o planejador poder inlineá-la. Isso não foi medido.
CREATE OR REPLACE FUNCTION private.lead_matches_export_filters(
  p_row_company_id uuid,
  p_deleted_at timestamptz,
  p_created_at timestamptz,
  p_row_status text,
  p_row_origin text,
  p_row_responsible uuid,
  p_row_name text,
  p_row_email text,
  p_row_phone text,
  p_row_company_name text,
  p_row_phone_normalized text,
  p_row_id integer,
  p_company_id uuid,
  p_as_of timestamptz,
  p_start timestamptz,
  p_end timestamptz,
  p_status text,
  p_origin text,
  p_responsible_user_id text,
  p_tag_ids uuid[],
  p_tag_mode text,
  p_search text,
  p_search_phone_variants text[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    p_row_company_id = p_company_id
    AND p_deleted_at IS NULL
    AND p_created_at IS NOT NULL
    AND p_as_of IS NOT NULL
    AND p_created_at <= p_as_of
    AND (p_start IS NULL OR p_created_at >= p_start)
    AND (p_end IS NULL OR p_created_at <= p_end)
    AND (p_status IS NULL OR p_status = '' OR p_row_status = p_status)
    AND (p_origin IS NULL OR p_origin = '' OR p_row_origin = p_origin)
    AND (
      CASE
        WHEN p_responsible_user_id IS NULL OR p_responsible_user_id = '' THEN TRUE
        WHEN p_responsible_user_id = 'unassigned' THEN p_row_responsible IS NULL
        ELSE p_row_responsible = p_responsible_user_id::uuid
      END
    )
    AND (
      p_search IS NULL
      OR p_search = ''
      OR p_row_name ILIKE '%' || p_search || '%'
      OR p_row_email ILIKE '%' || p_search || '%'
      OR p_row_phone ILIKE '%' || p_search || '%'
      OR p_row_company_name ILIKE '%' || p_search || '%'
      OR (
        COALESCE(pg_catalog.cardinality(p_search_phone_variants), 0) > 0
        AND p_row_phone_normalized = ANY (p_search_phone_variants)
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.export_leads_count_v2(
  p_company_id uuid,
  p_search text DEFAULT NULL,
  p_search_phone_variants text[] DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_origin text DEFAULT NULL,
  p_responsible_user_id text DEFAULT NULL,
  p_start timestamptz DEFAULT NULL,
  p_end timestamptz DEFAULT NULL,
  p_tag_ids uuid[] DEFAULT NULL,
  p_tag_mode text DEFAULT NULL,
  p_as_of timestamptz DEFAULT NULL
)
RETURNS TABLE (
  total_count bigint,
  as_of timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_context record;
BEGIN
  SELECT context.as_of, context.tag_mode, context.empty_result
  INTO v_context
  FROM private.lead_export_context(
    p_company_id,
    p_responsible_user_id,
    p_tag_ids,
    p_tag_mode,
    p_as_of,
    false
  ) AS context;

  IF v_context.empty_result THEN
    RETURN QUERY SELECT 0::bigint, v_context.as_of;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT pg_catalog.count(*)::bigint, v_context.as_of
  FROM public.leads AS lead
  WHERE private.lead_matches_export_filters(
    lead.company_id,
    lead.deleted_at,
    lead.created_at,
    lead.status,
    lead.origin,
    lead.responsible_user_id,
    lead.name,
    lead.email,
    lead.phone,
    lead.company_name,
    lead.phone_normalized,
    lead.id,
    p_company_id,
    v_context.as_of,
    p_start,
    p_end,
    p_status,
    p_origin,
    p_responsible_user_id,
    p_tag_ids,
    v_context.tag_mode,
    p_search,
    p_search_phone_variants
  )
  AND (
    p_tag_ids IS NULL
    OR pg_catalog.cardinality(p_tag_ids) = 0
    OR lead.id IN (
      SELECT matched.lead_id
      FROM private.lead_ids_matching_tags(
        p_company_id, p_tag_ids, v_context.tag_mode
      ) AS matched
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.export_leads_page_v2(
  p_company_id uuid,
  p_search text DEFAULT NULL,
  p_search_phone_variants text[] DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_origin text DEFAULT NULL,
  p_responsible_user_id text DEFAULT NULL,
  p_start timestamptz DEFAULT NULL,
  p_end timestamptz DEFAULT NULL,
  p_tag_ids uuid[] DEFAULT NULL,
  p_tag_mode text DEFAULT NULL,
  p_as_of timestamptz DEFAULT NULL,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id integer DEFAULT NULL,
  p_limit integer DEFAULT 500,
  p_include_tags boolean DEFAULT true,
  p_include_custom boolean DEFAULT true
)
RETURNS TABLE (
  id integer,
  created_at timestamptz,
  updated_at timestamptz,
  has_more boolean,
  name text,
  phone text,
  email text,
  interest text,
  status text,
  origin text,
  responsible_user_id uuid,
  tags text,
  company_name text,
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
  is_over_plan boolean,
  custom_values jsonb
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  v_context record;
  v_limit integer;
BEGIN
  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'cursor incompleto'
      USING ERRCODE = '22023';
  END IF;

  SELECT context.as_of, context.tag_mode, context.empty_result
  INTO v_context
  FROM private.lead_export_context(
    p_company_id,
    p_responsible_user_id,
    p_tag_ids,
    p_tag_mode,
    p_as_of,
    true
  ) AS context;

  IF v_context.empty_result THEN
    RETURN;
  END IF;

  v_limit := LEAST(500, GREATEST(1, COALESCE(p_limit, 500)));

  RETURN QUERY
  WITH candidate AS (
    SELECT
      lead.id,
      lead.created_at,
      lead.updated_at,
      lead.name,
      CASE WHEN lead.is_over_plan IS TRUE THEN NULL ELSE lead.phone END AS phone,
      CASE WHEN lead.is_over_plan IS TRUE THEN NULL ELSE lead.email END AS email,
      lead.interest,
      lead.status,
      lead.origin,
      lead.responsible_user_id,
      CASE
        WHEN p_include_tags IS TRUE THEN COALESCE((
          SELECT pg_catalog.string_agg(tag.name, ', ' ORDER BY tag.name)
          FROM public.lead_tag_assignments AS assignment
          JOIN public.lead_tags AS tag
            ON tag.id = assignment.tag_id
           AND tag.company_id = lead.company_id
          WHERE assignment.lead_id = lead.id
        ), '')
        ELSE ''
      END AS tags,
      lead.company_name,
      CASE WHEN lead.is_over_plan IS TRUE THEN NULL ELSE lead.company_cnpj END AS company_cnpj,
      lead.company_razao_social,
      CASE WHEN lead.is_over_plan IS TRUE THEN NULL ELSE lead.company_telefone END AS company_telefone,
      CASE WHEN lead.is_over_plan IS TRUE THEN NULL ELSE lead.company_email END AS company_email,
      lead.company_site,
      lead.company_cep,
      lead.company_endereco,
      lead.company_cidade,
      lead.company_estado,
      lead.utm_source::text,
      lead.utm_medium::text,
      lead.campanha,
      lead.conjunto_anuncio,
      lead.anuncio,
      COALESCE(lead.is_over_plan, false) AS is_over_plan,
      CASE
        WHEN p_include_custom IS TRUE THEN COALESCE((
          SELECT pg_catalog.jsonb_object_agg(value.field_id::text, to_jsonb(value.value))
          FROM public.lead_custom_values AS value
          JOIN public.lead_custom_fields AS field
            ON field.id = value.field_id
           AND field.company_id = lead.company_id
          WHERE value.lead_id = lead.id
        ), '{}'::jsonb)
        ELSE '{}'::jsonb
      END AS custom_values
    FROM public.leads AS lead
    WHERE private.lead_matches_export_filters(
      lead.company_id,
      lead.deleted_at,
      lead.created_at,
      lead.status,
      lead.origin,
      lead.responsible_user_id,
      lead.name,
      lead.email,
      lead.phone,
      lead.company_name,
      lead.phone_normalized,
      lead.id,
      p_company_id,
      v_context.as_of,
      p_start,
      p_end,
      p_status,
      p_origin,
      p_responsible_user_id,
      p_tag_ids,
      v_context.tag_mode,
      p_search,
      p_search_phone_variants
    )
    AND (
      p_tag_ids IS NULL
      OR pg_catalog.cardinality(p_tag_ids) = 0
      OR lead.id IN (
        SELECT matched.lead_id
        FROM private.lead_ids_matching_tags(
          p_company_id, p_tag_ids, v_context.tag_mode
        ) AS matched
      )
    )
    AND (
      p_cursor_created_at IS NULL
      OR lead.created_at < p_cursor_created_at
      OR (lead.created_at = p_cursor_created_at AND lead.id < p_cursor_id)
    )
    ORDER BY lead.created_at DESC, lead.id DESC
    LIMIT v_limit + 1
  ),
  numbered AS (
    SELECT
      candidate.*,
      pg_catalog.row_number() OVER (
        ORDER BY candidate.created_at DESC, candidate.id DESC
      ) AS export_row_number
    FROM candidate
  )
  SELECT
    numbered.id,
    numbered.created_at,
    numbered.updated_at,
    EXISTS (SELECT 1 FROM numbered AS extra WHERE extra.export_row_number = v_limit + 1),
    numbered.name,
    numbered.phone,
    numbered.email,
    numbered.interest,
    numbered.status,
    numbered.origin,
    numbered.responsible_user_id,
    numbered.tags,
    numbered.company_name,
    numbered.company_cnpj,
    numbered.company_razao_social,
    numbered.company_telefone,
    numbered.company_email,
    numbered.company_site,
    numbered.company_cep,
    numbered.company_endereco,
    numbered.company_cidade,
    numbered.company_estado,
    numbered.utm_source,
    numbered.utm_medium,
    numbered.campanha,
    numbered.conjunto_anuncio,
    numbered.anuncio,
    numbered.is_over_plan,
    numbered.custom_values
  FROM numbered
  WHERE numbered.export_row_number <= v_limit
  ORDER BY numbered.created_at DESC, numbered.id DESC;
END;
$$;

COMMENT ON FUNCTION public.export_leads_count_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz
) IS
  'Contagem da exportação de leads e instante de referência. Não substitui a listagem.';

COMMENT ON FUNCTION public.export_leads_page_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz, timestamptz, integer, integer, boolean, boolean
) IS
  'Página da exportação de leads por cursor. No máximo 500 linhas e has_more calculado no banco.';

REVOKE ALL ON FUNCTION private.lead_export_context(uuid, text, uuid[], text, timestamptz, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.lead_export_context(uuid, text, uuid[], text, timestamptz, boolean) FROM anon;
REVOKE ALL ON FUNCTION private.lead_export_context(uuid, text, uuid[], text, timestamptz, boolean) FROM authenticated;
REVOKE ALL ON FUNCTION private.lead_export_context(uuid, text, uuid[], text, timestamptz, boolean) FROM service_role;
GRANT EXECUTE ON FUNCTION private.lead_export_context(uuid, text, uuid[], text, timestamptz, boolean) TO authenticated;

REVOKE ALL ON FUNCTION private.lead_matches_export_filters(
  uuid, timestamptz, timestamptz, text, text, uuid, text, text, text, text, text, integer,
  uuid, timestamptz, timestamptz, timestamptz, text, text, text, uuid[], text, text, text[]
) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.lead_matches_export_filters(
  uuid, timestamptz, timestamptz, text, text, uuid, text, text, text, text, text, integer,
  uuid, timestamptz, timestamptz, timestamptz, text, text, text, uuid[], text, text, text[]
) FROM anon;
REVOKE ALL ON FUNCTION private.lead_matches_export_filters(
  uuid, timestamptz, timestamptz, text, text, uuid, text, text, text, text, text, integer,
  uuid, timestamptz, timestamptz, timestamptz, text, text, text, uuid[], text, text, text[]
) FROM authenticated;
REVOKE ALL ON FUNCTION private.lead_matches_export_filters(
  uuid, timestamptz, timestamptz, text, text, uuid, text, text, text, text, text, integer,
  uuid, timestamptz, timestamptz, timestamptz, text, text, text, uuid[], text, text, text[]
) FROM service_role;
GRANT EXECUTE ON FUNCTION private.lead_matches_export_filters(
  uuid, timestamptz, timestamptz, text, text, uuid, text, text, text, text, text, integer,
  uuid, timestamptz, timestamptz, timestamptz, text, text, text, uuid[], text, text, text[]
) TO authenticated;

REVOKE ALL ON FUNCTION public.export_leads_count_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.export_leads_count_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz
) FROM anon;
REVOKE ALL ON FUNCTION public.export_leads_count_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz
) FROM service_role;
REVOKE ALL ON FUNCTION public.export_leads_count_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz
) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.export_leads_count_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz
) TO authenticated;

REVOKE ALL ON FUNCTION public.export_leads_page_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz, timestamptz, integer, integer, boolean, boolean
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.export_leads_page_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz, timestamptz, integer, integer, boolean, boolean
) FROM anon;
REVOKE ALL ON FUNCTION public.export_leads_page_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz, timestamptz, integer, integer, boolean, boolean
) FROM service_role;
REVOKE ALL ON FUNCTION public.export_leads_page_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz, timestamptz, integer, integer, boolean, boolean
) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.export_leads_page_v2(
  uuid, text, text[], text, text, text, timestamptz, timestamptz, uuid[], text, timestamptz, timestamptz, integer, integer, boolean, boolean
) TO authenticated;

COMMIT;
