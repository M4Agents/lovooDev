# Aplicações de 09/12/2026

Projeto `etzdsywunlpbgxkphuil`. Cada arquivo foi aplicado uma vez. O nome foi alinhado à versão registrada. O conteúdo não foi reaplicado.

| Versão | Nome | SHA-256 do arquivo | Resultado |
|---|---|---|---|
| `20261209173549` | `authorize_get_whatsapp_life_qrcode_rpc` | `46ee826c47806eb1ad6199af303e4eb0de3d9bbff26e29f16b24e6f44a8515e7` | OID `194813`, MD5 `c70f6f3394949ee3d99f9706203bd595` |
| `20261209173608` | `restrict_get_whatsapp_life_qrcode_rpc_anon_execute` | `b2084d1caa585a311fa73406ebc590673116bc72112db0bbc1af45cfb55cb440` | EXECUTE em `authenticated`, `service_role` e `postgres` |
| `20261209175744` | `protect_contact_names_from_placeholders` | `ea78773d0e3d661e8e5790bc278fe78db16f2495fcf5fa0e6860758264a1be1a` | OID `376967`, MD5 `8b5195cf46ab288b4ae8658db346372d` |

As contingências permanecem em `supabase/rollback` e não entram no runner. Os 31 casos de `cases.sql` não foram executados no banco compartilhado. Os dois testes estáticos da Fase 2A conferem o corpo e a contingência; não são testes funcionais.
