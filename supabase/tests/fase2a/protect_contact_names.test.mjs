import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const migration = readFileSync(
  new URL('../../migrations/20261209175744_protect_contact_names_from_placeholders.sql', import.meta.url),
  'utf8',
)
const rollback = readFileSync(
  new URL('../../rollback/20261209175744_protect_contact_names_from_placeholders.DO_NOT_APPLY.sql', import.meta.url),
  'utf8',
)

function body(source, closingTag) {
  const start = source.indexOf('AS $function$') + 'AS $function$'.length
  const end = source.indexOf(`$function$\n${closingTag}`)
  assert.ok(start > 0 && end > start)
  return source.slice(start, end)
}

test('o corpo novo preserva inserts, leads e a validação já implantada', () => {
  const source = body(migration, '$fase2a_sql$;')
  assert.equal(createHash('md5').update(source).digest('hex'), '8b5195cf46ab288b4ae8658db346372d')
  assert.match(migration, /c_old_md5 constant text := '2df86e527eb36e0cdfc7b923d4fb5511'/)
  assert.match(migration, /c_new_md5 constant text := '8b5195cf46ab288b4ae8658db346372d'/)
  assert.match(migration, /c_expected_oid constant oid := 376967/)
  assert.match(source, /p_phone_number, p_sender_name, p_profile_picture_url/)
  assert.match(source, /p_phone_number, p_sender_name, v_lead_id/)
  assert.match(source, /SET name = btrim\(p_sender_name\)/)
  assert.match(source, /invalid_request/)
  assert.doesNotMatch(source, /COALESCE\(NULLIF\(p_sender_name, ''\), name\)/)
  assert.doesNotMatch(source, /COALESCE\(NULLIF\(p_sender_name, ''\), contact_name\)/)
  assert.equal(source.split('btrim(name) IS DISTINCT FROM \'Lead sem nome\'').length - 1, 1)
  assert.equal(source.split('btrim(contact_name) IS DISTINCT FROM \'Lead sem nome\'').length - 1, 1)
  const executable = migration.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
  assert.doesNotMatch(executable, /\bGRANT\b|\bREVOKE\b|DROP FUNCTION/)
})

test('a contingência restaura o corpo ativo e não é migration', () => {
  const source = body(rollback, '$fase2a_rollback_sql$;')
  assert.equal(createHash('md5').update(source).digest('hex'), '2df86e527eb36e0cdfc7b923d4fb5511')
  assert.match(rollback, /c_old_md5 constant text := '8b5195cf46ab288b4ae8658db346372d'/)
  assert.match(rollback, /NÃO APLICAR/)
  assert.match(source, /COALESCE\(NULLIF\(p_sender_name, ''\), name\)/)
  assert.match(source, /COALESCE\(NULLIF\(p_sender_name, ''\), contact_name\)/)
})
