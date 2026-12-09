import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

function read(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8')
}

function bodies(source) {
  return source.split('AS $function$').slice(1).map((part) => {
    const end = part.indexOf('$function$')
    assert.ok(end > 0)
    return part.slice(0, end)
  })
}

function executable(source) {
  return source.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
}

const leadMigration = read('../../migrations/20261209193958_protect_whatsapp_lead_creation_name.sql')
const leadRollback = read('../../rollback/20261209193958_protect_whatsapp_lead_creation_name.DO_NOT_APPLY.sql')
const syncMigration = read('../../migrations/20261209194415_protect_reverse_lead_name_sync.sql')
const syncRollback = read('../../rollback/20261209194415_protect_reverse_lead_name_sync.DO_NOT_APPLY.sql')
test('a criação do lead troca somente o nome inicial', () => {
  const [v8, v9] = bodies(leadMigration)
  assert.equal(createHash('md5').update(v8).digest('hex'), 'e8fb3412a861b0a5722261060e83e69c')
  assert.equal(createHash('md5').update(v9).digest('hex'), '66b7a587bc4ca32711621d2809d301e5')
  assert.match(leadMigration, /479a119508a6f6e6881121bc9ffd1fa1/)
  assert.match(leadMigration, /8f11d0a4722f9107e68847a63a3bba99/)
  assert.match(leadMigration, /p\.oid = 395387/)
  assert.match(leadMigration, /p\.oid = 493951/)
  for (const source of [v8, v9]) {
    assert.equal(source.split('lead_name_is_real(p_name)').length - 1, 1)
    assert.doesNotMatch(source, /COALESCE\(p_name, 'Lead WhatsApp'\)/)
    assert.match(source, /SET phone = v_phone_normalized/)
    assert.match(source, /pg_advisory_xact_lock/)
  }
  assert.match(v9, /whatsapp_instance_lead_funnel_hints/)
  assert.match(v9, /deadlock_detected/)
  assert.doesNotMatch(executable(leadMigration), /\bGRANT\b|\bREVOKE\b|DROP FUNCTION|ALTER FUNCTION/)
  for (const tag of ['fase2b_v8', 'fase2b_v9']) {
    const block = leadMigration.split(`$${tag}$`)[1]
    assert.equal(block.split('CREATE OR REPLACE FUNCTION').length - 1, 1)
  }
})

test('a contingência da criação restaura os corpos ativos', () => {
  const [v8, v9] = bodies(leadRollback)
  assert.equal(createHash('md5').update(v8).digest('hex'), '479a119508a6f6e6881121bc9ffd1fa1')
  assert.equal(createHash('md5').update(v9).digest('hex'), '8f11d0a4722f9107e68847a63a3bba99')
  assert.match(leadRollback, /NÃO APLICAR/)
  assert.match(v8, /COALESCE\(p_name, 'Lead WhatsApp'\)/)
  assert.match(v9, /COALESCE\(p_name, 'Lead WhatsApp'\)/)
  for (const tag of ['fase2b_rb_v8', 'fase2b_rb_v9']) {
    const block = leadRollback.split(`$${tag}$`)[1]
    assert.equal(block.split('CREATE OR REPLACE FUNCTION').length - 1, 1)
  }
})

test('a sincronização reversa não copia placeholder sobre nome real', () => {
  const [sync] = bodies(syncMigration)
  assert.equal(createHash('md5').update(sync).digest('hex'), '3c66d5ec76c0c09f4ead1b5a634449e9')
  assert.match(syncMigration, /bda02551a2798aeecc4fab99444dc4ea/)
  assert.match(syncMigration, /p\.oid = 208465/)
  assert.match(sync, /name = NEW\.name/)
  assert.match(sync, /contact_name = NEW\.name/)
  assert.match(sync, /phone_number = NEW\.phone/)
  assert.match(sync, /contact_phone = NEW\.phone/)
  assert.equal(sync.split('company_id = NEW.company_id').length - 1, 2)
  assert.match(sync, /AND name IS DISTINCT FROM NEW\.name/)
  assert.match(sync, /AND contact_name IS DISTINCT FROM NEW\.name/)
  assert.match(sync, /RETURN NEW/)
  assert.doesNotMatch(sync, /SECURITY DEFINER|search_path|DISABLE TRIGGER|ENABLE TRIGGER/)
  assert.doesNotMatch(executable(syncMigration), /\bGRANT\b|\bREVOKE\b|DROP FUNCTION|DROP TRIGGER/)
})

test('a contingência da sincronização restaura o corpo ativo', () => {
  const [sync] = bodies(syncRollback)
  assert.equal(createHash('md5').update(sync).digest('hex'), 'bda02551a2798aeecc4fab99444dc4ea')
  assert.match(syncRollback, /NÃO APLICAR/)
  assert.doesNotMatch(sync, /lead_name_is_real/)
})
