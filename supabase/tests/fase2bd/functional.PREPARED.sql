-- PREPARED. Não executar no projeto compartilhado etzdsywunlpbgxkphuil.
-- Não é migration. Recusa a execução sem a opção explícita e não grava em tabelas reais.

BEGIN;

DO $prepared$
BEGIN
  IF current_setting('lovoo.allow_name_tests', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'teste funcional de nomes bloqueado';
  END IF;

  CREATE TEMP TABLE name_case (
    kind text PRIMARY KEY,
    stored_name text,
    incoming_name text,
    expected_name text
  ) ON COMMIT DROP;

  INSERT INTO name_case VALUES
    ('real_dot', 'Maria Silva', '.', 'Maria Silva'),
    ('real_empty', 'Maria Silva', '', 'Maria Silva'),
    ('real_numeric', 'Maria Silva', '12345', 'Maria Silva'),
    ('real_sem_nome', 'Maria Silva', 'Lead sem nome', 'Maria Silva'),
    ('placeholder_real', '.', 'José da Silva', 'José da Silva'),
    ('missing_real', NULL, 'Ângela Costa', 'Ângela Costa'),
    ('missing_none', NULL, '.', 'Lead WhatsApp'),
    ('real_to_real', 'Ana Maria', 'Ana Clara', 'Ana Clara');

  IF EXISTS (
    SELECT 1
    FROM name_case
    WHERE expected_name IS DISTINCT FROM CASE
      WHEN public.lead_name_is_real(stored_name)
           AND btrim(stored_name) IS DISTINCT FROM 'Lead sem nome'
           AND NOT (
             public.lead_name_is_real(incoming_name)
             AND btrim(incoming_name) IS DISTINCT FROM 'Lead sem nome'
           )
      THEN stored_name
      WHEN public.lead_name_is_real(incoming_name)
           AND btrim(incoming_name) IS DISTINCT FROM 'Lead sem nome'
      THEN incoming_name
      WHEN kind IN ('missing_none') THEN 'Lead WhatsApp'
      ELSE stored_name
    END
  ) THEN
    RAISE EXCEPTION 'classificação funcional divergente';
  END IF;
END
$prepared$;

ROLLBACK;
