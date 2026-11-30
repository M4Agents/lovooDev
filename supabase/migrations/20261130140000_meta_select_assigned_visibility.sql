-- Restringe o SELECT autenticado de meta_conversations e meta_messages.
-- Não aplica sozinha: exige autorização explícita. Banco compartilhado por DEV e PROD.
-- Não cria função, índice, grant nem republica o Realtime.
--
-- meta_messages exige conversa da mesma empresa visível ao caller, com a flag
-- ligada ou desligada. A policy de conversa não lê meta_messages: sem recursão.
-- O subquery em meta_conversations também passa pela policy de conversa.
--
-- Realtime: INSERT e UPDATE dependem do SELECT da linha nova. A troca de
-- assigned_to não chega a quem perde a conversa. DELETE não é filtrado por
-- RLS: o evento pode chegar a quem não leria a linha. Este arquivo não
-- homologa o websocket. O histórico já carregado no cliente permanece.

DROP POLICY IF EXISTS "meta_conversations_select_meta_view" ON public.meta_conversations;

CREATE POLICY "meta_conversations_select_meta_view"
  ON public.meta_conversations
  FOR SELECT
  TO authenticated
  USING (
    (
      EXISTS (
        SELECT 1
        FROM public.companies c
        WHERE c.id = meta_conversations.company_id
          AND c.meta_whatsapp_enabled = true
      )
    )
    AND (
      (
        EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.user_id = auth.uid()
            AND cu.company_id = meta_conversations.company_id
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
            AND cu.company_id = meta_conversations.company_id
            AND cu.is_active = true
            AND cu.role = 'partner'
        )
      )
      OR public.auth_user_is_parent_admin(meta_conversations.company_id)
    )
    AND (
      NOT public.auth_chat_visibility_restricted(meta_conversations.company_id)
      OR meta_conversations.assigned_to = auth.uid()
    )
  );

DROP POLICY IF EXISTS "meta_messages_select_meta_view" ON public.meta_messages;

CREATE POLICY "meta_messages_select_meta_view"
  ON public.meta_messages
  FOR SELECT
  TO authenticated
  USING (
    (
      EXISTS (
        SELECT 1
        FROM public.companies c
        WHERE c.id = meta_messages.company_id
          AND c.meta_whatsapp_enabled = true
      )
    )
    AND (
      (
        EXISTS (
          SELECT 1
          FROM public.company_users cu
          WHERE cu.user_id = auth.uid()
            AND cu.company_id = meta_messages.company_id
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
            AND cu.company_id = meta_messages.company_id
            AND cu.is_active = true
            AND cu.role = 'partner'
        )
      )
      OR public.auth_user_is_parent_admin(meta_messages.company_id)
    )
    AND EXISTS (
      SELECT 1
      FROM public.meta_conversations mc
      WHERE mc.id = meta_messages.conversation_id
        AND mc.company_id = meta_messages.company_id
        AND (
          NOT public.auth_chat_visibility_restricted(mc.company_id)
          OR mc.assigned_to = auth.uid()
        )
    )
  );
