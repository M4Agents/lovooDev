#!/bin/bash
# Executor da Fase 1. So roda depois do Docker Desktop estar no ar.
# Nao le supabase/config.toml, nao usa a CLI do Supabase e nao abre
# o projeto etzdsywunlpbgxkphuil.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
TESTDIR="$(cd "$(dirname "$0")" && pwd)"
MIGRATION="$ROOT/supabase/migrations/20261208193000_guard_sync_lead_name_from_conversation.sql"
ROLLBACK="$ROOT/supabase/rollback/20261208193000_guard_sync_lead_name_from_conversation.DO_NOT_APPLY.sql"
CONTAINER="lovoo-fase1-pg-discard"
PORT="55432"
IMAGE="postgres:15.8"
DB="fase1_discard"
ATOMIC="fase1_atomic"

unset DATABASE_URL SUPABASE_DB_URL SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY || true

die() {
  echo "ERRO: $*" >&2
  exit 1
}

if [[ "${1:-}" == "down" ]]; then
  command -v docker >/dev/null 2>&1 || die "docker ausente"
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  echo "container $CONTAINER removido"
  exit 0
fi

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "Docker Desktop nao esta utilizavel nesta maquina."
  echo "Acao manual: instalar o Docker Desktop para Mac Intel, abrir o aplicativo e esperar o engine ficar em execucao."
  echo "Nenhum teste foi executado."
  exit 2
fi

[[ -f "$MIGRATION" && -f "$ROLLBACK" ]] || die "migration ou rollback ausente"

if (echo >/dev/tcp/127.0.0.1/"$PORT") >/dev/null 2>&1; then
  die "a porta 127.0.0.1:$PORT ja esta em uso"
fi

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true

DB_PASSWORD="$(openssl rand -hex 24)"
[[ "${#DB_PASSWORD}" -eq 48 ]] || die "nao foi possivel gerar senha temporaria"
export POSTGRES_PASSWORD="$DB_PASSWORD"
unset DB_PASSWORD
set +e
docker run -d \
  --name "$CONTAINER" \
  -p "127.0.0.1:${PORT}:5432" \
  -e POSTGRES_PASSWORD \
  -e POSTGRES_DB="$DB" \
  -e POSTGRES_INITDB_ARGS="--locale=en_US.UTF-8" \
  "$IMAGE" >/dev/null
DOCKER_CODE=$?
set -e
unset POSTGRES_PASSWORD
[[ "$DOCKER_CODE" -eq 0 ]] || die "nao foi possivel iniciar o container descartavel"

cleanup_fail() {
  echo "O container $CONTAINER foi mantido para inspecao. Remova com: bash $0 down" >&2
}
trap cleanup_fail ERR

for _ in $(seq 1 40); do
  if docker exec "$CONTAINER" pg_isready -U postgres -d "$DB" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$CONTAINER" pg_isready -U postgres -d "$DB" >/dev/null 2>&1 || die "Postgres nao ficou pronto"

HOST_IP="$(docker inspect -f '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostIp}}' "$CONTAINER")"
HOST_PORT="$(docker inspect -f '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}' "$CONTAINER")"
[[ "$HOST_IP" == "127.0.0.1" && "$HOST_PORT" == "$PORT" ]] || die "publicacao fora do loopback: ${HOST_IP}:${HOST_PORT}"

PROOF="$(docker exec "$CONTAINER" psql -tA -U postgres -d "$DB" -c \
  "SELECT current_database() || '|' || current_user || '|' || current_setting('server_version') || '|' || current_setting('lc_ctype')")"
echo "isolamento: $PROOF"
echo "$PROOF" | grep -q "^${DB}|postgres|15.8|" || die "destino inesperado: $PROOF"
echo "$PROOF" | grep -qi "en_US" || die "locale diferente de en_US: $PROOF"

if docker exec "$CONTAINER" psql -tA -U postgres -d "$DB" -c \
  "SELECT count(*) FROM pg_settings WHERE setting ILIKE '%etzdsywunlpbgxkphuil%' OR setting ILIKE '%supabase.co%'" \
  | grep -q '^0$'; then
  :
else
  die "configuracao do projeto compartilhado apareceu no container"
fi

echo "isolamento comprovado: container=$CONTAINER imagem=$IMAGE host=127.0.0.1 porta=$PORT banco=$DB usuario=postgres"

docker exec "$CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$DB" -c \
  "ALTER ROLE postgres SET lovoo.allow_fase1_isolated_tests = 'yes'" >/dev/null

docker exec "$CONTAINER" mkdir -p /opt/fase1
docker cp "$TESTDIR/." "$CONTAINER:/opt/fase1/"
docker cp "$MIGRATION" "$CONTAINER:/opt/fase1/migration.sql"
docker cp "$ROLLBACK" "$CONTAINER:/opt/fase1/rollback.sql"

psql_f() {
  local db="$1"
  local file="$2"
  docker exec -e PGOPTIONS="-c lovoo.allow_fase1_isolated_tests=yes" \
    "$CONTAINER" psql -v ON_ERROR_STOP=1 --single-transaction \
    -U postgres -d "$db" -f "$file"
}

install_base() {
  local db="$1"
  psql_f "$db" /opt/fase1/01_schema_minimo.sql
  psql_f "$db" /opt/fase1/rollback.sql
  psql_f "$db" /opt/fase1/02_trigger_historica.sql
}

echo "T-atomicidade: preparando banco $ATOMIC"
docker exec "$CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$DB" -c \
  "CREATE DATABASE $ATOMIC" >/dev/null
install_base "$ATOMIC"
psql_f "$ATOMIC" /opt/fase1/40_probe.sql
set +e
ATOMIC_LOG="$(mktemp)"
docker exec "$CONTAINER" psql -v ON_ERROR_STOP=1 --single-transaction \
  -U postgres -d "$ATOMIC" -f /opt/fase1/migration.sql >"$ATOMIC_LOG" 2>&1
ATOMIC_CODE=$?
set -e
if [[ "$ATOMIC_CODE" -eq 0 ]]; then
  cat "$ATOMIC_LOG" >&2
  die "atomicidade: a migration incompativel nao falhou"
fi
grep -q "fora de public.chat_conversations" "$ATOMIC_LOG" || {
  cat "$ATOMIC_LOG" >&2
  die "atomicidade: a falha nao foi a verificacao da trigger"
}
psql_f "$ATOMIC" /opt/fase1/41_assert_atomic.sql
echo "atomicidade: PASSOU no banco descartavel"

echo "instalando base e registros preexistentes"
install_base "$DB"
psql_f "$DB" /opt/fase1/30_capture_baseline.sql
psql_f "$DB" /opt/fase1/03_fixture_preexistente.sql
psql_f "$DB" /opt/fase1/04_snapshot.sql
psql_f "$DB" /opt/fase1/migration.sql
psql_f "$DB" /opt/fase1/05_assert_t28.sql
echo "T28: PASSOU"
psql_f "$DB" /opt/fase1/06_assert_comportamento.sql
echo "T01-T16, T19, T20, T23, T27: PASSOU"
echo "T22: NAO EXECUTADO. move_opportunity e o funil real nao estao no schema minimo."
psql_f "$DB" /opt/fase1/07_assert_rls.sql
echo "T17/T18: PASSOU na policy simplificada. RLS de producao nao foi reproduzida."
psql_f "$DB" /opt/fase1/31_capture_post_migration.sql
psql_f "$DB" /opt/fase1/migration.sql
psql_f "$DB" /opt/fase1/32_assert_reapply.sql
echo "T24: PASSOU"

run_pair() {
  local label="$1"
  local fragment="$2"
  local afile="$3"
  local bfile="$4"
  local alog blog pid_a pid_b row
  alog="$(mktemp)"
  blog="$(mktemp)"
  docker exec -e PGOPTIONS="-c lovoo.allow_fase1_isolated_tests=yes" \
    "$CONTAINER" psql -v ON_ERROR_STOP=1 -tA -U postgres -d "$DB" \
    -f "/opt/fase1/$afile" >"$alog" 2>&1 &
  local apid=$!
  local i
  for i in $(seq 1 40); do
    grep -q "|HOLDING_${label}" "$alog" && break
    if ! kill -0 "$apid" 2>/dev/null; then
      cat "$alog" >&2
      die "T21${label}: sessao A encerrou antes de segurar a linha"
    fi
    sleep 0.25
  done
  grep -q "|HOLDING_${label}" "$alog" || { cat "$alog" >&2; die "T21${label}: sem HOLDING"; }
  pid_a="$(sed -n "s/^\\([0-9][0-9]*\\)|HOLDING_${label}.*/\\1/p" "$alog" | head -1)"
  [[ "$pid_a" =~ ^[0-9]+$ ]] || die "T21${label}: pid A invalido"

  docker exec -e PGOPTIONS="-c lovoo.allow_fase1_isolated_tests=yes" \
    "$CONTAINER" psql -v ON_ERROR_STOP=1 -tA -U postgres -d "$DB" \
    -f "/opt/fase1/$bfile" >"$blog" 2>&1 &
  local bpid=$!
  for i in $(seq 1 40); do
    grep -q "|BSTART_${label}" "$blog" && break
    if ! kill -0 "$bpid" 2>/dev/null; then
      cat "$blog" >&2
      die "T21${label}: sessao B encerrou antes do UPDATE"
    fi
    sleep 0.25
  done
  pid_b="$(sed -n "s/^\\([0-9][0-9]*\\)|BSTART_${label}.*/\\1/p" "$blog" | head -1)"
  [[ "$pid_b" =~ ^[0-9]+$ ]] || die "T21${label}: pid B invalido"
  [[ "$pid_a" != "$pid_b" ]] || die "T21${label}: as sessoes nao sao distintas"

  local saw=0
  for i in $(seq 1 40); do
    row="$(docker exec "$CONTAINER" psql -tA -U postgres -d "$DB" -c \
      "SELECT coalesce(wait_event_type, '') FROM pg_stat_activity WHERE pid = ${pid_b}")"
    row="$(echo "$row" | tr -d '[:space:]')"
    if [[ "$row" == "Lock" ]]; then
      saw=1
      break
    fi
    sleep 0.25
  done
  if [[ "$saw" -ne 1 ]]; then
    docker exec "$CONTAINER" psql -U postgres -d "$DB" -c \
      "SELECT pid, wait_event_type, wait_event, left(query, 160) FROM pg_stat_activity WHERE datname = '${DB}'" >&2 || true
    cat "$alog" "$blog" >&2
    die "T21${label}: a sessao B nao aguardou bloqueio"
  fi
  wait "$apid" || { cat "$alog" >&2; die "T21${label}: sessao A falhou"; }
  wait "$bpid" || { cat "$blog" >&2; die "T21${label}: sessao B falhou"; }
  echo "T21${label}: sessoes $pid_a e $pid_b, bloqueio observado em $fragment"
}

run_pair A "aaaaaaaa-0000-4000-8000-000000009121" 21a_session_a.sql 21a_session_b.sql
run_pair B "aaaaaaaa-0000-4000-8000-000000009122" 21b_session_a.sql 21b_session_b.sql
psql_f "$DB" /opt/fase1/42_assert_concorrencia.sql
echo "T21: PASSOU"
echo "T21B limitacao: o lead inicial era placeholder e igual ao contact_name anterior depois do COMMIT. A regra original permite copiar o nome valido. Um nome valido diferente de '.' nao seria substituido por esse segundo nome."

psql_f "$DB" /opt/fase1/rollback.sql
psql_f "$DB" /opt/fase1/34_assert_rollback.sql
psql_f "$DB" /opt/fase1/35_assert_historico_comportamento.sql
psql_f "$DB" /opt/fase1/migration.sql
psql_f "$DB" /opt/fase1/36_assert_guard_restored.sql
echo "T25: PASSOU"

trap - ERR
docker rm -f "$CONTAINER" >/dev/null
echo "container descartado"
echo "Parecer desta execucao: os testes do schema minimo passaram. A RLS de producao e o funil real continuam fora desta validacao."
