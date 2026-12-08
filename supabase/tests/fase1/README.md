# Testes isolados da Fase 1

O executor é `run_isolated.sh`. Ele sobe `postgres:15.8` somente em `127.0.0.1:55432`, no container `lovoo-fase1-pg-discard`, e remove esse container ao terminar com sucesso.

Não usa `supabase/config.toml`, a CLI do Supabase nem o projeto `etzdsywunlpbgxkphuil`.

A configuração `lovoo.allow_fase1_isolated_tests` é definida pelo executor, depois da checagem de container, porta, versão e locale. Os arquivos SQL recusam rodar sem ela e não a ligam sozinhos.

## O que é real e o que é simplificado

Reproduzido das definições lidas em 8 de dezembro de 2026:

- `lead_name_is_placeholder(text)` e `lead_name_is_real(text)`
- corpo histórico de `sync_lead_name_from_conversation()`, pelo arquivo real de rollback
- `sync_lead_to_chat_contacts()` e o `WHEN` da trigger reversa
- a migration real e o rollback real

Simplificado, e portanto insuficiente para declarar a RLS de produção validada:

- tabelas mínimas de empresa, membership, lead, contato e conversa
- policies `fase1_*_simplified`, baseadas em `company_users.is_active`
- `SELECT` em `company_users` concedido ao papel `authenticated`

Fora deste ambiente:

- `move_opportunity` e o funil. T22 permanece não executado.
- policies, helpers e grants reais do Lovoo CRM
- webhook, Uazapi e Meta

## T21

Duas conexões `psql` no mesmo container. A sessão B precisa aparecer em `pg_stat_activity` com `wait_event_type = Lock` antes do `COMMIT` da sessão A.

No cenário B o lead inicial é `.`. Depois que a sessão A grava `.` e confirma, a sessão B grava um nome válido. A condição original copia esse nome porque o lead ainda é igual ao `contact_name` anterior. Um nome válido diferente de `.` não seria substituído por essa segunda escrita. A regra de negócio não foi alterada para forçar outro resultado.

## Comandos

```bash
bash supabase/tests/fase1/run_isolated.sh
bash supabase/tests/fase1/run_isolated.sh down
```

Enquanto o Docker Desktop não estiver em execução, o primeiro comando termina sem aplicar SQL. A senha do container é gerada na execução e não é impressa. Esta suíte não foi executada na validação da Fase 1.
