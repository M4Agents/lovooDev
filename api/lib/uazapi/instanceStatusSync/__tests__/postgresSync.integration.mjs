import { readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const migrationSql = readFileSync(resolve(
  here,
  '../../../../../supabase/migrations/20261214193000_whatsapp_instance_sync_state.sql',
), 'utf8')
const { default: EmbeddedPostgres } = await import(pathToFileURL(
  '/tmp/lovoo-s12-pgkit/node_modules/embedded-postgres/dist/index.js',
).href)
const pgModule = await import(pathToFileURL(
  '/tmp/lovoo-s12-pgkit/node_modules/pg/lib/index.js',
).href)
const Client = pgModule.Client || pgModule.default?.Client

const COMPANY_A = '11111111-1111-4111-8111-111111111111'
const COMPANY_B = '22222222-2222-4222-8222-222222222222'
const COMPANY_C = '33333333-3333-4333-8333-333333333333'
const failures = []

function check(condition, message) {
  if (!condition) failures.push(message)
}

const clients = []

async function connect(port) {
  const client = new Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'postgres',
    database: 's12sync',
  })
  client.on('error', () => {})
  await client.connect()
  clients.push(client)
  return client
}

async function query(client, text, params) {
  return client.query(text, params)
}

const stubSql = `
CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN NOSUPERUSER BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE public.whatsapp_life_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  instance_name varchar(100) NOT NULL,
  profile_name varchar(100),
  status varchar(20) DEFAULT 'disconnected',
  provider_type varchar(20) NOT NULL DEFAULT 'uazapi',
  provider_token text,
  deleted_at timestamptz,
  connected_at timestamp,
  updated_at timestamp DEFAULT now(),
  restriction_key text,
  restriction_checked_at timestamptz
);

CREATE FUNCTION public.update_whatsapp_life_instances_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trigger_whatsapp_life_instances_updated_at
BEFORE UPDATE ON public.whatsapp_life_instances
FOR EACH ROW
EXECUTE FUNCTION public.update_whatsapp_life_instances_updated_at();

GRANT SELECT, INSERT, UPDATE ON public.whatsapp_life_instances TO authenticated, service_role;
`

async function applyMigration(client) {
  await query(client, migrationSql)
}

rmSync('/tmp/lovoo-s12-pgdata', { recursive: true, force: true })

const postgres = new EmbeddedPostgres({
  databaseDir: '/tmp/lovoo-s12-pgdata',
  user: 'postgres',
  password: 'postgres',
  port: 55432,
  persistent: false,
  autoRehydrateSymlinks: true,
  onLog: () => {},
  onError: () => {},
})

const report = {
  server: null,
  migration_ms: null,
  lock_timeout: null,
  rollback: null,
  trigger_without_execute: null,
  plans: [],
  durations_ms: [],
}

try {
  await postgres.initialise()
  await postgres.start()
  await postgres.createDatabase('s12sync')
  const version = await connect(55432)
  const versionRow = await version.query('SHOW server_version')
  report.server = versionRow.rows[0].server_version
  await query(version, stubSql)

  await query(version, 'BEGIN')
  await query(version, migrationSql)
  let rolledBack = false
  try {
    await query(version, 'SELECT 1/0')
  } catch {
    await query(version, 'ROLLBACK')
    rolledBack = true
  }
  const afterFailure = await query(version, `SELECT to_regclass('public.whatsapp_instance_sync_state') AS name`)
  check(rolledBack && afterFailure.rows[0].name == null, 'erro no fim da migration deixou a tabela criada')
  report.rollback = afterFailure.rows[0].name == null

  const holder = await connect(55432)
  const blocked = await connect(55432)
  await query(holder, 'BEGIN')
  await query(holder, 'LOCK TABLE public.whatsapp_life_instances IN SHARE ROW EXCLUSIVE MODE')
  const started = Date.now()
  let lockError = null
  try {
    await query(blocked, 'BEGIN')
    await query(blocked, migrationSql)
    await query(blocked, 'COMMIT')
  } catch (error) {
    lockError = error
    await query(blocked, 'ROLLBACK').catch(() => {})
  }
  const waited = Date.now() - started
  await query(holder, 'ROLLBACK')
  await holder.end()
  check(lockError && /lock timeout|canceling statement due to lock timeout/i.test(String(lockError.message)), `lock_timeout não interrompeu a migration: ${lockError?.message}`)
  check(waited < 8000, `lock_timeout demorou ${waited}ms`)
  const absent = await query(blocked, `SELECT to_regclass('public.whatsapp_instance_sync_state') AS name`)
  check(absent.rows[0].name == null, 'migration bloqueada deixou objeto para trás')
  report.lock_timeout = { waited_ms: waited, code: lockError?.code || null }
  await blocked.end()

  await query(version, `
    INSERT INTO public.whatsapp_life_instances
      (id, company_id, instance_name, status, provider_type, provider_token, profile_name)
    VALUES
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', '${COMPANY_A}', 'comercial', 'connected', 'uazapi', 'synthetic-a', 'Perfil A'),
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', '${COMPANY_A}', 'apagada', 'connected', 'uazapi', 'synthetic-deleted', 'Apagada'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', '${COMPANY_B}', 'fila-b', 'disconnected', 'uazapi', 'synthetic-b', 'Perfil B'),
      ('cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '${COMPANY_C}', 'meta', 'connected', 'meta', 'synthetic-meta', 'Meta'),
      ('dddddddd-dddd-4ddd-8ddd-ddddddddddd1', '${COMPANY_A}', 'qr', 'qr_pending', 'uazapi', 'synthetic-qr', 'QR'),
      ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', '${COMPANY_A}', 'sem-token', 'connected', 'uazapi', '', 'Sem token')
  `)
  await query(version, `UPDATE public.whatsapp_life_instances SET deleted_at = now() WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'`)

  const migrationStarted = Date.now()
  await applyMigration(version)
  report.migration_ms = Date.now() - migrationStarted

  const seeded = await query(version, `
    SELECT count(*)::int AS n
    FROM public.whatsapp_instance_sync_state
  `)
  check(seeded.rows[0].n === 5, `carga inicial inesperada: ${seeded.rows[0].n}`)
  const deletedSeed = await query(version, `
    SELECT count(*)::int AS n
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
  `)
  check(deletedSeed.rows[0].n === 0, 'instância já excluída entrou na carga')

  const authInsert = await connect(55432)
  await query(authInsert, 'BEGIN')
  await query(authInsert, 'SET LOCAL ROLE authenticated')
  await query(authInsert, `
    INSERT INTO public.whatsapp_life_instances
      (id, company_id, instance_name, status, provider_type, provider_token)
    VALUES ('abababab-abab-4aba-8aba-abababababab', '${COMPANY_A}', 'nova', 'connecting', 'uazapi', 'synthetic-new')
  `)
  await query(authInsert, `
    UPDATE public.whatsapp_life_instances
       SET instance_name = 'nova-nome', profile_name = 'Novo perfil',
           restriction_key = 'none', restriction_checked_at = now(),
           status = 'connected', connected_at = now()
     WHERE id = 'abababab-abab-4aba-8aba-abababababab'
  `)
  await query(authInsert, 'COMMIT')
  report.trigger_without_execute = true
  const created = await query(version, `
    SELECT company_id, lock_token, reserved_token_hash
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = 'abababab-abab-4aba-8aba-abababababab'
  `)
  check(created.rows.length === 1, 'trigger não criou a linha da instância nova')
  check(created.rows[0].reserved_token_hash == null, 'hash ficou gravado sem reserva')
  const beforeName = created.rows[0]
  const beforeTouch = await query(version, `
    SELECT next_check_at, lock_token
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
  `)
  await query(authInsert, 'BEGIN')
  await query(authInsert, 'SET LOCAL ROLE authenticated')
  await query(authInsert, `
    UPDATE public.whatsapp_life_instances
       SET instance_name = 'so-nome', profile_name = 'outro', restriction_checked_at = now()
     WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
  `)
  await query(authInsert, 'COMMIT')
  const afterName = await query(version, `
    SELECT next_check_at, lock_token, company_id
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
  `)
  check(String(afterName.rows[0].next_check_at) === String(beforeTouch.rows[0].next_check_at), 'alteração de nome moveu a fila')
  check(afterName.rows[0].lock_token == null, 'alteração de nome criou reserva')
  check(beforeName.company_id === COMPANY_A, 'empresa da linha nova divergiu')

  const denied = await connect(55432)
  for (const role of ['anon', 'authenticated']) {
    let rejected = false
    try {
      await query(denied, 'BEGIN')
      await query(denied, `SET LOCAL ROLE ${role}`)
      await query(denied, 'SELECT * FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)')
      await query(denied, 'COMMIT')
    } catch {
      rejected = true
      await query(denied, 'ROLLBACK')
    }
    check(rejected, `${role} executou a reserva`)
    let hidden = false
    try {
      await query(denied, 'BEGIN')
      await query(denied, `SET LOCAL ROLE ${role}`)
      await query(denied, 'SELECT * FROM public.whatsapp_instance_sync_state')
      await query(denied, 'COMMIT')
    } catch {
      hidden = true
      await query(denied, 'ROLLBACK')
    }
    check(hidden, `${role} leu a tabela operacional`)
  }
  await denied.end()

  const defs = await query(version, `
    SELECT proname, prosecdef, proconfig
    FROM pg_proc
    WHERE proname IN (
      'reserve_whatsapp_instance_sync',
      'apply_whatsapp_instance_sync_result',
      'whatsapp_instance_sync_queue_stats',
      'sync_whatsapp_instance_state_from_instance'
    )
  `)
  check(defs.rows.length === 4, 'função ausente')
  check(defs.rows.every((row) => row.prosecdef === true), 'função sem SECURITY DEFINER')
  check(defs.rows.every((row) => String(row.proconfig).includes('search_path=')), 'search_path ausente')
  const rls = await query(version, `
    SELECT c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'whatsapp_instance_sync_state'
  `)
  check(rls.rows[0]?.relrowsecurity === true && rls.rows[0]?.relforcerowsecurity === true, 'RLS não está forçado')
  const privileges = await query(version, `
    SELECT
      has_function_privilege('authenticated', 'public.sync_whatsapp_instance_state_from_instance()', 'execute') AS auth_trigger,
      has_function_privilege('service_role', 'public.sync_whatsapp_instance_state_from_instance()', 'execute') AS service_trigger,
      has_function_privilege('service_role', 'public.reserve_whatsapp_instance_sync(integer, integer, uuid)', 'execute') AS service_reserve,
      has_function_privilege('anon', 'public.reserve_whatsapp_instance_sync(integer, integer, uuid)', 'execute') AS anon_reserve
  `)
  check(privileges.rows[0].auth_trigger === false, 'authenticated executa a função do trigger')
  check(privileges.rows[0].service_trigger === false, 'service_role executa a função do trigger')
  check(privileges.rows[0].service_reserve === true, 'service_role perdeu a reserva')
  check(privileges.rows[0].anon_reserve === false, 'anon executa a reserva')
  const sources = await query(version, `
    SELECT pg_get_functiondef(oid) AS def
    FROM pg_proc
    WHERE proname IN (
      'reserve_whatsapp_instance_sync',
      'apply_whatsapp_instance_sync_result',
      'sync_whatsapp_instance_state_from_instance'
    )
  `)
  check(sources.rows.every((row) => !/http_|dblink|net\./i.test(row.def)), 'função SQL faz chamada externa')

  const reserveType = await query(version, `
    SELECT pg_get_function_result(oid) AS result
    FROM pg_proc
    WHERE proname = 'reserve_whatsapp_instance_sync'
  `)
  check(reserveType.rows[0].result.includes('provider_token'), 'backend não recebe a credencial necessária')
  check(!reserveType.rows[0].result.includes('reserved_token_hash'), 'hash da credencial sai na reserva')

  const sessionA = await connect(55432)
  const sessionB = await connect(55432)
  const [first, second] = await Promise.all([
    query(sessionA, 'SELECT instance_id, company_id FROM public.reserve_whatsapp_instance_sync(5, 12, NULL)'),
    query(sessionB, `SELECT instance_id, company_id FROM public.reserve_whatsapp_instance_sync(5, 12, '${COMPANY_B}')`),
  ])
  const reservedIds = [...first.rows, ...second.rows].map((row) => row.instance_id)
  check(new Set(reservedIds).size === reservedIds.length, 'reserva duplicada entre sessões')
  check(second.rows.every((row) => row.company_id === COMPANY_B), 'manual recebeu outra empresa')
  check(!reservedIds.includes('cccccccc-cccc-4ccc-8ccc-ccccccccccc1'), 'Meta foi reservada')
  check(!reservedIds.includes('dddddddd-dddd-4ddd-8ddd-ddddddddddd1'), 'qr_pending foi reservado')
  check(!reservedIds.includes('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1'), 'token vazio foi reservado')
  check(!reservedIds.includes('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'), 'excluída foi reservada')
  const openTransactions = await query(version, `
    SELECT count(*)::int AS n
    FROM pg_stat_activity
    WHERE datname = current_database()
      AND state = 'idle in transaction'
  `)
  check(openTransactions.rows[0].n === 0, 'transação ficou aberta depois da reserva')

  await query(version, `
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL, locked_until = NULL, reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL
  `)

  const quick = await query(version, `
    SELECT instance_id, company_id, lock_token, instance_status
    FROM public.reserve_whatsapp_instance_sync(1, 12, '${COMPANY_A}')
  `)
  check(quick.rows.length === 1, 'reserva rápida não devolveu linha')
  const quickRow = quick.rows[0]
  const applied = await query(version, `
    SELECT result_code, status_changed
    FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'disconnected', NULL, 30)
  `, [quickRow.instance_id, quickRow.company_id, quickRow.lock_token])
  check(applied.rows[0].result_code === 'applied' && applied.rows[0].status_changed === true, 'desconexão confirmada não gravou')
  const hashLeft = await query(version, `
    SELECT reserved_token_hash, lock_token
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = $1
  `, [quickRow.instance_id])
  check(hashLeft.rows[0].reserved_token_hash == null && hashLeft.rows[0].lock_token == null, 'hash ou reserva permaneceram após a conclusão')

  const same = await query(version, `
    SELECT instance_id, company_id, lock_token
    FROM public.reserve_whatsapp_instance_sync(1, 12, '${COMPANY_A}')
    WHERE instance_id = $1
  `, [quickRow.instance_id])
  if (same.rows[0]) {
    const unchanged = await query(version, `
      SELECT result_code, status_changed
      FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'disconnected', NULL, 30)
    `, [same.rows[0].instance_id, same.rows[0].company_id, same.rows[0].lock_token])
    check(unchanged.rows[0].result_code === 'unchanged' && unchanged.rows[0].status_changed === false, 'status igual regravou a tabela principal')
  }

  async function reserveOne(id) {
    await query(version, `
      UPDATE public.whatsapp_instance_sync_state
         SET next_check_at = clock_timestamp(), lock_token = NULL, locked_until = NULL
       WHERE instance_id = $1
    `, [id])
    const rows = await query(version, `
      SELECT instance_id, company_id, lock_token, instance_status
      FROM public.reserve_whatsapp_instance_sync(10, 12, NULL)
      WHERE instance_id = $1
    `, [id])
    return rows.rows[0]
  }

  const round = await reserveOne('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1')
  check(round, 'não reservou a instância da troca de status')
  const originalStatus = round?.instance_status
  await query(version, `UPDATE public.whatsapp_life_instances SET status = 'connected' WHERE id = $1`, [round.instance_id])
  await query(version, `UPDATE public.whatsapp_life_instances SET status = $2 WHERE id = $1`, [round.instance_id, originalStatus])
  const roundResult = await query(version, `
    SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'connected', NULL, 30)
  `, [round.instance_id, round.company_id, round.lock_token])
  const roundStatus = await query(version, `SELECT status FROM public.whatsapp_life_instances WHERE id = $1`, [round.instance_id])
  check(roundResult.rows[0].result_code === 'instance_changed', 'retorno ao status original foi aplicado')
  check(roundStatus.rows[0].status === originalStatus, 'status mudou depois do retorno ao original')

  await query(version, `UPDATE public.whatsapp_life_instances SET status = 'disconnected', deleted_at = NULL WHERE id = 'abababab-abab-4aba-8aba-abababababab'`)
  const qr = await reserveOne('abababab-abab-4aba-8aba-abababababab')
  await query(version, `UPDATE public.whatsapp_life_instances SET status = 'connected' WHERE id = $1`, [qr.instance_id])
  const qrResult = await query(version, `
    SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'disconnected', NULL, 30)
  `, [qr.instance_id, qr.company_id, qr.lock_token])
  const qrStatus = await query(version, `SELECT status FROM public.whatsapp_life_instances WHERE id = $1`, [qr.instance_id])
  check(qrResult.rows[0].result_code === 'instance_changed' && qrStatus.rows[0].status === 'connected', 'QR foi sobrescrito')

  const tokenRow = await reserveOne('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1')
  await query(version, `UPDATE public.whatsapp_life_instances SET provider_token = 'synthetic-replaced' WHERE id = $1`, [tokenRow.instance_id])
  const tokenResult = await query(version, `
    SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'disconnected', NULL, 30)
  `, [tokenRow.instance_id, tokenRow.company_id, tokenRow.lock_token])
  check(tokenResult.rows[0].result_code === 'credential_changed', 'troca de token não descartou a resposta')

  const moved = await reserveOne('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1')
  await query(version, `UPDATE public.whatsapp_life_instances SET company_id = '${COMPANY_C}' WHERE id = $1`, [moved.instance_id])
  const movedResult = await query(version, `
    SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'connected', NULL, 30)
  `, [moved.instance_id, moved.company_id, moved.lock_token])
  const movedCompany = await query(version, `
    SELECT company_id FROM public.whatsapp_instance_sync_state WHERE instance_id = $1
  `, [moved.instance_id])
  check(movedResult.rows[0].result_code === 'company_changed', 'transferência não descartou a resposta')
  check(movedCompany.rows[0].company_id === COMPANY_C, 'estado não acompanhou a empresa')

  const removed = await reserveOne('abababab-abab-4aba-8aba-abababababab')
  await query(version, `UPDATE public.whatsapp_life_instances SET deleted_at = now() WHERE id = $1`, [removed.instance_id])
  const removedResult = await query(version, `
    SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'disconnected', NULL, 30)
  `, [removed.instance_id, removed.company_id, removed.lock_token])
  check(removedResult.rows[0].result_code === 'deleted', 'exclusão durante a consulta não descartou')
  await query(version, `UPDATE public.whatsapp_life_instances SET deleted_at = NULL, status = 'connecting' WHERE id = $1`, [removed.instance_id])
  const restored = await query(version, `
    SELECT count(*)::int AS n
    FROM public.reserve_whatsapp_instance_sync(10, 12, '${COMPANY_A}')
    WHERE instance_id = $1
  `, [removed.instance_id])
  check(restored.rows[0].n === 1, 'restauração não voltou para a fila')

  await query(version, `
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL, locked_until = NULL, reserved_status = NULL,
           reserved_token_hash = NULL, reserved_updated_at = NULL,
           next_check_at = clock_timestamp()
  `)
  const expiring = await query(version, `
    SELECT instance_id, company_id, lock_token
    FROM public.reserve_whatsapp_instance_sync(2, 12, NULL)
  `)
  check(expiring.rows.length === 2, 'não reservou o par da expiração')
  const statusBeforeExpiry = await query(version, `
    SELECT status FROM public.whatsapp_life_instances WHERE id = $1
  `, [expiring.rows[0].instance_id])
  await query(version, 'SELECT pg_sleep(13)')
  const expired = await query(version, `
    SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'disconnected', NULL, 30)
  `, [expiring.rows[0].instance_id, expiring.rows[0].company_id, expiring.rows[0].lock_token])
  const expiredStatus = await query(version, `
    SELECT status FROM public.whatsapp_life_instances WHERE id = $1
  `, [expiring.rows[0].instance_id])
  check(expired.rows[0].result_code === 'expired_lock', 'reserva vencida foi aplicada')
  check(expiredStatus.rows[0].status === statusBeforeExpiry.rows[0].status, 'status mudou com reserva vencida')
  const reclaimed = await query(version, `
    SELECT instance_id FROM public.reserve_whatsapp_instance_sync(10, 12, NULL)
    WHERE instance_id = $1
  `, [expiring.rows[1].instance_id])
  check(reclaimed.rows.length === 1, 'processo interrompido não liberou a instância')

  await query(version, `
    INSERT INTO public.whatsapp_life_instances
      (id, company_id, instance_name, status, provider_type, provider_token)
    VALUES ('ffffffff-ffff-4fff-8fff-ffffffffffff', '${COMPANY_B}', 'saudavel', 'connected', 'uazapi', 'synthetic-healthy')
  `)
  await query(version, `
    UPDATE public.whatsapp_instance_sync_state
       SET next_check_at = clock_timestamp() + interval '1 day',
           lock_token = NULL, locked_until = NULL
     WHERE instance_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
  `)
  const others = await query(version, `
    SELECT instance_id, company_id, lock_token
    FROM public.reserve_whatsapp_instance_sync(5, 12, NULL)
  `)
  const healthy = others.rows.find((row) => row.instance_id === 'ffffffff-ffff-4fff-8fff-ffffffffffff')
  check(!others.rows.some((row) => row.instance_id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'), 'falha permanente bloqueou as outras instâncias')
  check(Boolean(healthy), 'fila saudável não foi reservada')
  if (healthy) {
    await query(version, `
      SELECT public.apply_whatsapp_instance_sync_result($1, $2, $3, NULL, 'http_429', $4)
    `, [healthy.instance_id, healthy.company_id, healthy.lock_token, 10 * 24 * 60 * 60])
    const scheduled = await query(version, `
      SELECT extract(epoch FROM (next_check_at - clock_timestamp()))::int AS seconds
      FROM public.whatsapp_instance_sync_state
      WHERE instance_id = $1
    `, [healthy.instance_id])
    check(scheduled.rows[0].seconds > 9 * 24 * 60 * 60, 'Retry-After longo foi antecipado')
  }

  await sessionA.end()
  await sessionB.end()
  await authInsert.end()

  const sizes = [31, 100, 500, 1000, 2500]
  let existing = Number((await query(version, 'SELECT count(*)::int AS n FROM public.whatsapp_life_instances')).rows[0].n)
  for (const size of sizes) {
    const missing = size - existing
    if (missing > 0) {
      await query(version, `
        INSERT INTO public.whatsapp_life_instances
          (company_id, instance_name, status, provider_type, provider_token)
        SELECT
          (ARRAY['${COMPANY_A}','${COMPANY_B}','${COMPANY_C}']::uuid[])[1 + (g % 3)],
          'sintetica-' || g,
          (ARRAY['connected','disconnected','connecting'])[1 + (g % 3)],
          'uazapi',
          'synthetic-bulk-' || g
        FROM generate_series($1::int, $2::int) AS g
      `, [existing + 1, size])
      existing = size
    }
    await query(version, 'ANALYZE public.whatsapp_life_instances, public.whatsapp_instance_sync_state')
    await query(version, `
      UPDATE public.whatsapp_instance_sync_state
         SET lock_token = NULL, locked_until = NULL, next_check_at = clock_timestamp()
    `)
    const explained = await query(version, `
      EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
      SELECT s.instance_id
      FROM public.whatsapp_instance_sync_state s
      JOIN public.whatsapp_life_instances i
        ON i.id = s.instance_id
       AND i.company_id = s.company_id
      WHERE i.deleted_at IS NULL
        AND i.provider_type = 'uazapi'
        AND i.provider_token IS NOT NULL
        AND btrim(i.provider_token) <> ''
        AND i.status IN ('connected', 'disconnected', 'connecting')
        AND s.next_check_at <= clock_timestamp()
        AND (s.locked_until IS NULL OR s.locked_until <= clock_timestamp())
      ORDER BY s.next_check_at, s.company_id, s.instance_id
      LIMIT 1
      FOR UPDATE OF s SKIP LOCKED
    `)
    const reserveStarted = Date.now()
    await query(version, 'SELECT instance_id FROM public.reserve_whatsapp_instance_sync(5, 12, NULL)')
    const reserveMs = Date.now() - reserveStarted
    const applyTarget = await query(version, `
      SELECT instance_id, company_id, lock_token
      FROM public.whatsapp_instance_sync_state s
      WHERE lock_token IS NOT NULL
      LIMIT 1
    `)
    const applyStarted = Date.now()
    if (applyTarget.rows[0]) {
      await query(version, `
        SELECT result_code FROM public.apply_whatsapp_instance_sync_result($1, $2, $3, 'connected', NULL, 30)
      `, [applyTarget.rows[0].instance_id, applyTarget.rows[0].company_id, applyTarget.rows[0].lock_token])
    }
    const applyMs = Date.now() - applyStarted
    const statsStarted = Date.now()
    await query(version, 'SELECT * FROM public.whatsapp_instance_sync_queue_stats()')
    const statsMs = Date.now() - statsStarted
    const planText = explained.rows.map((row) => row['QUERY PLAN']).join('\n')
    report.plans.push({
      instances: size,
      plan: planText,
      scan: planText.split('\n').filter((line) => /Scan|LockRows|Rows Removed/.test(line)).join(' | '),
    })
    report.durations_ms.push({ instances: size, reserve: reserveMs, apply: applyMs, stats: statsMs })
    await query(version, `
      UPDATE public.whatsapp_instance_sync_state
         SET lock_token = NULL, locked_until = NULL
    `)
  }

  await version.end()
} catch (error) {
  failures.push(error?.message || String(error))
  console.error(error?.stack || error)
} finally {
  for (const client of clients) {
    await client.end().catch(() => {})
  }
  await postgres.stop().catch(() => {})
}

const safePlans = report.plans.map((item) => ({
  instances: item.instances,
  index: /Index Scan|Bitmap/i.test(item.plan),
  execution_ms: Number((item.plan.match(/Execution Time: ([0-9.]+) ms/) || [])[1] || 0),
  scan: item.scan,
}))
console.log(JSON.stringify({
  server: report.server,
  migration_ms: report.migration_ms,
  lock_timeout: report.lock_timeout,
  rollback: report.rollback,
  trigger_without_execute: report.trigger_without_execute,
  durations_ms: report.durations_ms,
  plans: safePlans,
  failures,
}, null, 2))
if (failures.length > 0) process.exitCode = 1
