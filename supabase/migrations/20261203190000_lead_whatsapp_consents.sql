-- Consentimento exclusivo da API Oficial Meta.
-- Não altera leads, conversas, mensagens nem a Uazapi.
-- O código em produção não lê esta tabela.

CREATE FUNCTION public.auth_user_can_manage_meta_whatsapp_consent(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.auth_user_is_company_manager_or_admin(p_company_id)
    OR EXISTS (
      SELECT 1
      FROM public.company_users
      WHERE user_id = auth.uid()
        AND company_id = p_company_id
        AND is_active = true
        AND role = 'seller'
    )
    OR public.auth_user_is_partner_for_company(p_company_id)
    OR public.auth_user_is_parent_admin(p_company_id);
$$;

CREATE FUNCTION public.auth_user_can_write_meta_whatsapp_consent(
  p_company_id uuid,
  p_lead_id integer
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.auth_user_can_manage_meta_whatsapp_consent(p_company_id)
    AND EXISTS (
      SELECT 1
      FROM public.leads l
      WHERE l.id = p_lead_id
        AND l.company_id = p_company_id
        AND (
          public.auth_user_is_company_manager_or_admin(p_company_id)
          OR public.auth_user_is_parent_admin(p_company_id)
          OR public.auth_user_is_partner_for_company(p_company_id)
          OR NOT public.auth_user_restricted_to_own_leads(p_company_id)
          OR l.responsible_user_id = auth.uid()
        )
    );
$$;

REVOKE ALL ON FUNCTION public.auth_user_can_manage_meta_whatsapp_consent(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_user_can_write_meta_whatsapp_consent(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_user_can_manage_meta_whatsapp_consent(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.auth_user_can_write_meta_whatsapp_consent(uuid, integer) TO authenticated;

CREATE FUNCTION public.enforce_meta_whatsapp_consent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  lead_company uuid;
  current_phone text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'whatsapp_consent_delete_forbidden';
  END IF;

  IF TG_OP = 'UPDATE'
     AND pg_trigger_depth() > 1
     AND NEW.lead_id IS NULL
     AND OLD.lead_id IS NOT NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.company_id IS NOT DISTINCT FROM OLD.company_id
     AND NEW.phone_digits IS NOT DISTINCT FROM OLD.phone_digits
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.source IS NOT DISTINCT FROM OLD.source
     AND NEW.evidence IS NOT DISTINCT FROM OLD.evidence
     AND NEW.granted_at IS NOT DISTINCT FROM OLD.granted_at
     AND NEW.granted_by IS NOT DISTINCT FROM OLD.granted_by
     AND NEW.revoked_at IS NOT DISTINCT FROM OLD.revoked_at
     AND NEW.revoked_by IS NOT DISTINCT FROM OLD.revoked_by
  THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'whatsapp_consent_actor_required';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.evidence := btrim(COALESCE(NEW.evidence, ''));
    IF NEW.status = 'revoked' THEN
      NEW.granted_at := NULL;
      NEW.granted_by := NULL;
      NEW.revoked_at := clock_timestamp();
      NEW.revoked_by := auth.uid();
    ELSE
      NEW.status := 'granted';
      NEW.granted_at := clock_timestamp();
      NEW.granted_by := auth.uid();
      NEW.revoked_at := NULL;
      NEW.revoked_by := NULL;
    END IF;

    SELECT l.company_id,
           regexp_replace(COALESCE(NULLIF(l.phone_normalized, ''), l.phone, ''), '\D', '', 'g')
      INTO lead_company, current_phone
      FROM public.leads l
     WHERE l.id = NEW.lead_id;

    IF lead_company IS DISTINCT FROM NEW.company_id
       OR current_phone IS DISTINCT FROM NEW.phone_digits THEN
      RAISE EXCEPTION 'whatsapp_consent_lead_mismatch';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status IS DISTINCT FROM 'granted' OR NEW.status IS DISTINCT FROM 'revoked' THEN
    RAISE EXCEPTION 'whatsapp_consent_immutable';
  END IF;

  NEW.id := OLD.id;
  NEW.company_id := OLD.company_id;
  NEW.lead_id := OLD.lead_id;
  NEW.phone_digits := OLD.phone_digits;
  NEW.source := OLD.source;
  NEW.evidence := OLD.evidence;
  NEW.granted_at := OLD.granted_at;
  NEW.granted_by := OLD.granted_by;
  NEW.revoked_at := clock_timestamp();
  NEW.revoked_by := auth.uid();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_meta_whatsapp_consent() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_meta_whatsapp_consent() TO authenticated;

CREATE TABLE public.lead_whatsapp_consents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  lead_id       integer REFERENCES public.leads(id) ON DELETE SET NULL,
  phone_digits  text NOT NULL,
  status        text NOT NULL,
  source        text NOT NULL,
  evidence      text NOT NULL,
  granted_at    timestamptz,
  granted_by    uuid,
  revoked_at    timestamptz,
  revoked_by    uuid,
  CONSTRAINT lead_whatsapp_consents_phone_chk
    CHECK (phone_digits ~ '^[1-9][0-9]{7,14}$'),
  CONSTRAINT lead_whatsapp_consents_status_chk
    CHECK (status IN ('granted', 'revoked')),
  CONSTRAINT lead_whatsapp_consents_source_chk
    CHECK (source IN ('operador', 'cadastro', 'documento')),
  CONSTRAINT lead_whatsapp_consents_evidence_chk
    CHECK (char_length(evidence) BETWEEN 3 AND 500),
  CONSTRAINT lead_whatsapp_consents_revocation_chk
    CHECK (
      (status = 'granted' AND revoked_at IS NULL AND revoked_by IS NULL AND granted_at IS NOT NULL AND granted_by IS NOT NULL)
      OR
      (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL)
    )
);

CREATE UNIQUE INDEX lead_whatsapp_consents_one_active_phone
  ON public.lead_whatsapp_consents (company_id, phone_digits)
  WHERE status = 'granted' AND lead_id IS NOT NULL;

CREATE INDEX lead_whatsapp_consents_send_lookup
  ON public.lead_whatsapp_consents (company_id, phone_digits, COALESCE(revoked_at, granted_at) DESC);

CREATE TRIGGER lead_whatsapp_consents_enforce
  BEFORE INSERT OR UPDATE OR DELETE ON public.lead_whatsapp_consents
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_meta_whatsapp_consent();

ALTER TABLE public.lead_whatsapp_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_whatsapp_consents FORCE ROW LEVEL SECURITY;

CREATE POLICY lead_whatsapp_consents_select
  ON public.lead_whatsapp_consents
  FOR SELECT
  TO authenticated
  USING (
    (
      lead_id IS NOT NULL
      AND public.auth_user_can_write_meta_whatsapp_consent(company_id, lead_id)
    )
    OR (
      lead_id IS NULL
      AND (
        public.auth_user_is_company_manager_or_admin(company_id)
        OR public.auth_user_is_parent_admin(company_id)
        OR public.auth_user_is_partner_for_company(company_id)
      )
    )
  );

CREATE POLICY lead_whatsapp_consents_insert
  ON public.lead_whatsapp_consents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.auth_user_can_write_meta_whatsapp_consent(company_id, lead_id)
  );

CREATE POLICY lead_whatsapp_consents_revoke
  ON public.lead_whatsapp_consents
  FOR UPDATE
  TO authenticated
  USING (
    lead_id IS NOT NULL
    AND public.auth_user_can_write_meta_whatsapp_consent(company_id, lead_id)
  )
  WITH CHECK (
    status = 'revoked'
    AND public.auth_user_can_write_meta_whatsapp_consent(company_id, lead_id)
  );

REVOKE ALL ON TABLE public.lead_whatsapp_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.lead_whatsapp_consents TO authenticated;

CREATE FUNCTION public.meta_whatsapp_phone_status(
  p_company_id uuid,
  p_lead_id integer,
  p_phone text
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT public.auth_user_can_write_meta_whatsapp_consent(p_company_id, p_lead_id) THEN 'forbidden'
    ELSE COALESCE((
      SELECT CASE
        WHEN c.status = 'revoked' THEN 'blocked'
        WHEN c.status = 'granted' AND c.lead_id = p_lead_id THEN 'granted'
        ELSE 'none'
      END
      FROM public.lead_whatsapp_consents c
      WHERE c.company_id = p_company_id
        AND c.phone_digits = p_phone
      ORDER BY COALESCE(c.revoked_at, c.granted_at) DESC,
               CASE WHEN c.status = 'revoked' THEN 0 ELSE 1 END
      LIMIT 1
    ), 'none')
  END;
$$;

REVOKE ALL ON FUNCTION public.meta_whatsapp_phone_status(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_whatsapp_phone_status(uuid, integer, text) TO authenticated;
