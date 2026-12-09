# Homologação futura do QR

Executar somente depois do deploy autorizado, em empresa, usuário e instância de teste. A instância de teste não pode ser uma instância produtiva conectada. O Supabase é compartilhado: o deploy vale para DEV e PROD ao mesmo tempo.

Não usar registros de outra empresa para testar isolamento.

## Sintéticos, já executados

- 13 testes Vitest de `qrRequest.test.js`.
- 3 testes Deno de sessão ausente, token rejeitado e OPTIONS.
- `deno check` com Deno 2.9.9.

Eles não chamam a Uazapi e não pedem QR real.

## Reais, ainda não executados

1. Sessão válida de usuário com membership ativa.
2. Seller ativo na empresa da instância obtém QR quando a instância não está conectada.
3. Partner, membership inativa e papel fora da matriz são negados.
4. Empresa sem vínculo e instância de outra empresa respondem sem revelar a instância.
5. Instância excluída responde como não encontrada.
6. QR válido é reapresentado sem nova gravação.
7. QR expirado só é renovado se a instância não estiver conectada.
8. Instância conectada não devolve QR nem altera status.
9. A resposta e os logs não contêm `provider_token`.
10. A versão implantada permanece com `verify_jwt=true`.

O deploy futuro exige aceitar que a versão 14 não tem artefato recuperável. Se a função nova falhar, a correção é um novo deploy mínimo, com a autorização preservada. Não restaurar um código administrativo sem autorização.
