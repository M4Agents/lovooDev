// Limites iniciais do motor. O cron passa a cada minuto; cada instância
// volta à fila cinco minutos depois de uma leitura válida.

export const STATUS_URL = 'https://lovoo.uazapi.com/instance/status'
export const CHECK_INTERVAL_SECONDS = 5 * 60
export const CRON_BATCH_LIMIT = 10
export const SUB_BATCH_SIZE = 5
export const CONCURRENCY = 5
export const HTTP_TIMEOUT_MS = 8000
export const RESERVATION_TTL_SECONDS = 12
export const MAX_DURATION_SECONDS = 30
export const MAX_DURATION_BUDGET_MS = 25000
export const BACKOFF_SECONDS = [30, 60, 120, 240, 900]
export const RETRY_AFTER_CAP_SECONDS = 7 * 24 * 60 * 60
export const TERMINAL_BACKOFF_SECONDS = 900

export const ELIGIBLE_STATUSES = ['connected', 'disconnected', 'connecting']
