# Deploy de whatsapp-life-get-qrcode

A versão 15 foi implantada em 09/12/2026, 16:39:45 UTC, no projeto `etzdsywunlpbgxkphuil`. O banco e as Edge Functions são compartilhados: o deploy vale para DEV e PROD ao mesmo tempo.

## Por que o diretório é isolado

A CLI 2.90.0 rejeita o `supabase/config.toml` do repositório. As chaves incompatíveis são `auth.port`, `auth.refresh_token_rotation_enabled`, `auth.security_update_password_require_reauthentication` e as seções `project` e `edge-runtime`. Não implantar a partir da worktree do repositório enquanto esse arquivo não for aceito pela CLI.

O diretório isolado contém somente a função, os imports relativos e um `config.toml` mínimo. O `project_id` desse arquivo identifica o diretório local. O projeto remoto entra apenas em `--project-ref`.

```toml
project_id = "lovoo-whatsapp-qr-deploy"

[functions.whatsapp-life-get-qrcode]
enabled = true
verify_jwt = true
```

A estrutura relativa precisa permanecer:

- `supabase/functions/whatsapp-life-get-qrcode/index.ts`
- `supabase/functions/whatsapp-life-get-qrcode/qrRequest.js`
- `supabase/functions/_shared/supabaseClient.ts`
- `api/lib/uazapi/qrAuthorization.js`

```bash
supabase functions deploy whatsapp-life-get-qrcode \
  --project-ref etzdsywunlpbgxkphuil \
  --workdir /CAMINHO/DO/DIRETORIO/ISOLADO \
  --use-api
```

Não usar `--no-verify-jwt`. Não usar `--prune`. Não implantar outra função. Não alterar secrets. Não aplicar migrations. Não atualizar a CLI durante o deploy.

## Bundle implantado na versão 15

| Arquivo | SHA-256 |
|---|---|
| `index.ts` | `7b90afff8c39a0ff38066395efb9632d96e62e13a53b69f02330adf7cd2feeda` |
| `qrRequest.js` | `b27e4f51e4ff7edb52a8b1672c3049ffc39d5fe6e8ad664b01cbfb8c468e2543` |
| `qrAuthorization.js` | `9ecf428a2fe9ef73342e41e8447feff7f05e1a5b53826125e825472bd334bde2` |
| `_shared/supabaseClient.ts` | `0c214b705d452b642c7e6f9ef5f87d674d949a5e25096fcbe216d2bf367d99b2` |

O `config.toml` isolado tem SHA-256 `3c5826481385077f5ad2b4b55a79ca1f8ade2d6413138e0c9de078e13e452a54`. Ele não entra no bundle e não contém secrets.

A versão 14 não tem artefato recuperável. A versão 15 também não restaura esse artefato. Uma falha posterior exige correção mínima e novo deploy autorizado, com a autorização preservada.
