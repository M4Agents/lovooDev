CREATE TABLE public.lead_name_recovery_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  lead_id integer NOT NULL,
  batch_id uuid NOT NULL,
  phase text NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  previous_name text,
  applied_name text,
  source text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lead_name_recovery_audit_phase_check CHECK (phase IN ('before', 'after')),
  CONSTRAINT lead_name_recovery_audit_entity_check CHECK (entity IN ('lead', 'contact', 'conversation'))
);

CREATE INDEX lead_name_recovery_audit_company_lead_idx
  ON public.lead_name_recovery_audit (company_id, lead_id);

CREATE INDEX lead_name_recovery_audit_batch_idx
  ON public.lead_name_recovery_audit (batch_id);

ALTER TABLE public.lead_name_recovery_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_name_recovery_audit FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.lead_name_recovery_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.lead_name_recovery_audit TO authenticated;

CREATE POLICY lead_name_recovery_audit_select
ON public.lead_name_recovery_audit
FOR SELECT
TO authenticated
USING (
  (SELECT public.auth_user_is_platform_admin())
  OR public.auth_user_is_company_member(company_id)
);

COMMENT ON TABLE public.lead_name_recovery_audit IS
  'Auditoria da recuperacao de nomes. Leitura restrita ao membro ativo da empresa ou ao administrador da plataforma.';
