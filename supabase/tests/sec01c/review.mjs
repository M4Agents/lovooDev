import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const root = new URL('.', import.meta.url)
const migration = readFileSync(new URL('../../migrations/20261209140000_validate_whatsapp_message_tenant.sql', root), 'utf8')
const rollback = readFileSync(new URL('../../rollback/20261209140000_validate_whatsapp_message_tenant.DO_NOT_APPLY.sql', root), 'utf8')
const finalHandler = readFileSync(new URL('../../../api/uazapi-webhook-final.js', root), 'utf8')
const companyHandler = readFileSync(new URL('../../../api/webhook/uazapi/[company_id].js', root), 'utf8')

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const sqlOnly = (source) => source
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
const migrationSql = sqlOnly(migration)
const rollbackSql = sqlOnly(rollback)
const guardAt = migration.indexOf('IF p_company_id IS NULL')
const dedupAt = migration.indexOf('IF p_uazapi_message_id IS NOT NULL')
const updateAt = migration.indexOf('UPDATE chat_conversations')
const insertAt = migration.indexOf('INSERT INTO chat_messages')
assert(guardAt > 0 && dedupAt > guardAt, 'validação precisa anteceder a deduplicação')
assert(updateAt > guardAt, 'validação precisa anteceder o UPDATE da deduplicação')
assert(insertAt > guardAt, 'validação precisa anteceder o INSERT da mensagem')
assert(!migrationSql.includes('DROP FUNCTION'), 'migration não pode remover a função')
assert(!/\bGRANT\b/i.test(migrationSql), 'migration não pode conceder privilégio')
assert(!/\bREVOKE\b/i.test(migrationSql), 'migration não pode revogar privilégio')
assert(!migrationSql.includes('auth.role()'), 'migration não consulta auth.role()')
assert(!migrationSql.includes('current_user'), 'migration não consulta current_user')
assert(!migrationSql.includes('FOR SHARE'), 'bloqueio de linha ficou fora desta etapa')
assert(migration.includes("c_old_md5 constant text := 'f5536539a956911ccf9dcb284a55a54f'"), 'MD5 anterior ausente')
assert(migration.includes('whatsapp_life_instances'), 'consulta da instância ausente')
assert(migration.includes("'invalid_request'"), 'retorno genérico ausente')
assert(!/GRANT\s+EXECUTE/i.test(rollbackSql), 'contingência não pode reabrir EXECUTE')
assert(rollback.includes('f5536539a956911ccf9dcb284a55a54f'), 'contingência precisa restaurar o corpo anterior')
assert(rollback.includes('NÃO EXECUTAR SEM AUTORIZAÇÃO EXPLÍCITA'), 'contingência precisa do aviso')

for (const handler of [finalHandler, companyHandler]) {
  assert(handler.includes('if (!webhookResult || !webhookResult.success)'), 'handler não trata success=false')
  assert(handler.includes('webhookResult?.error'), 'handler não repassa o erro da função')
  assert(handler.includes('res.status(200).json({ success: false, error: result.error })'), 'handler não mantém HTTP 200 no erro funcional')
}

const hash = createHash('sha256').update(migration).digest('hex')
console.log(JSON.stringify({ ok: true, migration_sha256: hash, guard_before_dedup: true }))
