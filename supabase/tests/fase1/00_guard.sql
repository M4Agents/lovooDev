-- Protecao complementar. Nao autoriza a propria execucao.
-- O executor so define lovoo.allow_fase1_isolated_tests depois de
-- comprovar host, porta publicada em loopback, container e versao.

DO $guard$
BEGIN
  IF current_setting('lovoo.allow_fase1_isolated_tests', true) IS DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION
      'recusado: autorizacao externa ausente. O script de teste nao habilita essa configuracao.';
  END IF;

  IF current_database() IS DISTINCT FROM 'fase1_discard'
     AND current_database() IS DISTINCT FROM 'fase1_atomic' THEN
    RAISE EXCEPTION 'recusado: banco % nao faz parte do ambiente descartavel', current_database();
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_settings
    WHERE setting ILIKE '%etzdsywunlpbgxkphuil%'
       OR setting ILIKE '%supabase.co%'
  ) THEN
    RAISE EXCEPTION 'recusado: configuracao do projeto compartilhado detectada';
  END IF;

  IF to_regclass('public.companies') IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.companies
       WHERE id NOT IN (
         '11111111-1111-4111-8111-111111111111',
         '22222222-2222-4222-8222-222222222222'
       )
     )
  THEN
    RAISE EXCEPTION 'recusado: empresa fora do conjunto ficticio';
  END IF;
END;
$guard$;
