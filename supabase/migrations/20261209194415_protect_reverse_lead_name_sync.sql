-- FASE-2D — sincronização reversa sem sobrescrever nome real
-- Não aplicar no projeto etzdsywunlpbgxkphuil até aprovação específica.
-- CREATE OR REPLACE preserva OID, owner e ACL. Não há DROP, GRANT nem REVOKE.

DO $fase2d$
DECLARE
  v_ok boolean;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('statement_timeout', '15s', true);

  SELECT NOT p.prosecdef
     AND r.rolname = 'postgres'
     AND p.proconfig IS NULL
     AND md5(p.prosrc) = 'bda02551a2798aeecc4fab99444dc4ea'
     AND p.oid = 208465
    INTO v_ok
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = 'public.sync_lead_to_chat_contacts()'::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2D precheck divergente';
  END IF;

  EXECUTE $fase2d_sql$
CREATE OR REPLACE FUNCTION public.sync_lead_to_chat_contacts()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    affected_contacts INTEGER;
    affected_conversations INTEGER;
BEGIN
    -- Log da operação para auditoria
    RAISE NOTICE 'SYNC TRIGGER: Lead % - Nome alterado de "%" para "%"', 
        NEW.id, COALESCE(OLD.name, 'NULL'), COALESCE(NEW.name, 'NULL');
    
    -- Verificar se realmente houve mudança no nome
    IF OLD.name IS DISTINCT FROM NEW.name THEN
        -- 1. Atualizar chat_contacts (como antes)
        UPDATE chat_contacts 
        SET 
            name = NEW.name,
            updated_at = NOW()
        WHERE 
            phone_number = NEW.phone 
            AND company_id = NEW.company_id
            AND phone_number IS NOT NULL
            AND NEW.phone IS NOT NULL
            AND (
              (
                public.lead_name_is_real(NEW.name)
                AND btrim(NEW.name) IS DISTINCT FROM 'Lead sem nome'
              )
              OR NOT (
                public.lead_name_is_real(name)
                AND btrim(name) IS DISTINCT FROM 'Lead sem nome'
              )
            )
            AND name IS DISTINCT FROM NEW.name;
        
        GET DIAGNOSTICS affected_contacts = ROW_COUNT;
        
        -- 2. NOVO: Atualizar chat_conversations também
        UPDATE chat_conversations 
        SET 
            contact_name = NEW.name,
            updated_at = NOW()
        WHERE 
            contact_phone = NEW.phone 
            AND company_id = NEW.company_id
            AND contact_phone IS NOT NULL
            AND NEW.phone IS NOT NULL
            AND (
              (
                public.lead_name_is_real(NEW.name)
                AND btrim(NEW.name) IS DISTINCT FROM 'Lead sem nome'
              )
              OR NOT (
                public.lead_name_is_real(contact_name)
                AND btrim(contact_name) IS DISTINCT FROM 'Lead sem nome'
              )
            )
            AND contact_name IS DISTINCT FROM NEW.name;
        
        GET DIAGNOSTICS affected_conversations = ROW_COUNT;
        
        -- Log do resultado completo
        RAISE NOTICE 'SYNC TRIGGER: Atualizados % chat_contacts e % chat_conversations para phone %', 
            affected_contacts, affected_conversations, NEW.phone;
    END IF;
    
    -- Sempre retornar NEW para não interferir na operação original
    RETURN NEW;
END;
$function$

$fase2d_sql$;

  SELECT NOT p.prosecdef
     AND r.rolname = 'postgres'
     AND p.proconfig IS NULL
     AND md5(p.prosrc) = '3c66d5ec76c0c09f4ead1b5a634449e9'
     AND p.oid = 208465
     AND strpos(p.prosrc, 'contact_name IS DISTINCT FROM NEW.name') > 0
    INTO v_ok
  FROM pg_proc p
  JOIN pg_roles r ON r.oid = p.proowner
  WHERE p.oid = 'public.sync_lead_to_chat_contacts()'::regprocedure;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FASE-2D postcheck divergente';
  END IF;

  IF NOT has_function_privilege('anon', 208465, 'execute')
     OR NOT has_function_privilege('authenticated', 208465, 'execute')
  THEN
    RAISE EXCEPTION 'FASE-2D postcheck: ACL divergente';
  END IF;

END
$fase2d$;
