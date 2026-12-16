-- Filtro de tags da listagem de Leads com operador and/or.
-- Aditiva: não altera list_lead_ids_for_filters, get_lead_dashboard_stats
-- nem get_lead_reentries_list. A produção continua nessas funções até o
-- cliente novo ser publicado.
--
-- p_tag_mode ausente ou nulo permanece and.
-- Tag de outra empresa, tag nula ou company_id nulo invalidam o conjunto.
-- O resultado é lista vazia ou contadores zerados. Uma tag inválida não é
-- ignorada, para o OU não ampliar o conjunto.
--
-- Sem índice novo. A correspondência de tags monta uma vez o conjunto
-- de lead_id a partir de idx_lead_tag_assignments_tag_id e o junta aos
-- leads. private.lead_matches_tag_mode permanece disponível, mas as
-- RPCs não a chamam por linha.
--
-- As auxiliares ficam no schema private, que o PostgREST não expõe.
-- lead_tag_ids_belong_to_company e lead_matches_tag_mode são LANGUAGE sql
-- e SECURITY INVOKER, sem SET search_path: os nomes estão qualificados
-- (public e pg_catalog). lead_ids_matching_tags é plpgsql STABLE,
-- SECURITY INVOKER e search_path pg_catalog. Ela devolve o conjunto uma
-- vez; as RPCs fazem o semi-join e não a reavaliam por lead.
--
-- lead_tag_assignments não tem company_id. O isolamento da atribuição
-- junta public.lead_tags e exige tag.company_id = p_company_id.
-- Todo JOIN entre lead_entries e leads também exige
-- l.id = le.lead_id AND l.company_id = le.company_id.
--
-- As três RPCs definem search_path = pg_catalog e qualificam as tabelas.
-- Isso impede que uma tabela temporária homônima as sombreie.
-- plpgsql não é inlineado; o search_path dessas RPCs não muda esse fato.
--
-- USAGE em private já existe para anon e authenticated
-- (20261105152944). Este arquivo não repete GRANT USAGE e não concede
-- privilégio sobre as outras funções do schema.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.lead_tag_ids_belong_to_company(
  p_company_id uuid,
  p_tag_ids uuid[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    p_company_id IS NOT NULL
    AND (
      p_tag_ids IS NULL
      OR pg_catalog.cardinality(p_tag_ids) = 0
      OR (
        NOT EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(p_tag_ids) AS requested(tag_id)
          WHERE requested.tag_id IS NULL
        )
        AND (
          SELECT pg_catalog.count(DISTINCT requested.tag_id)
          FROM pg_catalog.unnest(p_tag_ids) AS requested(tag_id)
        ) = (
          SELECT pg_catalog.count(DISTINCT tag.id)
          FROM public.lead_tags AS tag
          WHERE tag.company_id = p_company_id
            AND tag.id = ANY (p_tag_ids)
        )
      )
    );
$$;

CREATE OR REPLACE FUNCTION private.lead_matches_tag_mode(
  p_lead_id integer,
  p_company_id uuid,
  p_tag_ids uuid[],
  p_tag_mode text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT CASE
    WHEN p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0 THEN TRUE
    WHEN p_tag_mode = 'or' THEN EXISTS (
      SELECT 1
      FROM public.lead_tag_assignments AS assignment
      JOIN public.lead_tags AS tag
        ON tag.id = assignment.tag_id
       AND tag.company_id = p_company_id
      WHERE assignment.lead_id = p_lead_id
        AND assignment.tag_id = ANY (p_tag_ids)
    )
    ELSE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(p_tag_ids) AS wanted(tag_id)
      WHERE wanted.tag_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.lead_tag_assignments AS assignment
          JOIN public.lead_tags AS tag
            ON tag.id = assignment.tag_id
           AND tag.company_id = p_company_id
          WHERE assignment.lead_id = p_lead_id
            AND assignment.tag_id = wanted.tag_id
        )
    )
    END;
$$;

-- Conjunto de leads da empresa que possuem as tags pedidas.
-- Executada uma vez por comando. OU devolve cada lead uma vez.
-- E exige todas as tags distintas do array. Tag de outra empresa
-- não entra, porque a junção exige tag.company_id.
CREATE OR REPLACE FUNCTION private.lead_ids_matching_tags(
  p_company_id uuid,
  p_tag_ids uuid[],
  p_tag_mode text
)
RETURNS TABLE (lead_id integer)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_company_id IS NULL
     OR p_tag_ids IS NULL
     OR pg_catalog.cardinality(p_tag_ids) = 0
  THEN
    RETURN;
  END IF;

  IF p_tag_mode = 'or' THEN
    RETURN QUERY
    SELECT assignment.lead_id
    FROM public.lead_tag_assignments AS assignment
    JOIN public.lead_tags AS tag
      ON tag.id = assignment.tag_id
     AND tag.company_id = p_company_id
    WHERE assignment.tag_id = ANY (p_tag_ids)
    GROUP BY assignment.lead_id;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT assignment.lead_id
  FROM public.lead_tag_assignments AS assignment
  JOIN public.lead_tags AS tag
    ON tag.id = assignment.tag_id
   AND tag.company_id = p_company_id
  WHERE assignment.tag_id = ANY (p_tag_ids)
  GROUP BY assignment.lead_id
  HAVING pg_catalog.count(DISTINCT assignment.tag_id) = (
    SELECT pg_catalog.count(DISTINCT wanted.tag_id)
    FROM pg_catalog.unnest(p_tag_ids) AS wanted(tag_id)
    WHERE wanted.tag_id IS NOT NULL
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_lead_ids_for_filters_v2(
  p_company_id uuid,
  p_tag_ids uuid[],
  p_start timestamptz,
  p_end timestamptz,
  p_status text,
  p_origin text,
  p_responsible_user_id text,
  p_search text,
  p_search_phone_variants text[],
  p_name text,
  p_phone text,
  p_phone_variants text[],
  p_email text,
  p_limit integer,
  p_offset integer,
  p_tag_mode text DEFAULT 'and'
)
RETURNS TABLE (lead_id integer, total_count bigint)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_limit integer;
  v_offset integer;
  v_mode text;
BEGIN
  IF p_tag_mode IS NOT NULL AND p_tag_mode NOT IN ('and', 'or') THEN
    RAISE EXCEPTION 'p_tag_mode inválido: %. Use and ou or.', p_tag_mode
      USING ERRCODE = '22023';
  END IF;
  v_mode := COALESCE(p_tag_mode, 'and');

  IF p_company_id IS NULL
     OR p_tag_ids IS NULL
     OR pg_catalog.cardinality(p_tag_ids) = 0
     OR NOT private.lead_tag_ids_belong_to_company(p_company_id, p_tag_ids)
  THEN
    RETURN QUERY SELECT NULL::integer, 0::bigint;
    RETURN;
  END IF;

  IF p_responsible_user_id IS NOT NULL
     AND p_responsible_user_id <> ''
     AND p_responsible_user_id <> 'unassigned'
     AND p_responsible_user_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    RAISE EXCEPTION 'invalid input syntax for type uuid: "%"', p_responsible_user_id
      USING ERRCODE = '22P02';
  END IF;

  v_limit := CASE
    WHEN p_limit IS NULL THEN 100
    WHEN p_limit < 0 THEN 0
    WHEN p_limit > 100 THEN 100
    ELSE p_limit
  END;

  v_offset := CASE
    WHEN p_offset IS NULL OR p_offset < 0 THEN 0
    ELSE p_offset
  END;

  RETURN QUERY
  WITH filtered AS (
    SELECT lead.id, lead.created_at
    FROM public.leads AS lead
    WHERE lead.company_id = p_company_id
      AND lead.deleted_at IS NULL
      AND (p_start IS NULL OR lead.created_at >= p_start)
      AND (p_end IS NULL OR lead.created_at <= p_end)
      AND (p_status IS NULL OR p_status = '' OR lead.status = p_status)
      AND (p_origin IS NULL OR p_origin = '' OR lead.origin = p_origin)
      AND (
        CASE
          WHEN p_responsible_user_id IS NULL
            THEN TRUE
          WHEN p_responsible_user_id = ''
            THEN TRUE
          WHEN p_responsible_user_id = 'unassigned'
            THEN lead.responsible_user_id IS NULL
          ELSE
            lead.responsible_user_id = p_responsible_user_id::uuid
        END
      )
      AND lead.id IN (
        SELECT matched.lead_id
        FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
      )
      AND (
        p_search IS NULL OR p_search = ''
        OR lead.name ILIKE '%' || p_search || '%'
        OR lead.email ILIKE '%' || p_search || '%'
        OR lead.phone ILIKE '%' || p_search || '%'
        OR lead.company_name ILIKE '%' || p_search || '%'
        OR (
          coalesce(pg_catalog.cardinality(p_search_phone_variants), 0) > 0
          AND lead.phone_normalized = ANY (p_search_phone_variants)
        )
      )
      AND (p_name IS NULL OR p_name = '' OR lead.name ILIKE '%' || p_name || '%')
      AND (
        p_phone IS NULL OR p_phone = ''
        OR lead.phone ILIKE '%' || p_phone || '%'
        OR (
          coalesce(pg_catalog.cardinality(p_phone_variants), 0) > 0
          AND lead.phone_normalized = ANY (p_phone_variants)
        )
      )
      AND (p_email IS NULL OR p_email = '' OR lead.email ILIKE '%' || p_email || '%')
  ),
  counted AS (
    SELECT count(*)::bigint AS total_count
    FROM filtered
  ),
  page AS (
    SELECT filtered.id, filtered.created_at
    FROM filtered
    ORDER BY filtered.created_at DESC, filtered.id DESC
    LIMIT v_limit
    OFFSET v_offset
  )
  SELECT page.id, counted.total_count
  FROM counted
  LEFT JOIN page ON true
  ORDER BY page.created_at DESC, page.id DESC;
END;
$$;


CREATE OR REPLACE FUNCTION public.get_lead_dashboard_stats_v2(
  p_company_id            UUID,
  p_start_date            TIMESTAMPTZ DEFAULT NULL,
  p_end_date              TIMESTAMPTZ DEFAULT NULL,
  p_tag_ids               UUID[]      DEFAULT NULL,
  p_status                TEXT        DEFAULT NULL,
  p_origin                TEXT        DEFAULT NULL,
  p_responsible_user_id   TEXT        DEFAULT NULL,
  p_tag_mode              TEXT        DEFAULT 'and'
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_total_leads         BIGINT;
  v_total_entries       BIGINT;
  v_new_leads           BIGINT;
  v_reentry_leads       BIGINT;
  v_filter_unassigned   BOOLEAN;
  v_responsible_uuid    UUID;
  v_mode                TEXT;
BEGIN
  IF p_tag_mode IS NOT NULL AND p_tag_mode NOT IN ('and', 'or') THEN
    RAISE EXCEPTION 'p_tag_mode inválido: %. Use and ou or.', p_tag_mode
      USING ERRCODE = '22023';
  END IF;
  v_mode := COALESCE(p_tag_mode, 'and');

  IF p_company_id IS NULL
     OR NOT private.lead_tag_ids_belong_to_company(p_company_id, p_tag_ids) THEN
    RETURN jsonb_build_object(
      'total_leads', 0,
      'total_entries', 0,
      'new_leads', 0,
      'reentry_leads', 0
    );
  END IF;

  v_filter_unassigned := (p_responsible_user_id IS NOT NULL AND p_responsible_user_id = 'unassigned');
  v_responsible_uuid := NULL;
  IF p_responsible_user_id IS NOT NULL AND NOT v_filter_unassigned THEN
    v_responsible_uuid := p_responsible_user_id::UUID;
  END IF;

  -- ── Total de identidades únicas ativas ───────────────────────────────────
  SELECT COUNT(*)
    INTO v_total_leads
    FROM public.leads l
   WHERE l.company_id = p_company_id
     AND l.deleted_at IS NULL
     AND (p_status IS NULL OR l.status = p_status)
     AND (p_origin IS NULL OR l.origin = p_origin)
     AND (
       p_responsible_user_id IS NULL
       OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
       OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
     )
     AND (
       p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
       OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
     );

  -- ── Entradas no período (com todos os filtros) ───────────────────────────
  IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL THEN

    SELECT COUNT(*)
      INTO v_total_entries
      FROM public.lead_entries le
      JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
     WHERE le.company_id = p_company_id
       AND l.deleted_at  IS NULL
       AND le.created_at >= p_start_date
       AND le.created_at <= p_end_date
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_origin IS NULL OR l.origin = p_origin)
       AND (
         p_responsible_user_id IS NULL
         OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
         OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
       )
       AND (
         p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
         OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
       );

    SELECT COUNT(*)
      INTO v_new_leads
      FROM (
        SELECT le.lead_id
          FROM public.lead_entries le
          JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
         WHERE le.company_id = p_company_id
           AND l.deleted_at  IS NULL
           AND (p_status IS NULL OR l.status = p_status)
           AND (p_origin IS NULL OR l.origin = p_origin)
           AND (
             p_responsible_user_id IS NULL
             OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
             OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
           )
           AND (
             p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
             OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
           )
         GROUP BY le.lead_id
        HAVING MIN(le.created_at) >= p_start_date
           AND MIN(le.created_at) <= p_end_date
      ) sub;

    SELECT COUNT(DISTINCT le.lead_id)
      INTO v_reentry_leads
      FROM public.lead_entries le
      JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
     WHERE le.company_id = p_company_id
       AND l.deleted_at  IS NULL
       AND le.created_at >= p_start_date
       AND le.created_at <= p_end_date
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_origin IS NULL OR l.origin = p_origin)
       AND (
         p_responsible_user_id IS NULL
         OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
         OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
       )
       AND (
         p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
         OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
       )
       AND EXISTS (
         SELECT 1 FROM public.lead_entries le2
          WHERE le2.company_id = le.company_id
            AND le2.lead_id    = le.lead_id
            AND le2.created_at < p_start_date
       );

  ELSIF p_start_date IS NOT NULL THEN

    SELECT COUNT(*)
      INTO v_total_entries
      FROM public.lead_entries le
      JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
     WHERE le.company_id = p_company_id
       AND l.deleted_at  IS NULL
       AND le.created_at >= p_start_date
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_origin IS NULL OR l.origin = p_origin)
       AND (
         p_responsible_user_id IS NULL
         OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
         OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
       )
       AND (
         p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
         OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
       );

    SELECT COUNT(*)
      INTO v_new_leads
      FROM (
        SELECT le.lead_id
          FROM public.lead_entries le
          JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
         WHERE le.company_id = p_company_id
           AND l.deleted_at  IS NULL
           AND (p_status IS NULL OR l.status = p_status)
           AND (p_origin IS NULL OR l.origin = p_origin)
           AND (
             p_responsible_user_id IS NULL
             OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
             OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
           )
           AND (
             p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
             OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
           )
         GROUP BY le.lead_id
        HAVING MIN(le.created_at) >= p_start_date
      ) sub;

    SELECT COUNT(DISTINCT le.lead_id)
      INTO v_reentry_leads
      FROM public.lead_entries le
      JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
     WHERE le.company_id = p_company_id
       AND l.deleted_at  IS NULL
       AND le.created_at >= p_start_date
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_origin IS NULL OR l.origin = p_origin)
       AND (
         p_responsible_user_id IS NULL
         OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
         OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
       )
       AND (
         p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
         OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
       )
       AND EXISTS (
         SELECT 1 FROM public.lead_entries le2
          WHERE le2.company_id = le.company_id
            AND le2.lead_id    = le.lead_id
            AND le2.created_at < p_start_date
       );

  ELSE
    SELECT COUNT(*)
      INTO v_total_entries
      FROM public.lead_entries le
      JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
     WHERE le.company_id = p_company_id
       AND l.deleted_at  IS NULL
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_origin IS NULL OR l.origin = p_origin)
       AND (
         p_responsible_user_id IS NULL
         OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
         OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
       )
       AND (
         p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
         OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
       );

    v_new_leads := v_total_leads;

    SELECT COUNT(*)
      INTO v_reentry_leads
      FROM (
        SELECT le.lead_id
          FROM public.lead_entries le
          JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
         WHERE le.company_id = p_company_id
           AND l.deleted_at  IS NULL
           AND (p_status IS NULL OR l.status = p_status)
           AND (p_origin IS NULL OR l.origin = p_origin)
           AND (
             p_responsible_user_id IS NULL
             OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
             OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
           )
           AND (
             p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
             OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
           )
         GROUP BY le.lead_id
        HAVING COUNT(*) > 1
      ) sub;
  END IF;

  RETURN jsonb_build_object(
    'total_leads',    v_total_leads,
    'total_entries',  v_total_entries,
    'new_leads',      v_new_leads,
    'reentry_leads',  v_reentry_leads
  );
END;
$$;


-- ──────────────────────────────────────────────────────────────────────────────
-- 2. get_lead_reentries_list
-- ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_lead_reentries_list_v2(
  p_company_id            UUID,
  p_start_date            TIMESTAMPTZ DEFAULT NULL,
  p_end_date              TIMESTAMPTZ DEFAULT NULL,
  p_tag_ids               UUID[]      DEFAULT NULL,
  p_limit                 INT         DEFAULT 100,
  p_offset                INT         DEFAULT 0,
  p_status                TEXT        DEFAULT NULL,
  p_origin                TEXT        DEFAULT NULL,
  p_responsible_user_id   TEXT        DEFAULT NULL,
  p_tag_mode              TEXT        DEFAULT 'and'
)
RETURNS TABLE (
  lead_id        INT,
  lead_name      TEXT,
  lead_phone     TEXT,
  lead_email     TEXT,
  reentry_count  BIGINT,
  last_entry_at  TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  v_filter_unassigned BOOLEAN;
  v_responsible_uuid  UUID;
  v_mode              TEXT;
BEGIN
  IF p_tag_mode IS NOT NULL AND p_tag_mode NOT IN ('and', 'or') THEN
    RAISE EXCEPTION 'p_tag_mode inválido: %. Use and ou or.', p_tag_mode
      USING ERRCODE = '22023';
  END IF;
  v_mode := COALESCE(p_tag_mode, 'and');

  IF p_company_id IS NULL
     OR NOT private.lead_tag_ids_belong_to_company(p_company_id, p_tag_ids) THEN
    RETURN;
  END IF;

  v_filter_unassigned := (p_responsible_user_id IS NOT NULL AND p_responsible_user_id = 'unassigned');
  v_responsible_uuid := NULL;
  IF p_responsible_user_id IS NOT NULL AND NOT v_filter_unassigned THEN
    v_responsible_uuid := p_responsible_user_id::UUID;
  END IF;

  IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL THEN
    RETURN QUERY
    SELECT
      l.id::INT,
      l.name::TEXT,
      l.phone::TEXT,
      l.email::TEXT,
      COUNT(le.id)::BIGINT   AS reentry_count,
      MAX(le.created_at)     AS last_entry_at
    FROM public.lead_entries le
    JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
   WHERE le.company_id = p_company_id
     AND l.deleted_at  IS NULL
     AND le.created_at >= p_start_date
     AND le.created_at <= p_end_date
     AND (p_status IS NULL OR l.status = p_status)
     AND (p_origin IS NULL OR l.origin = p_origin)
     AND (
       p_responsible_user_id IS NULL
       OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
       OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
     )
     AND EXISTS (
       SELECT 1 FROM public.lead_entries le2
        WHERE le2.company_id = le.company_id
          AND le2.lead_id    = le.lead_id
          AND le2.created_at < p_start_date
     )
     AND (
       p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
       OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
     )
   GROUP BY l.id, l.name, l.phone, l.email
   ORDER BY reentry_count DESC, last_entry_at DESC, l.id DESC
   LIMIT  p_limit
   OFFSET p_offset;

  ELSIF p_start_date IS NOT NULL THEN
    RETURN QUERY
    SELECT
      l.id::INT,
      l.name::TEXT,
      l.phone::TEXT,
      l.email::TEXT,
      COUNT(le.id)::BIGINT   AS reentry_count,
      MAX(le.created_at)     AS last_entry_at
    FROM public.lead_entries le
    JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
   WHERE le.company_id = p_company_id
     AND l.deleted_at  IS NULL
     AND le.created_at >= p_start_date
     AND (p_status IS NULL OR l.status = p_status)
     AND (p_origin IS NULL OR l.origin = p_origin)
     AND (
       p_responsible_user_id IS NULL
       OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
       OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
     )
     AND EXISTS (
       SELECT 1 FROM public.lead_entries le2
        WHERE le2.company_id = le.company_id
          AND le2.lead_id    = le.lead_id
          AND le2.created_at < p_start_date
     )
     AND (
       p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
       OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
     )
   GROUP BY l.id, l.name, l.phone, l.email
   ORDER BY reentry_count DESC, last_entry_at DESC, l.id DESC
   LIMIT  p_limit
   OFFSET p_offset;

  ELSE
    RETURN QUERY
    SELECT
      l.id::INT,
      l.name::TEXT,
      l.phone::TEXT,
      l.email::TEXT,
      (COUNT(le.id) - 1)::BIGINT  AS reentry_count,
      MAX(le.created_at)          AS last_entry_at
    FROM public.lead_entries le
    JOIN public.leads l ON l.id = le.lead_id AND l.company_id = le.company_id
   WHERE le.company_id = p_company_id
     AND l.deleted_at  IS NULL
     AND (p_status IS NULL OR l.status = p_status)
     AND (p_origin IS NULL OR l.origin = p_origin)
     AND (
       p_responsible_user_id IS NULL
       OR (v_filter_unassigned AND l.responsible_user_id IS NULL)
       OR (v_responsible_uuid IS NOT NULL AND l.responsible_user_id = v_responsible_uuid)
     )
     AND (
       p_tag_ids IS NULL OR pg_catalog.cardinality(p_tag_ids) = 0
       OR l.id IN (
         SELECT matched.lead_id
         FROM private.lead_ids_matching_tags(p_company_id, p_tag_ids, v_mode) AS matched
       )
     )
   GROUP BY l.id, l.name, l.phone, l.email
   HAVING COUNT(le.id) > 1
   ORDER BY reentry_count DESC, last_entry_at DESC, l.id DESC
   LIMIT  p_limit
   OFFSET p_offset;
  END IF;

END;
$$;


-- EXECUTE apenas nas funções deste arquivo. authenticated chama as
-- auxiliares porque as RPCs são SECURITY INVOKER. anon e service_role
-- não recebem EXECUTE. O USAGE já existente do schema não é alterado.
REVOKE ALL ON FUNCTION private.lead_tag_ids_belong_to_company(uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.lead_tag_ids_belong_to_company(uuid, uuid[]) FROM anon;
REVOKE ALL ON FUNCTION private.lead_tag_ids_belong_to_company(uuid, uuid[]) FROM authenticated;
REVOKE ALL ON FUNCTION private.lead_tag_ids_belong_to_company(uuid, uuid[]) FROM service_role;
GRANT EXECUTE ON FUNCTION private.lead_tag_ids_belong_to_company(uuid, uuid[]) TO authenticated;

REVOKE ALL ON FUNCTION private.lead_matches_tag_mode(integer, uuid, uuid[], text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.lead_matches_tag_mode(integer, uuid, uuid[], text) FROM anon;
REVOKE ALL ON FUNCTION private.lead_matches_tag_mode(integer, uuid, uuid[], text) FROM authenticated;
REVOKE ALL ON FUNCTION private.lead_matches_tag_mode(integer, uuid, uuid[], text) FROM service_role;
GRANT EXECUTE ON FUNCTION private.lead_matches_tag_mode(integer, uuid, uuid[], text) TO authenticated;

REVOKE ALL ON FUNCTION private.lead_ids_matching_tags(uuid, uuid[], text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.lead_ids_matching_tags(uuid, uuid[], text) FROM anon;
REVOKE ALL ON FUNCTION private.lead_ids_matching_tags(uuid, uuid[], text) FROM authenticated;
REVOKE ALL ON FUNCTION private.lead_ids_matching_tags(uuid, uuid[], text) FROM service_role;
GRANT EXECUTE ON FUNCTION private.lead_ids_matching_tags(uuid, uuid[], text) TO authenticated;

REVOKE ALL ON FUNCTION public.list_lead_ids_for_filters_v2(
  uuid, uuid[], timestamptz, timestamptz, text, text, text, text, text[], text, text, text[], text, integer, integer, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_lead_ids_for_filters_v2(
  uuid, uuid[], timestamptz, timestamptz, text, text, text, text, text[], text, text, text[], text, integer, integer, text
) FROM anon;
REVOKE ALL ON FUNCTION public.list_lead_ids_for_filters_v2(
  uuid, uuid[], timestamptz, timestamptz, text, text, text, text, text[], text, text, text[], text, integer, integer, text
) FROM service_role;
REVOKE ALL ON FUNCTION public.list_lead_ids_for_filters_v2(
  uuid, uuid[], timestamptz, timestamptz, text, text, text, text, text[], text, text, text[], text, integer, integer, text
) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.list_lead_ids_for_filters_v2(
  uuid, uuid[], timestamptz, timestamptz, text, text, text, text, text[], text, text, text[], text, integer, integer, text
) TO authenticated;

REVOKE ALL ON FUNCTION public.get_lead_dashboard_stats_v2(uuid, timestamptz, timestamptz, uuid[], text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_lead_dashboard_stats_v2(uuid, timestamptz, timestamptz, uuid[], text, text, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.get_lead_dashboard_stats_v2(uuid, timestamptz, timestamptz, uuid[], text, text, text, text) FROM service_role;
REVOKE ALL ON FUNCTION public.get_lead_dashboard_stats_v2(uuid, timestamptz, timestamptz, uuid[], text, text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_lead_dashboard_stats_v2(uuid, timestamptz, timestamptz, uuid[], text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_lead_reentries_list_v2(uuid, timestamptz, timestamptz, uuid[], integer, integer, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_lead_reentries_list_v2(uuid, timestamptz, timestamptz, uuid[], integer, integer, text, text, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.get_lead_reentries_list_v2(uuid, timestamptz, timestamptz, uuid[], integer, integer, text, text, text, text) FROM service_role;
REVOKE ALL ON FUNCTION public.get_lead_reentries_list_v2(uuid, timestamptz, timestamptz, uuid[], integer, integer, text, text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_lead_reentries_list_v2(uuid, timestamptz, timestamptz, uuid[], integer, integer, text, text, text, text) TO authenticated;

COMMIT;
