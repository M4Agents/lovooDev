-- T17 e T18. Policy simplificada de membership.
-- Nao valida as policies de producao do Lovoo CRM.
-- Nao ha WHEN OTHERS. Erro inesperado reprova.
-- O controle positivo precisa alterar uma linha antes de o zero do
-- controle negativo poder ser aceito.

\ir 00_guard.sql

DO $rls$
DECLARE
  v_rows integer;
  v_name text;
  v_bypass boolean;
  v_super boolean;
  v_force boolean;
  v_member uuid := '33333333-3333-4333-8333-333333333333';
  v_stranger uuid := '44444444-4444-4444-8444-444444444444';
BEGIN
  SELECT rolbypassrls, rolsuper
    INTO v_bypass, v_super
  FROM pg_roles
  WHERE rolname = 'authenticated';
  IF v_bypass IS DISTINCT FROM false OR v_super IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'T17 falhou: authenticated tem bypass ou superuser';
  END IF;

  SELECT c.relrowsecurity AND c.relforcerowsecurity
    INTO v_force
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'leads';
  IF v_force IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'T18 falhou: RLS de leads nao esta forcada';
  END IF;

  SELECT c.relrowsecurity AND c.relforcerowsecurity
    INTO v_force
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'chat_conversations';
  IF v_force IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'T18 falhou: RLS de conversas nao esta forcada';
  END IF;

  UPDATE public.leads
     SET name = 'Nome RLS'
   WHERE id = 9101;
  UPDATE public.chat_conversations
     SET contact_name = 'Nome RLS'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';

  PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_member, 'role', 'authenticated')::text,
    true
  );
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF current_user IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'T17 falhou: current_user=%', current_user;
  END IF;

  UPDATE public.leads
     SET name = 'Nome RLS Membro'
   WHERE id = 9101
     AND company_id = '11111111-1111-4111-8111-111111111111';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'T17 falhou: controle positivo de lead alterou % linhas', v_rows;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = 'Nome RLS Chat'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'T17 falhou: controle positivo de conversa alterou % linhas', v_rows;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Nome RLS Chat' THEN
    RAISE EXCEPTION 'T17 falhou: trigger sob membership nao sincronizou: %', v_name;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_stranger::text, true);
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_stranger, 'role', 'authenticated')::text,
    true
  );
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF current_user IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'T18 falhou: current_user=%', current_user;
  END IF;

  UPDATE public.leads
     SET name = '.'
   WHERE id = 9101;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'T18 falhou: estranho alterou % leads', v_rows;
  END IF;

  UPDATE public.chat_conversations
     SET contact_name = '.'
   WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'T18 falhou: estranho alterou % conversas', v_rows;
  END IF;

  EXECUTE 'RESET ROLE';
  SELECT name INTO v_name FROM public.leads WHERE id = 9101;
  IF v_name IS DISTINCT FROM 'Nome RLS Chat' THEN
    RAISE EXCEPTION 'T18 falhou: nome final %', v_name;
  END IF;
END;
$rls$;
