-- Remove a tabela somente quando ela não tem operações.
-- Não apaga objetos do bucket, não altera policies e não mexe em meta_messages.
-- Se houver qualquer linha, a execução inteira falha e a tabela permanece.

DO $$
DECLARE
  row_count bigint;
BEGIN
  IF to_regclass('public.meta_outbound_media_operations') IS NULL THEN
    RAISE NOTICE 'tabela ausente';
    RETURN;
  END IF;

  SELECT count(*) INTO row_count
  FROM public.meta_outbound_media_operations;

  IF row_count <> 0 THEN
    RAISE EXCEPTION 'rollback recusado: meta_outbound_media_operations possui % operacoes', row_count;
  END IF;

  DROP TABLE public.meta_outbound_media_operations;
END $$;
