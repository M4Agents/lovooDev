-- Índice único da execução Meta por empresa, fluxo, conexão e wamid.
--
-- CREATE INDEX CONCURRENTLY não pode rodar dentro de transação.
-- Aplicar fora de bloco BEGIN/COMMIT, com a migration runner que
-- preserve essa restrição. Não aplicar sem aprovação explícita:
-- o banco é compartilhado entre DEV e PROD.
--
-- Escopo: só linhas com trigger_data.channel = 'meta'.
-- Automações Uazapi e Instagram ficam fora do índice.
-- entity_type de automation_schedules não tem CHECK de valor;
-- meta_delay_resume e meta_delay_response_timeout cabem no texto
-- livre já usado por instagram_dm_received. O CHECK de status
-- permanece pending, processing, processed e failed.
--
-- Antes de aplicar, conferir que não há duplicata:
--   SELECT company_id, flow_id,
--          trigger_data->>'instance_id',
--          trigger_data->>'message_id',
--          count(*)
--   FROM public.automation_executions
--   WHERE trigger_data->>'channel' = 'meta'
--     AND trigger_data->>'message_id' IS NOT NULL
--     AND trigger_data->>'instance_id' IS NOT NULL
--   GROUP BY 1, 2, 3, 4
--   HAVING count(*) > 1;
--
-- Depois de aplicar, conferir:
--   SELECT indexdef FROM pg_indexes
--   WHERE indexname = 'idx_ae_meta_execution_dedup';
--
-- Não remover enquanto o dispatcher depender de 23505
-- para a recuperação com created=false.
-- Rollback, só sem processamento Meta dependente:
--   DROP INDEX CONCURRENTLY IF EXISTS public.idx_ae_meta_execution_dedup;

CREATE UNIQUE INDEX CONCURRENTLY idx_ae_meta_execution_dedup
  ON public.automation_executions (
    company_id,
    flow_id,
    (trigger_data->>'instance_id'),
    (trigger_data->>'message_id')
  )
  WHERE trigger_data->>'channel' = 'meta'
    AND trigger_data->>'instance_id' IS NOT NULL
    AND trigger_data->>'message_id' IS NOT NULL;
