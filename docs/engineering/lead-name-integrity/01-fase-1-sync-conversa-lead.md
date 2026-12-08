# Fase 1 — guarda da sincronização conversa para lead

A função `public.sync_lead_name_from_conversation()` deixa de copiar placeholder para `public.leads.name`. A atualização entre nomes reais, quando o nome do lead ainda é o telefone ou o nome anterior da conversa, permanece.

A Fase 1 foi aplicada diretamente no Supabase compartilhado em 08/12/2026, às 17:04:43, horário de Brasília. A aplicação foi uma única transação: a função e o registro da versão `20261208193000` entraram juntos. O monitoramento inicial, até cerca de 17:18 no mesmo fuso, não mostrou erro do PostgreSQL nem espera por bloqueio.

A causa original do incidente que motivou esta fase não foi comprovada. Esta migration não corrige nomes já gravados.

## O que mudou

1. Guarda funcional, dentro do `IF` já existente:

```sql
AND public.lead_name_is_real(NEW.contact_name)
```

2. Qualificação de schema, separada da guarda. A função ativa não define `search_path` e a única relação `leads` está em `public`. O `UPDATE` passa a citar `public.leads`. O `search_path` da função não foi alterado.

`SECURITY INVOKER`, a assinatura sem argumentos, `lead_id`, `company_id`, `updated_at = NOW()` e a regra progressiva permanecem. Não há `GRANT`, `REVOKE` nem `ALTER OWNER`. `CREATE OR REPLACE` com a mesma assinatura preservou owner, ACL e o OID da função que já existia. A trigger direta e a trigger reversa permaneceram como estavam.

## Trigger

`trg_sync_lead_name_from_conversation` não é dropada nem recriada quando já existe em `public.chat_conversations` com a definição conferida em 2026-12-08:

- `AFTER UPDATE OF contact_name`
- `FOR EACH ROW`
- sem `WHEN`
- habilitada (`O`)
- função `public.sync_lead_name_from_conversation()`

Se essa trigger não existir, a migration cria somente essa definição. Se o mesmo nome estiver em outra relação, ou se a definição divergir, a migration interrompe a transação e não recria a trigger.

A função `public.lead_name_is_real(text)` precisa existir antes, como na migration `20261021133000`.

## Rollback

Há dois artefatos diferentes.

`supabase/rollback/20261208193000_guard_sync_lead_name_from_conversation.DO_NOT_APPLY.sql` é o arquivo histórico. Ele guarda o corpo anterior da função e não entra no runner. Não dropa a trigger, não altera o histórico de migrations e não recupera nomes. Executá-lo sozinho devolve a propagação de placeholders. Não é um rollback seguro para rodar direto em produção.

O rollback de produção é um procedimento operacional separado. Ele só pode ser executado com aprovação explícita, depois de conferir que a função atual ainda é exatamente a versão da Fase 1 e que o histórico da versão `20261208193000` corresponde ao arquivo aplicado. Owner, ACL, atributos e as duas triggers entram nessa conferência. Esse procedimento fica fora do repositório porque usa identificadores do banco já aplicado.

## Função reversa

`public.sync_lead_to_chat_contacts()` continua `SECURITY INVOKER`, sem `search_path`, e ainda grava `chat_contacts.name` e `chat_conversations.contact_name`. O arquivo `src/services/migrations/005_sync_leads_chat_contacts.sql` não cobre a conversa. Esta fase não altera essa função.

## Registro e integração

A versão `20261208193000` já está no histórico do Supabase compartilhado, com o mesmo conteúdo do arquivo de migration. DEV e PROD usam esse banco. Um `db push` ou `migration up --linked` não deve ser usado para "reaplicar" esta fase: a versão registrada faz a CLI pular este arquivo, mas esses comandos ainda aplicam outras migrations locais ausentes do histórico.

`origin/main` e `production/main` têm históricos divergentes. A integração no Git é o registro dos arquivos desta fase. Ela não inclui merge dos dois repositórios nem nova execução de SQL.

## Limitações e riscos residuais

- Os 28 testes isolados não foram executados.
- A RLS real e a concorrência não foram validadas experimentalmente. A suíte local, se for executada depois, usa policy simplificada e não declara a RLS de produção validada.
- "Lead sem nome" continua real para `lead_name_is_real`.
- A conversa ainda pode receber ".". Isso fica para a Fase 2.
- A proteção cobre só o caminho conversa para lead.
- Webhook, cadastro manual e agente continuam fora desta fase.
- A Meta fica fora.
- A causa do incidente que originou esta fase continua inconclusiva.
- Os leads já gravados com "." não são corrigidos.
- As fases 2, 3, 4 e 5 continuam pendentes. A Fase 2 é o webhook de mensagem, a Fase 3 é o webhook de captação, a Fase 4 é o cadastro manual e a Fase 5 é a atualização pelo agente.

## Testes preparados e não executados

O arquivo antigo `supabase/tests/20261208193000_guard_sync_lead_name_from_conversation.validate.sql` foi desativado. A suíte está em `supabase/tests/fase1/`.

`run_isolated.sh` sobe PostgreSQL 15.8 somente em `127.0.0.1:55432`, com senha aleatória que não é impressa. Não lê `config.toml`. Os SQL não ligam `lovoo.allow_fase1_isolated_tests`; o executor faz isso depois de conferir container, loopback, versão e locale. O Docker não foi instalado nem executado nesta preparação.

T17 e T18 usam uma policy simplificada de membership. Isso não valida a RLS real. T22 não é executado porque `move_opportunity` não foi reproduzido. T21 usa duas sessões e exige `wait_event_type = Lock`. T24 compara atributos da função antes e depois de reaplicar a migration no banco descartável. T25, nesse ambiente, executa o arquivo histórico de rollback, não o procedimento operacional de produção. T28 fotografa leads, contatos e conversas fictícios antes da migration. A atomicidade roda a migration inteira numa transação contra uma trigger homônima.

Nenhum desses testes foi executado.
