-- CONTINGÊNCIA. NÃO APLICAR sem aprovação específica.
-- Recusa a remoção enquanto existir auditoria.

DO $audit_rb$
BEGIN
  IF EXISTS (SELECT 1 FROM public.lead_name_recovery_audit) THEN
    RAISE EXCEPTION 'auditoria contem registros; nao remover';
  END IF;
  DROP POLICY IF EXISTS lead_name_recovery_audit_select ON public.lead_name_recovery_audit;
  DROP TABLE public.lead_name_recovery_audit;
END
$audit_rb$;
