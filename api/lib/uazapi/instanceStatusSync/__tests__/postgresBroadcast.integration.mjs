import { readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const migrationSql = readFileSync(resolve(
  here,
  '../../../../../supabase/migrations/20261215135146_whatsapp_instance_status_broadcast.sql',
), 'utf8')
const signalSql = readFileSync(resolve(
  here,
  '../../../../../supabase/migrations/20261216130000_whatsapp_instance_status_signal.sql',
), 'utf8')
const { default: EmbeddedPostgres } = await import(pathToFileURL(
  '/tmp/lovoo-s12-pgkit/node_modules/embedded-postgres/dist/index.js',
).href)
const pgModule = await import(pathToFileURL(
  '/tmp/lovoo-s12-pgkit/node_modules/pg/lib/index.js',
).href)
const Client = pgModule.Client || pgModule.default?.Client

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const PARENT = '33333333-3333-4333-8333-333333333333'
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SELLER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OUTSIDER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const PARENT_ADMIN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const DUPLICATE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const MINE = '10000000-0000-4000-8000-000000000001'
const THEIRS = '10000000-0000-4000-8000-000000000002'
const META = '10000000-0000-4000-8000-000000000003'
const GONE = '10000000-0000-4000-8000-000000000004'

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
    database: 's13sync',
  })
  client.on('error', () => {})
  await client.connect()
  clients.push(client)
  return client
}

const stubSql = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN NOSUPERUSER BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE public.companies (
  id uuid PRIMARY KEY,
  parent_company_id uuid
);
CREATE TABLE public.company_users (
  user_id uuid NOT NULL,
  company_id uuid NOT NULL,
  role text NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.whatsapp_life_instances (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  instance_name varchar(100) NOT NULL,
  status varchar(20) DEFAULT 'disconnected',
  provider_type varchar(20) NOT NULL DEFAULT 'uazapi',
  provider_token text,
  phone_number text,
  deleted_at timestamptz,
  connected_at timestamp,
  updated_at timestamp DEFAULT now(),
  assigned_user_id uuid,
  available_to_all boolean NOT NULL DEFAULT false
);
CREATE FUNCTION public.update_whatsapp_life_instances_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER trigger_whatsapp_life_instances_updated_at
BEFORE UPDATE ON public.whatsapp_life_instances
FOR EACH ROW EXECUTE FUNCTION public.update_whatsapp_life_instances_updated_at();

CREATE FUNCTION public.auth_user_is_parent_admin(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.company_users cu
    JOIN public.companies c ON c.id = p_company_id
    WHERE cu.user_id = auth.uid()
      AND cu.company_id = c.parent_company_id
      AND cu.is_active IS TRUE
      AND cu.role IN ('super_admin', 'system_admin')
  )
$$;

CREATE SCHEMA IF NOT EXISTS realtime;
GRANT USAGE ON SCHEMA realtime TO authenticated, service_role;
CREATE TABLE realtime.messages (
  id bigserial PRIMARY KEY,
  topic text,
  extension text,
  payload jsonb,
  event text,
  private boolean,
  inserted_at timestamptz DEFAULT now()
);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT current_setting('realtime.topic', true)
$$;
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO realtime.messages (topic, extension, payload, event, private)
  VALUES (topic, 'broadcast', payload, event, private);
END;
$$;
REVOKE ALL ON FUNCTION realtime.send(jsonb, text, text, boolean) FROM PUBLIC;
GRANT SELECT, INSERT ON realtime.messages TO authenticated;
GRANT SELECT, UPDATE ON public.whatsapp_life_instances TO service_role;
GRANT SELECT ON public.whatsapp_life_instances TO authenticated;
`

rmSync('/tmp/lovoo-s13-pgdata', { recursive: true, force: true })
const postgres = new EmbeddedPostgres({
  databaseDir: '/tmp/lovoo-s13-pgdata',
  user: 'postgres',
  password: 'postgres',
  port: 55433,
  persistent: false,
  autoRehydrateSymlinks: true,
  onLog: () => {},
  onError: () => {},
})

async function asUser(client, userId, topic, sql, params = []) {
  await client.query('BEGIN')
  await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId])
  if (topic) await client.query(`SELECT set_config('realtime.topic', $1, true)`, [topic])
  await client.query('SET LOCAL ROLE authenticated')
  try {
    const result = await client.query(sql, params)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

try {
  await postgres.initialise()
  await postgres.start()
  await postgres.createDatabase('s13sync')
  const db = await connect(55433)
  await db.query(stubSql)
  await db.query('BEGIN')
  await db.query(migrationSql)
  await db.query('ROLLBACK')
  const rolled = await db.query(`SELECT to_regprocedure('public.broadcast_whatsapp_instance_status()') AS name`)
  check(rolled.rows[0].name == null, 'rollback da migration de broadcast deixou a função')
  await db.query(migrationSql)
  await db.query(signalSql)

  await db.query(`
    INSERT INTO public.companies (id, parent_company_id) VALUES
      ($1, $3), ($2, NULL), ($3, NULL)
  `, [COMPANY, OTHER, PARENT])
  await db.query(`
    INSERT INTO public.company_users (user_id, company_id, role, is_active) VALUES
      ($1, $2, 'admin', true),
      ($3, $2, 'seller', true),
      ($4, $5, 'admin', true),
      ($6, $7, 'super_admin', true),
      ($8, $2, 'seller', true),
      ($8, $2, 'admin', true)
  `, [ADMIN, COMPANY, SELLER, OUTSIDER, OTHER, PARENT_ADMIN, PARENT, DUPLICATE])
  await db.query(`
    INSERT INTO public.whatsapp_life_instances
      (id, company_id, instance_name, status, provider_type, assigned_user_id, available_to_all)
    VALUES
      ($1, $2, 'Minha', 'connected', 'uazapi', $3, false),
      ($4, $2, 'Outra', 'connected', 'uazapi', $5, false),
      ($6, $2, 'Meta', 'connected', 'meta', $3, true),
      ($7, $2, 'Apagada', 'connected', 'uazapi', $3, false)
  `, [MINE, COMPANY, SELLER, THEIRS, OUTSIDER, META, GONE])

  await db.query(`UPDATE public.whatsapp_life_instances SET instance_name = 'Minha 2' WHERE id = $1`, [MINE])
  const unchanged = await db.query('SELECT count(*)::int AS total FROM realtime.messages')
  check(unchanged.rows[0].total === 0, 'atualização sem mudança de status emitiu evento')

  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'disconnected' WHERE id = $1`, [MINE])
  const first = await db.query('SELECT topic, event, private, payload FROM realtime.messages')
  check(first.rows.length === 1, 'desconexão confirmada não emitiu um evento')
  const payload = first.rows[0]?.payload || {}
  check(first.rows[0]?.event === 'instance_status' && first.rows[0]?.private === true, 'evento não é broadcast privado')
  check(first.rows[0]?.topic === `wi-status:${COMPANY}:${MINE}`, 'tópico não identifica a instância já assinada')
  const keys = Object.keys(payload).sort().join(',')
  check(keys === 'signal' && payload.signal === 1, `payload deixou de ser só sinal: ${keys}`)
  const serialized = JSON.stringify(payload)
  check(!serialized.includes('status') && !serialized.includes('Minha') && !serialized.includes('phone') && !serialized.includes('token'), 'payload contém dado da instância')

  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'connected', connected_at = now() WHERE id = $1`, [MINE])
  const reconnected = await db.query('SELECT count(*)::int AS total FROM realtime.messages')
  check(reconnected.rows[0].total === 2, 'reconexão confirmada não emitiu evento')

  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'disconnected' WHERE id = $1`, [THEIRS])
  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'disconnected' WHERE id = $1`, [META])
  await db.query(`UPDATE public.whatsapp_life_instances SET deleted_at = now() WHERE id = $1`, [GONE])
  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'disconnected' WHERE id = $1`, [GONE])
  const limited = await db.query('SELECT count(*)::int AS total FROM realtime.messages')
  check(limited.rows[0].total === 3, 'Meta ou instância apagada emitiu evento')

  await db.query(`
    CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean)
    RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broadcast down'; END $$
  `)
  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'connecting' WHERE id = $1`, [MINE])
  const kept = await db.query(`SELECT status FROM public.whatsapp_life_instances WHERE id = $1`, [MINE])
  const stillThree = await db.query('SELECT count(*)::int AS total FROM realtime.messages')
  check(kept.rows[0].status === 'connecting' && stillThree.rows[0].total === 3, 'falha do broadcast desfez o status')

  const topic = `wi-status:${COMPANY}:${MINE}`
  const otherTopic = `wi-status:${COMPANY}:${THEIRS}`
  const sellerMine = await asUser(db, SELLER, topic, 'SELECT count(*)::int AS total FROM realtime.messages')
  check(sellerMine.rows[0].total === 2, 'seller autorizado não leu o próprio evento')
  let sellerOther = 0
  try {
    const hidden = await asUser(db, SELLER, otherTopic, 'SELECT count(*)::int AS total FROM realtime.messages')
    sellerOther = hidden.rows[0].total
  } catch {
    sellerOther = 0
  }
  check(sellerOther === 0, 'seller leu instância não atribuída')
  let outsider = 0
  try {
    const hidden = await asUser(db, OUTSIDER, topic, 'SELECT count(*)::int AS total FROM realtime.messages')
    outsider = hidden.rows[0].total
  } catch {
    outsider = 0
  }
  check(outsider === 0, 'usuário de outra empresa leu o evento')
  const admin = await asUser(db, ADMIN, topic, 'SELECT count(*)::int AS total FROM realtime.messages')
  check(admin.rows[0].total >= 1, 'administrador não leu evento da própria empresa')
  const parent = await asUser(db, PARENT_ADMIN, topic, 'SELECT count(*)::int AS total FROM realtime.messages')
  check(parent.rows[0].total >= 1, 'administrador da empresa pai não leu o evento')
  let duplicate = 0
  try {
    const hidden = await asUser(db, DUPLICATE, topic, 'SELECT count(*)::int AS total FROM realtime.messages')
    duplicate = hidden.rows[0].total
  } catch {
    duplicate = 0
  }
  check(duplicate === 0, 'vínculo duplicado recebeu o evento')

  const sellerRead = await asUser(
    db,
    SELLER,
    null,
    'SELECT * FROM public.read_whatsapp_instance_status_signal($1, $2)',
    [COMPANY, MINE],
  )
  const sellerKeys = Object.keys(sellerRead.rows[0] || {}).sort().join(',')
  check(sellerRead.rows.length === 1 && sellerRead.rows[0].status === 'connecting', 'seller atribuído não releu o próprio status')
  check(sellerKeys === 'connected_at,instance_name,status,version', `releitura expôs coluna inesperada: ${sellerKeys}`)
  const sellerHidden = await asUser(
    db,
    SELLER,
    null,
    'SELECT status FROM public.read_whatsapp_instance_status_signal($1, $2)',
    [COMPANY, THEIRS],
  )
  check(sellerHidden.rows.length === 0, 'seller leu status de instância não atribuída')
  await db.query('UPDATE public.whatsapp_life_instances SET assigned_user_id = $1 WHERE id = $2', [OUTSIDER, MINE])
  const sellerRevoked = await asUser(
    db,
    SELLER,
    null,
    'SELECT status FROM public.read_whatsapp_instance_status_signal($1, $2)',
    [COMPANY, MINE],
  )
  check(sellerRevoked.rows.length === 0, 'seller sem atribuição continuou lendo o status')
  await db.query('UPDATE public.company_users SET is_active = false WHERE user_id = $1 AND role = $2', [SELLER, 'seller'])
  const sellerInactive = await asUser(
    db,
    SELLER,
    null,
    'SELECT status FROM public.read_whatsapp_instance_status_signal($1, $2)',
    [COMPANY, MINE],
  )
  check(sellerInactive.rows.length === 0, 'seller inativo continuou lendo o status')
  await db.query('UPDATE public.whatsapp_life_instances SET assigned_user_id = $1 WHERE id = $2', [SELLER, MINE])
  const adminRead = await asUser(
    db,
    ADMIN,
    null,
    'SELECT status, instance_name FROM public.read_whatsapp_instance_status_signal($1, $2)',
    [COMPANY, MINE],
  )
  check(adminRead.rows.length === 1 && adminRead.rows[0].instance_name === 'Minha 2', 'administrador não releu a instância da empresa')
  const outsiderRead = await asUser(
    db,
    OUTSIDER,
    null,
    'SELECT status FROM public.read_whatsapp_instance_status_signal($1, $2)',
    [COMPANY, MINE],
  )
  check(outsiderRead.rows.length === 0, 'usuário de outra empresa releu o status')

  let inserted = false
  try {
    await asUser(
      db,
      ADMIN,
      topic,
      `INSERT INTO realtime.messages (topic, extension, payload, event, private)
       VALUES ($1, 'broadcast', '{"status":"disconnected"}'::jsonb, 'instance_status', true)`,
      [topic],
    )
    inserted = true
  } catch {
    inserted = false
  }
  check(!inserted, 'usuário autenticado publicou evento falso')

  let called = false
  try {
    await asUser(db, ADMIN, topic, 'SELECT public.broadcast_whatsapp_instance_status()')
    called = true
  } catch {
    called = false
  }
  check(!called, 'usuário autenticado executou a função do trigger')

  await db.query(`
    CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean)
    RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO realtime.messages (topic, extension, payload, event, private)
      VALUES (topic, 'broadcast', payload, event, private);
    END $$
  `)
  await db.query('REVOKE ALL ON FUNCTION realtime.send(jsonb, text, text, boolean) FROM PUBLIC')
  await db.query('SET ROLE service_role')
  await db.query(`UPDATE public.whatsapp_life_instances SET status = 'connected' WHERE id = $1`, [THEIRS])
  await db.query('RESET ROLE')
  const byService = await db.query(`SELECT count(*)::int AS total FROM realtime.messages WHERE topic = $1`, [otherTopic])
  check(byService.rows[0].total === 2, 'trigger não disparou sem EXECUTE para service_role')
} catch (error) {
  failures.push(error?.message || String(error))
  console.error(error?.stack || error)
} finally {
  for (const client of clients) await client.end().catch(() => {})
  await postgres.stop().catch(() => {})
}

console.log(JSON.stringify({ failures }, null, 2))
if (failures.length > 0) process.exitCode = 1
