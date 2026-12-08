-- ARQUIVO HISTORICO. Fora do runner de migrations.
-- Nao e o procedimento operacional de rollback de producao.
-- Nao executar este arquivo sozinho no Supabase compartilhado.
--
-- Este arquivo guarda o corpo de public.sync_lead_name_from_conversation()
-- lido do banco em 2026-12-08, antes da Fase 1. O corpo abaixo e somente
-- essa definicao historica.
--
-- O rollback de producao e outra operacao. Ele so pode ocorrer com
-- aprovacao explicita, na mesma transacao em que se confirme que a funcao
-- atual ainda e exatamente a versao da Fase 1, que owner, ACL, atributos
-- e triggers permanecem, e que o historico da versao 20261208193000
-- corresponde a este conjunto. Esse procedimento operacional fica fora
-- do repositorio porque depende de identificadores do banco ja aplicado.
--
-- Restaura o corpo de public.sync_lead_name_from_conversation() lido do
-- banco em 2026-12-08, antes da Fase 1.
--
-- Este script:
-- - nao dropa trg_sync_lead_name_from_conversation;
-- - nao altera dados;
-- - nao altera lead_name_is_real, lead_name_is_placeholder nem a funcao reversa;
-- - nao edita supabase_migrations.schema_migrations.
--
-- CREATE OR REPLACE com a mesma assinatura preserva owner e ACL.
-- Nao ha SECURITY DEFINER nem SET search_path, como na definicao anterior.
--
-- Efeito: a conversa volta a poder copiar "." e outros placeholders para
-- leads.name quando as condicoes antigas forem verdadeiras.
-- Nomes ja perdidos nao sao recuperados.

CREATE OR REPLACE FUNCTION public.sync_lead_name_from_conversation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Sincronizar leads.name quando contact_name muda para um valor real
  IF NEW.lead_id IS NOT NULL
     AND NEW.contact_name IS NOT NULL
     AND TRIM(NEW.contact_name) != ''
     AND (OLD.contact_name IS DISTINCT FROM NEW.contact_name)
  THEN
    UPDATE leads
    SET name = NEW.contact_name,
        updated_at = NOW()
    WHERE id = NEW.lead_id
      AND company_id = NEW.company_id
      AND (
        -- Nome atual é só o telefone (genérico, criado na migração)
        name = NEW.contact_phone
        -- OU nome atual era o contact_name anterior (atualizar progressivamente)
        OR (OLD.contact_name IS NOT NULL AND name = OLD.contact_name)
      );
  END IF;

  RETURN NEW;
END;
$function$;
