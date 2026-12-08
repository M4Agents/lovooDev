-- Este arquivo nao executa mais a suite.
-- A versao anterior habilitava a propria trava e podia aprovar RLS,
-- ACL, rollback e concorrencia sem comprovar o resultado.
--
-- Use:
--   bash supabase/tests/fase1/run_isolated.sh
--
-- Esse comando nao autoriza o proprio banco. Ele recusa seguir sem Docker
-- e sem publicacao em 127.0.0.1. Nao aponta para o Supabase compartilhado.

DO $$
BEGIN
  RAISE EXCEPTION
    'script antigo desativado. Use supabase/tests/fase1/run_isolated.sh';
END
$$;
