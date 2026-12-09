-- DO_NOT_APPLY
-- Contingência manual da correção de get_whatsapp_life_qrcode_rpc.
-- Fica fora de supabase/migrations. Não executa sozinha.
-- Restaura o corpo anterior byte a byte e remove o search_path definido pela correção.
-- A ACL não é alterada por este arquivo.

CREATE OR REPLACE FUNCTION public.get_whatsapp_life_qrcode_rpc(p_instance_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
AS $qr_old$
DECLARE
    v_company_id UUID;
    v_user_id UUID;
    v_instance RECORD;
BEGIN
    -- Obter usuário atual
    v_user_id := auth.uid();
    
    -- Verificar se a instância existe e o usuário tem acesso
    SELECT wi.*, c.user_id, c.is_super_admin
    INTO v_instance
    FROM whatsapp_life_instances wi
    JOIN companies c ON c.id = wi.company_id
    WHERE wi.id = p_instance_id;
    
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Instância não encontrada'
        );
    END IF;
    
    IF v_user_id IS NOT NULL AND v_instance.user_id != v_user_id AND NOT v_instance.is_super_admin THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Acesso negado'
        );
    END IF;
    
    -- Verificar se QR Code ainda é válido
    IF v_instance.qr_code IS NOT NULL AND v_instance.qr_expires_at > NOW() THEN
        RETURN jsonb_build_object(
            'success', true,
            'data', jsonb_build_object(
                'qrcode', v_instance.qr_code,
                'expires_at', v_instance.qr_expires_at
            )
        );
    END IF;
    
    -- Gerar novo QR Code simulado
    UPDATE whatsapp_life_instances SET
        qr_code = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAwIiBoZWlnaHQ9IjIwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZjBmMGYwIi8+PHRleHQgeD0iNTAlIiB5PSI0MCUiIGZvbnQtZmFtaWx5PSJBcmlhbCIgZm9udC1zaXplPSIxMiIgZmlsbD0iIzMzMyIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZHk9Ii4zZW0iPkVzY2FuZWllIGNvbSBXaGF0c0FwcDwvdGV4dD48dGV4dCB4PSI1MCUiIHk9IjYwJSIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjEwIiBmaWxsPSIjNjY2IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBkeT0iLjNlbSI+SW5zdMOibmNpYTogJyB8fCB2X2luc3RhbmNlLmluc3RhbmNlX25hbWUgfHwgJzwvdGV4dD48dGV4dCB4PSI1MCUiIHk9Ijc1JSIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjgiIGZpbGw9IiM5OTkiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGR5PSIuM2VtIj5RUiBDb2RlIFNpbXVsYWRvPC90ZXh0Pjwvc3ZnPg==',
        qr_expires_at = NOW() + INTERVAL '5 minutes',
        status = 'qr_pending',
        updated_at = NOW()
    WHERE id = p_instance_id;
    
    RETURN jsonb_build_object(
        'success', true,
        'data', jsonb_build_object(
            'qrcode', 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjAwIiBoZWlnaHQ9IjIwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZjBmMGYwIi8+PHRleHQgeD0iNTAlIiB5PSI0MCUiIGZvbnQtZmFtaWx5PSJBcmlhbCIgZm9udC1zaXplPSIxMiIgZmlsbD0iIzMzMyIgdGV4dC1hbmNob3I9Im1pZGRsZSIgZHk9Ii4zZW0iPkVzY2FuZWllIGNvbSBXaGF0c0FwcDwvdGV4dD48dGV4dCB4PSI1MCUiIHk9IjYwJSIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjEwIiBmaWxsPSIjNjY2IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBkeT0iLjNlbSI+SW5zdMOibmNpYTogJyB8fCB2X2luc3RhbmNlLmluc3RhbmNlX25hbWUgfHwgJzwvdGV4dD48dGV4dCB4PSI1MCUiIHk9Ijc1JSIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjgiIGZpbGw9IiM5OTkiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGR5PSIuM2VtIj5RUiBDb2RlIFNpbXVsYWRvPC90ZXh0Pjwvc3ZnPg==',
            'expires_at', NOW() + INTERVAL '5 minutes'
        )
    );
END;
$qr_old$;

ALTER FUNCTION public.get_whatsapp_life_qrcode_rpc(uuid) RESET search_path;
