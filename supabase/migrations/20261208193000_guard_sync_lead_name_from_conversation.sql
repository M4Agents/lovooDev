-- Fase 1 da integridade de nomes.
-- Impede que sync_lead_name_from_conversation() copie um placeholder
-- de chat_conversations.contact_name para leads.name.
--
-- Nao altera a trigger, a funcao reversa, lead_name_is_real,
-- lead_name_is_placeholder, grants, owner nem search_path.
-- Nao atualiza linhas existentes.
--
-- A versao historica 20260330213325 permanece apenas na registry do
-- Supabase e nao e reaplicada. O corpo anterior, lido do banco em
-- 2026-12-08, esta em
-- supabase/rollback/20261208193000_guard_sync_lead_name_from_conversation.DO_NOT_APPLY.sql.
-- Esse arquivo nao faz parte do runner de migrations.
--
-- Alteracoes, separadas de proposito:
-- 1. Guarda funcional: AND public.lead_name_is_real(NEW.contact_name).
--    As condicoes anteriores de lead_id, company_id, telefone e nome
--    anterior da conversa permanecem.
-- 2. Qualificacao de schema: UPDATE public.leads. A relacao leads
--    existe somente em public. A funcao ativa nao define search_path,
--    entao o nome qualificado evita resolucao ambigua. search_path
--    continua sem SET.

DO $deps$
BEGIN
  IF to_regprocedure('public.lead_name_is_real(text)') IS NULL THEN
    RAISE EXCEPTION
      'public.lead_name_is_real(text) ausente. Aplique 20261021133000 antes desta correcao.';
  END IF;

  IF to_regprocedure('public.lead_name_is_placeholder(text)') IS NULL THEN
    RAISE EXCEPTION
      'public.lead_name_is_placeholder(text) ausente. Aplique 20261021133000 antes desta correcao.';
  END IF;
END;
$deps$;

CREATE OR REPLACE FUNCTION public.sync_lead_name_from_conversation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
AS $function$
BEGIN
  -- Sincronizar leads.name quando contact_name muda para um valor real.
  IF NEW.lead_id IS NOT NULL
     AND NEW.contact_name IS NOT NULL
     AND TRIM(NEW.contact_name) != ''
     AND (OLD.contact_name IS DISTINCT FROM NEW.contact_name)
     AND public.lead_name_is_real(NEW.contact_name)
  THEN
    UPDATE public.leads
    SET name = NEW.contact_name,
        updated_at = NOW()
    WHERE id = NEW.lead_id
      AND company_id = NEW.company_id
      AND (
        -- Nome atual e so o telefone (generico, criado na migracao)
        name = NEW.contact_phone
        -- OU nome atual era o contact_name anterior (atualizar progressivamente)
        OR (OLD.contact_name IS NOT NULL AND name = OLD.contact_name)
      );
  END IF;

  RETURN NEW;
END;
$function$;

DO $trigger$
DECLARE
  v_trigger oid;
  v_cols text[];
  v_enabled "char";
  v_tgtype smallint;
  v_when_absent boolean;
  v_function_ok boolean;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
      AND NOT t.tgisinternal
      AND NOT (n.nspname = 'public' AND c.relname = 'chat_conversations')
  ) THEN
    RAISE EXCEPTION
      'trg_sync_lead_name_from_conversation existe fora de public.chat_conversations. Migration interrompida sem recriar a trigger.';
  END IF;

  SELECT t.oid
    INTO v_trigger
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE t.tgname = 'trg_sync_lead_name_from_conversation'
    AND NOT t.tgisinternal
    AND n.nspname = 'public'
    AND c.relname = 'chat_conversations';

  IF v_trigger IS NULL THEN
    EXECUTE $ddl$
      CREATE TRIGGER trg_sync_lead_name_from_conversation
      AFTER UPDATE OF contact_name ON public.chat_conversations
      FOR EACH ROW
      EXECUTE FUNCTION public.sync_lead_name_from_conversation()
    $ddl$;
    RETURN;
  END IF;

  SELECT t.tgenabled,
         t.tgtype,
         t.tgqual IS NULL,
         t.tgfoid = 'public.sync_lead_name_from_conversation()'::regprocedure
    INTO v_enabled, v_tgtype, v_when_absent, v_function_ok
  FROM pg_trigger t
  WHERE t.oid = v_trigger;

  SELECT coalesce(array_agg(a.attname ORDER BY a.attnum), ARRAY[]::text[])
    INTO v_cols
  FROM pg_attribute a
  JOIN pg_trigger t ON t.oid = v_trigger
  WHERE a.attrelid = t.tgrelid
    AND a.attnum = ANY (t.tgattr)
    AND NOT a.attisdropped;

  IF v_enabled IS DISTINCT FROM 'O'
     OR v_when_absent IS NOT TRUE
     OR v_function_ok IS NOT TRUE
     OR (v_tgtype & 1) <> 1
     OR (v_tgtype & 2) <> 0
     OR (v_tgtype & 4) <> 0
     OR (v_tgtype & 8) <> 0
     OR (v_tgtype & 16) <> 16
     OR (v_tgtype & 32) <> 0
     OR (v_tgtype & 64) <> 0
     OR v_cols IS DISTINCT FROM ARRAY['contact_name']::text[]
  THEN
    RAISE EXCEPTION
      'trg_sync_lead_name_from_conversation incompativel em public.chat_conversations (%). Migration interrompida sem dropar a trigger.',
      pg_get_triggerdef(v_trigger, true);
  END IF;
END;
$trigger$;
