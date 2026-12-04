/** Normaliza o gatilho de mensagem recebida antes de persistir.
 *  Canal ausente continua Uazapi. Meta e Instagram permanecem explícitos.
 */
export function normalizeReceivedTriggerConfig(
  type: string,
  config: Record<string, any>,
): Record<string, any> {
  const next = { ...config }
  if (type !== 'message.received' || next.channel === 'instagram') return next

  if (next.channel === 'meta') {
    delete next.listenGroups
    delete next.receiveMetadata
    return next
  }

  delete next.channel
  delete next.connectionId
  delete next.connectionName
  return next
}
