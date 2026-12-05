// PROD é o deploy com CRON_ENABLED=true. DEV é o restante.
// O cliente não escolhe o runtime.

export function metaScheduleRuntime() {
  return process.env.CRON_ENABLED === 'true' ? 'prod' : 'dev'
}
