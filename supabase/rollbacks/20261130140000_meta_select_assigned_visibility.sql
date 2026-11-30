-- Rollback manual. Não fica em supabase/migrations e não deve ser aplicado
-- junto com 20261130140000. Restaura o SELECT anterior, sem filtro de
-- assigned_to e sem exigir a conversa na mensagem.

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
  );
