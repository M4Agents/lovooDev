# Homologação da Edge Function

A tela de QR usa `get_whatsapp_life_qrcode_rpc(uuid)`. O sucesso dessa tela não homologa a Edge Function.

## Já observado, sem sessão e sem instância

- `OPTIONS` respondeu 200, corpo `ok`, sem operação administrativa.
- `POST` sem header `Authorization` respondeu 401 do gateway, código `UNAUTHORIZED_NO_AUTH_HEADER`.

O 401 do gateway confirma `verify_jwt=true`. Ele não prova a autorização interna por empresa, papel e instância. Essa autorização está coberta pelos 13 testes Vitest e pelos 3 testes Deno.

## Pendente, somente com o responsável do produto

Usar empresa de teste, usuário de teste e instância de teste que não esteja conectada em produção. A chamada autenticada pode consultar o provedor e gravar QR. Não usar instância produtiva conectada. Não enviar token, header `Authorization` nem QR Code para o chat.

Validar na resposta da função, não na tela:

- usuário autorizado recebe o fluxo quando a instância não está conectada;
- seller com membership ativa executa a operação aprovada;
- instância conectada responde `already_connected`, sem QR e sem pair code;
- a resposta não contém `provider_token`;
- papel negado, membership inativa, empresa sem vínculo e instância excluída são recusados;
- o estado da instância permanece consistente com a operação.
