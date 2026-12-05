-- Reply e reações da API Oficial. Aditiva. Não aplica sozinha.
-- Banco compartilhado por DEV e PROD.
-- Não altera tabelas Uazapi, RPCs existentes, webhook nem o CHECK de message_type.
-- Coluna nova é nula e sem DEFAULT: o ADD não reescreve meta_messages.
-- INSERTs atuais omitem reply_to_wamid e continuam válidos.
--
-- Graph API usada pelo projeto: v26.0 (api/lib/meta-whatsapp/config.js).
-- Documentação oficial consultada:
--   https://developers.facebook.com/docs/whatsapp/cloud-api/messages/reaction-messages/
--   https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages/
-- Reação oficial: só em mensagem recebida do usuário. Alvo com mais de 30 dias,
-- inexistente, apagado ou que já é reação não é entregue (erro 131009).
-- O webhook de status da reação traz apenas sent, sem delivered e sem read.
-- context.message_id é o wamid citado. A citação pode não existir mais nesta tabela.
-- Essas regras ficam na aplicação. O banco não rejeita citação órfã.

ALTER TABLE public.meta_messages
  ADD COLUMN IF NOT EXISTS reply_to_wamid TEXT;

ALTER TABLE public.meta_messages
  DROP CONSTRAINT IF EXISTS mm_reply_to_wamid_check;

ALTER TABLE public.meta_messages
  ADD CONSTRAINT mm_reply_to_wamid_check
  CHECK (
    reply_to_wamid IS NULL
    OR (
      char_length(btrim(reply_to_wamid)) > 0
      AND reply_to_wamid <> meta_message_id
    )
  ) NOT VALID;

ALTER TABLE public.meta_messages
  VALIDATE CONSTRAINT mm_reply_to_wamid_check;

CREATE INDEX IF NOT EXISTS idx_mm_reply_to_wamid
  ON public.meta_messages (company_id, instance_id, reply_to_wamid)
  WHERE reply_to_wamid IS NOT NULL;

COMMENT ON COLUMN public.meta_messages.reply_to_wamid IS
  'wamid citado. Sem FK: o original pode não estar nesta tabela.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint uk
    JOIN pg_class t ON t.oid = uk.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a1 ON a1.attrelid = t.oid AND a1.attnum = uk.conkey[1]
    JOIN pg_attribute a2 ON a2.attrelid = t.oid AND a2.attnum = uk.conkey[2]
    JOIN pg_attribute a3 ON a3.attrelid = t.oid AND a3.attnum = uk.conkey[3]
    WHERE n.nspname = 'public'
      AND t.relname = 'meta_conversations'
      AND uk.contype IN ('u', 'p')
      AND cardinality(uk.conkey) = 3
      AND a1.attname = 'company_id'
      AND a2.attname = 'instance_id'
      AND a3.attname = 'id'
  ) THEN
    RAISE EXCEPTION 'meta_conversations sem UNIQUE (company_id, instance_id, id)';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.meta_message_reactions (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       UUID        NOT NULL,
  instance_id      UUID        NOT NULL,
  conversation_id  UUID        NOT NULL,
  target_wamid     TEXT        NOT NULL,
  actor            TEXT        NOT NULL,
  emoji            TEXT,
  event_at         TIMESTAMPTZ NOT NULL,
  source_wamid     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT mmr_actor_check
    CHECK (actor IN ('business', 'customer')),
  CONSTRAINT mmr_emoji_check
    CHECK (emoji IS NULL OR char_length(btrim(emoji)) BETWEEN 1 AND 32),
  CONSTRAINT mmr_target_check
    CHECK (char_length(btrim(target_wamid)) > 0),
  CONSTRAINT mmr_conversation_fk
    FOREIGN KEY (company_id, instance_id, conversation_id)
    REFERENCES public.meta_conversations (company_id, instance_id, id)
    ON DELETE CASCADE,
  CONSTRAINT mmr_actor_unique
    UNIQUE (company_id, instance_id, target_wamid, actor)
);

COMMENT ON COLUMN public.meta_message_reactions.emoji IS
  'NULL é o tombstone da remoção. A linha permanece para bloquear evento anterior.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_mmr_source_wamid
  ON public.meta_message_reactions (instance_id, source_wamid)
  WHERE source_wamid IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mmr_conversation
  ON public.meta_message_reactions (company_id, conversation_id, target_wamid);

DROP TRIGGER IF EXISTS mmr_update_updated_at ON public.meta_message_reactions;
CREATE TRIGGER mmr_update_updated_at
  BEFORE UPDATE ON public.meta_message_reactions
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.meta_message_reactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "meta_message_reactions_select_meta_view"
  ON public.meta_message_reactions;

CREATE POLICY "meta_message_reactions_select_meta_view"
  ON public.meta_message_reactions
  FOR SELECT
  TO authenticated
  USING (
    (
      EXISTS (
        SELECT 1
        FROM public.companies c
        WHERE c.id = meta_message_reactions.company_id
          AND c.meta_whatsapp_enabled = true
      )
    )
    AND (
      (
        EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.user_id = auth.uid()
            AND cu.company_id = meta_message_reactions.company_id
            AND cu.is_active = true
            AND cu.role IN ('super_admin', 'system_admin', 'admin', 'manager', 'seller')
        )
      )
      OR (
        EXISTS (
          SELECT 1
          FROM public.company_users cu
          JOIN public.partner_company_assignments pca
            ON pca.partner_user_id = cu.user_id
           AND pca.company_id = cu.company_id
           AND pca.is_active = true
          WHERE cu.user_id = auth.uid()
            AND cu.company_id = meta_message_reactions.company_id
            AND cu.is_active = true
            AND cu.role = 'partner'
        )
      )
      OR public.auth_user_is_parent_admin(meta_message_reactions.company_id)
    )
    AND EXISTS (
      SELECT 1
      FROM public.meta_conversations mc
      WHERE mc.id = meta_message_reactions.conversation_id
        AND mc.company_id = meta_message_reactions.company_id
        AND (
          NOT public.auth_chat_visibility_restricted(mc.company_id)
          OR mc.assigned_to = auth.uid()
        )
    )
  );

REVOKE ALL ON TABLE public.meta_message_reactions FROM PUBLIC;
REVOKE ALL ON TABLE public.meta_message_reactions FROM anon;
REVOKE ALL ON TABLE public.meta_message_reactions FROM authenticated;
GRANT SELECT ON TABLE public.meta_message_reactions TO authenticated;
GRANT ALL ON TABLE public.meta_message_reactions TO service_role;

ALTER TABLE public.meta_message_reactions REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'meta_message_reactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.meta_message_reactions;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.apply_meta_message_reaction(
  p_company_id uuid,
  p_instance_id uuid,
  p_conversation_id uuid,
  p_target_wamid text,
  p_actor text,
  p_emoji text,
  p_event_at timestamptz,
  p_source_wamid text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_emoji text;
  v_target text;
  v_id uuid;
  v_row public.meta_message_reactions%ROWTYPE;
BEGIN
  v_emoji := NULLIF(btrim(COALESCE(p_emoji, '')), '');
  v_target := NULLIF(btrim(COALESCE(p_target_wamid, '')), '');

  IF p_actor NOT IN ('business', 'customer')
     OR v_target IS NULL
     OR p_event_at IS NULL
     OR (v_emoji IS NOT NULL AND char_length(v_emoji) > 32)
  THEN
    RETURN 'rejected';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.meta_conversations mc
    WHERE mc.id = p_conversation_id
      AND mc.company_id = p_company_id
      AND mc.instance_id = p_instance_id
  ) THEN
    RETURN 'rejected';
  END IF;

  -- Alvo ausente é aceito e não cria mensagem.
  -- Alvo gravado em outra empresa, instância ou conversa é rejeitado.
  IF EXISTS (
    SELECT 1
    FROM public.meta_messages m
    WHERE btrim(m.meta_message_id) = v_target
      AND (
        m.company_id IS DISTINCT FROM p_company_id
        OR m.instance_id IS DISTINCT FROM p_instance_id
        OR m.conversation_id IS DISTINCT FROM p_conversation_id
      )
  ) THEN
    RETURN 'rejected';
  END IF;

  IF p_source_wamid IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.meta_message_reactions existing
    WHERE existing.instance_id = p_instance_id
      AND existing.source_wamid = p_source_wamid
  ) THEN
    RETURN 'duplicate';
  END IF;

  INSERT INTO public.meta_message_reactions (
    company_id, instance_id, conversation_id, target_wamid,
    actor, emoji, event_at, source_wamid
  ) VALUES (
    p_company_id, p_instance_id, p_conversation_id, v_target,
    p_actor, v_emoji, p_event_at, p_source_wamid
  )
  ON CONFLICT ON CONSTRAINT mmr_actor_unique
  DO UPDATE SET
    emoji = EXCLUDED.emoji,
    event_at = EXCLUDED.event_at,
    source_wamid = EXCLUDED.source_wamid,
    updated_at = now()
  WHERE meta_message_reactions.conversation_id = EXCLUDED.conversation_id
    AND (
      EXCLUDED.event_at,
      CASE WHEN EXCLUDED.emoji IS NULL THEN 1 ELSE 0 END,
      COALESCE(EXCLUDED.source_wamid, ''),
      COALESCE(EXCLUDED.emoji, '')
    ) > (
      meta_message_reactions.event_at,
      CASE WHEN meta_message_reactions.emoji IS NULL THEN 1 ELSE 0 END,
      COALESCE(meta_message_reactions.source_wamid, ''),
      COALESCE(meta_message_reactions.emoji, '')
    )
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN CASE WHEN v_emoji IS NULL THEN 'removed' ELSE 'applied' END;
  END IF;

  SELECT *
    INTO v_row
  FROM public.meta_message_reactions
  WHERE company_id = p_company_id
    AND instance_id = p_instance_id
    AND target_wamid = v_target
    AND actor = p_actor;

  IF v_row.id IS NULL THEN
    RETURN 'rejected';
  END IF;

  IF v_row.conversation_id <> p_conversation_id THEN
    RETURN 'rejected';
  END IF;

  IF v_row.event_at = p_event_at
     AND v_row.emoji IS NOT DISTINCT FROM v_emoji
     AND COALESCE(v_row.source_wamid, '') = COALESCE(p_source_wamid, v_row.source_wamid, '')
  THEN
    RETURN 'duplicate';
  END IF;

  RETURN 'stale';
EXCEPTION
  WHEN unique_violation THEN
    RETURN 'duplicate';
END;
$$;

COMMENT ON FUNCTION public.apply_meta_message_reaction(
  uuid, uuid, uuid, text, text, text, timestamptz, text
) IS
  'Grava reação ou tombstone. Não altera meta_messages nem meta_conversations. '
  'Alvo de outra empresa, instância ou conversa é rejeitado. Alvo ausente não cria mensagem. '
  'Ordem: (event_at, remoção, source_wamid, emoji). Empate não grava.';

REVOKE ALL ON FUNCTION public.apply_meta_message_reaction(
  uuid, uuid, uuid, text, text, text, timestamptz, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_meta_message_reaction(
  uuid, uuid, uuid, text, text, text, timestamptz, text
) FROM anon;
REVOKE ALL ON FUNCTION public.apply_meta_message_reaction(
  uuid, uuid, uuid, text, text, text, timestamptz, text
) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.apply_meta_message_reaction(
  uuid, uuid, uuid, text, text, text, timestamptz, text
) TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'meta_message_reactions'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'meta_message_reactions sem RLS';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'meta_message_reactions'
      AND cmd <> 'SELECT'
  ) THEN
    RAISE EXCEPTION 'meta_message_reactions com policy de escrita';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
    WHERE n.nspname = 'public'
      AND p.proname = 'apply_meta_message_reaction'
      AND p.pronargs = 8
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC executa apply_meta_message_reaction';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint fk
    JOIN pg_class rel ON rel.oid = fk.conrelid
    JOIN pg_namespace n ON n.oid = rel.relnamespace
    WHERE n.nspname = 'public'
      AND rel.relname = 'meta_message_reactions'
      AND fk.conname = 'mmr_conversation_fk'
      AND fk.contype = 'f'
      AND EXISTS (
        SELECT 1
        FROM pg_constraint uk
        WHERE uk.conrelid = fk.confrelid
          AND uk.contype IN ('u', 'p')
          AND uk.conkey = fk.confkey
      )
  ) THEN
    RAISE EXCEPTION 'FK de reacao sem UNIQUE (company_id, instance_id, id)';
  END IF;
END $$;
