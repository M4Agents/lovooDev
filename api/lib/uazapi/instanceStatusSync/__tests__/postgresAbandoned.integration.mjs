import { readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const baseSql = readFileSync(resolve(
  here,
  '../../../../../supabase/migrations/20261214201837_whatsapp_instance_sync_state.sql',
), 'utf8')
const fixSql = readFileSync(resolve(
  here,
  '../../../../../supabase/migrations/20261215134638_whatsapp_sync_abandoned_reservation.sql',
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
const STUCK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
const failures = []
const clients = []

function check(condition, message) {
  if (!condition) failures.push(message)
}

async function connect(port) {
  const client = new Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'postgres',
    database: 's12abandoned',
  })
  client.on('error', () => {})
  await client.connect()
  clients.push(client)
  return client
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
  updated_at timestamp DEFAULT now()
);

GRANT SELECT, UPDATE ON public.whatsapp_life_instances TO service_role;
`

rmSync('/tmp/lovoo-s12-abandoned-pgdata', { recursive: true, force: true })

const postgres = new EmbeddedPostgres({
  databaseDir: '/tmp/lovoo-s12-abandoned-pgdata',
  user: 'postgres',
  password: 'postgres',
  port: 55434,
  persistent: false,
  autoRehydrateSymlinks: true,
  onLog: () => {},
  onError: () => {},
})

try {
  await postgres.initialise()
  await postgres.start()
  await postgres.createDatabase('s12abandoned')
  const db = await connect(55434)
  await db.query(stubSql)
  await db.query(baseSql)
  await db.query(`
    INSERT INTO public.whatsapp_life_instances
      (id, company_id, instance_name, status, provider_type, provider_token)
    VALUES
      ('${STUCK}', '${COMPANY_A}', 'presa', 'connected', 'uazapi', 'synthetic-stuck'),
      ('${OTHER}', '${COMPANY_B}', 'livre', 'disconnected', 'uazapi', 'synthetic-other')
  `)

  const first = await db.query(
    'SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)',
  )
  check(first.rows[0]?.instance_id === STUCK, 'a reserva inicial não escolheu a instância mais antiga')
  await db.query(`
    UPDATE public.whatsapp_instance_sync_state
       SET locked_until = pg_catalog.clock_timestamp() - interval '1 second'
     WHERE instance_id = '${STUCK}'
  `)
  const repeated = await db.query(
    'SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)',
  )
  check(repeated.rows[0]?.instance_id === STUCK, 'antes da correção a reserva expirada não se repetiu')
  await db.query(`
    UPDATE public.whatsapp_instance_sync_state
       SET locked_until = pg_catalog.clock_timestamp() - interval '1 second'
     WHERE instance_id = '${STUCK}'
  `)

  await db.query(fixSql)
  const healed = await db.query(
    'SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)',
  )
  check(healed.rows.length === 1 && healed.rows[0].instance_id === OTHER, 'a correção devolveu a instância abandonada em vez da outra')

  const stuck = await db.query(`
    SELECT failure_count, last_error_code, lock_token IS NOT NULL AS has_lock,
           next_check_at > pg_catalog.clock_timestamp() AS deferred,
           floor(extract(epoch FROM (next_check_at - pg_catalog.clock_timestamp())))::int AS wait_seconds
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = '${STUCK}'
  `)
  check(stuck.rows[0].failure_count === 1, `failure_count ${stuck.rows[0]?.failure_count}`)
  check(stuck.rows[0].last_error_code === 'abandoned_reservation', `código ${stuck.rows[0]?.last_error_code}`)
  check(stuck.rows[0].has_lock === false, 'a trava expirada continuou gravada')
  check(stuck.rows[0].deferred === true, 'a instância abandonada continuou vencida')
  check(stuck.rows[0].wait_seconds >= 29 && stuck.rows[0].wait_seconds <= 31, `backoff ${stuck.rows[0]?.wait_seconds}`)

  const status = await db.query(
    `SELECT status FROM public.whatsapp_life_instances WHERE id = '${STUCK}'`,
  )
  check(status.rows[0].status === 'connected', 'a recuperação alterou o status')

  await db.query(`
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = pg_catalog.gen_random_uuid(),
           locked_until = pg_catalog.clock_timestamp() - interval '1 second',
           next_check_at = pg_catalog.clock_timestamp() - interval '1 second'
     WHERE instance_id = '${STUCK}'
  `)
  const second = await db.query(
    'SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)',
  )
  check(second.rows.length === 0, 'a segunda falha ocupou o lote de uma reserva ainda ativa')
  const backoff = await db.query(`
    SELECT failure_count,
           floor(extract(epoch FROM (next_check_at - pg_catalog.clock_timestamp())))::int AS wait_seconds
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = '${STUCK}'
  `)
  check(backoff.rows[0].failure_count === 2, `segunda falha ${backoff.rows[0]?.failure_count}`)
  check(backoff.rows[0].wait_seconds >= 59 && backoff.rows[0].wait_seconds <= 61, `segundo backoff ${backoff.rows[0]?.wait_seconds}`)

  const active = await db.query(`
    SELECT lock_token IS NOT NULL AS has_lock
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = '${OTHER}'
  `)
  check(active.rows[0].has_lock === true, 'a reserva válida da outra instância foi substituída')

  await db.query(`
    UPDATE public.whatsapp_instance_sync_state
       SET last_error_code = 'invalid_token',
           failure_count = 4,
           lock_token = pg_catalog.gen_random_uuid(),
           locked_until = pg_catalog.clock_timestamp() - interval '1 second',
           next_check_at = pg_catalog.clock_timestamp() - interval '1 second'
     WHERE instance_id = '${STUCK}'
  `)
  await db.query('SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)')
  const kept = await db.query(`
    SELECT last_error_code, failure_count, lock_token IS NOT NULL AS has_lock,
           floor(extract(epoch FROM (next_check_at - pg_catalog.clock_timestamp())))::int AS wait_seconds,
           (SELECT status FROM public.whatsapp_life_instances WHERE id = '${STUCK}') AS status
    FROM public.whatsapp_instance_sync_state
    WHERE instance_id = '${STUCK}'
  `)
  check(kept.rows[0].last_error_code === 'invalid_token', `token inválido substituído por ${kept.rows[0]?.last_error_code}`)
  check(kept.rows[0].failure_count === 5, `falha preservada ${kept.rows[0]?.failure_count}`)
  check(kept.rows[0].has_lock === false, 'preservação manteve a trava expirada')
  check(kept.rows[0].wait_seconds >= 899 && kept.rows[0].wait_seconds <= 901, `backoff terminal ${kept.rows[0]?.wait_seconds}`)
  check(kept.rows[0].status === 'connected', 'preservação alterou o status')

  await db.query(`
    UPDATE public.whatsapp_instance_sync_state
       SET lock_token = NULL, locked_until = NULL, next_check_at = pg_catalog.clock_timestamp() - interval '1 second'
     WHERE instance_id IN ('${STUCK}', '${OTHER}')
  `)
  const holder = await connect(55434)
  await holder.query('BEGIN')
  await holder.query(`SELECT id FROM public.whatsapp_life_instances WHERE id = '${STUCK}' FOR UPDATE`)
  const concurrent = await db.query(
    'SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)',
  )
  check(concurrent.rows.length === 1 && concurrent.rows[0].instance_id === OTHER, 'a sessão concorrente reservou a instância bloqueada')
  await holder.query('ROLLBACK')

  await db.query('BEGIN')
  await db.query('SET LOCAL ROLE authenticated')
  let denied = false
  try {
    await db.query('SELECT instance_id FROM public.reserve_whatsapp_instance_sync(1, 12, NULL)')
  } catch (error) {
    denied = error.code === '42501'
  }
  await db.query('ROLLBACK')
  check(denied, 'authenticated conseguiu executar a reserva')

  console.log(JSON.stringify({ failures }))
} catch (error) {
  console.error(JSON.stringify({ failures, error: error.message }))
  process.exitCode = 1
} finally {
  for (const client of clients) {
    await client.end().catch(() => {})
  }
  await postgres.stop().catch(() => {})
  if (failures.length > 0) process.exitCode = 1
}
