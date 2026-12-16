export class ExportCancelledError extends Error {
  constructor() {
    super('Exportação cancelada')
    this.name = 'ExportCancelledError'
  }
}

export class ExportIntegrityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExportIntegrityError'
  }
}

export function isRequestAbort(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = 'name' in error ? String(error.name) : ''
  const message = 'message' in error ? String(error.message) : ''
  return name === 'AbortError' || name === 'ExportCancelledError' || /aborted/i.test(message)
}
