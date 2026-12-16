import type { ReactNode } from 'react'
import { MessageSquarePlus, WifiOff } from 'lucide-react'
import type { StartInstanceOption } from '../../utils/startConversationInstances'

const EMPTY_MESSAGE = 'Nenhuma instância do WhatsApp está disponível para iniciar uma conversa.'
const LOAD_FAILED = 'Não foi possível carregar as conexões da API Oficial. As instâncias já listadas continuam disponíveis.'
const LOAD_FAILED_EMPTY = 'Não foi possível carregar as conexões da API Oficial. Tente novamente antes de concluir que não há instâncias disponíveis.'

interface StartConversationPanelProps {
  options: StartInstanceOption[]
  selectedKey: string
  officialStatus: 'ready' | 'failed'
  startError: string | null
  accepted: boolean
  starting: boolean
  actionLocked?: boolean
  canSubmit: boolean
  closeLabel: string
  onSelect: (key: string) => void
  onRetry: () => void
  onAction: () => void
  onClose: () => void
  children?: ReactNode
}

export function StartConversationPanel({
  options,
  selectedKey,
  officialStatus,
  startError,
  accepted,
  starting,
  actionLocked = false,
  canSubmit,
  closeLabel,
  onSelect,
  onRetry,
  onAction,
  onClose,
  children,
}: StartConversationPanelProps) {
  const selected = options.find((option) => option.key === selectedKey) ?? null
  const failed = officialStatus === 'failed'

  if (options.length === 0 && !failed) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center max-w-md p-8">
          <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <WifiOff className="w-8 h-8 text-red-500" />
          </div>
          <h3 className="text-lg font-semibold text-gray-900 mb-6">{EMPTY_MESSAGE}</h3>
          {startError && (
            <p role="alert" className="mb-6 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
              {startError}
            </p>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            {closeLabel}
          </button>
        </div>
      </div>
    )
  }

  if (options.length === 0 && failed) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center max-w-md p-8">
          <h3 className="text-lg font-semibold text-gray-900 mb-2">Iniciar conversa</h3>
          <p role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-6">
            {LOAD_FAILED_EMPTY}
          </p>
          <div className="flex gap-3 justify-center">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors text-sm"
            >
              {closeLabel}
            </button>
            <button
              type="button"
              onClick={onRetry}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm"
            >
              Tentar novamente
            </button>
          </div>
        </div>
      </div>
    )
  }

  const actionLabel = starting && accepted
    ? 'Abrindo...'
    : starting
      ? 'Iniciando...'
      : accepted
        ? 'Abrir conversa'
        : selected?.provider === 'meta'
          ? 'Escolher modelo'
          : 'Iniciar conversa'

  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center max-w-sm p-8">
        <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <MessageSquarePlus className="w-8 h-8 text-blue-600" />
        </div>
        <h3 className="text-lg font-semibold text-gray-900 mb-2">Iniciar conversa</h3>
        <p className="text-sm text-gray-600 mb-6">
          Este lead ainda não possui conversa no WhatsApp. Selecione a instância para iniciar o contato.
        </p>
        {failed && (
          <div className="mb-4 text-left text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            <p role="status">{LOAD_FAILED}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 px-3 py-1.5 bg-white border border-amber-300 rounded-lg text-sm"
            >
              Tentar novamente
            </button>
          </div>
        )}
        {startError && (
          <p role="alert" className="mb-4 text-left text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            {startError}
          </p>
        )}
        <div className="mb-6 text-left">
          <label className="block text-sm font-medium text-gray-700 mb-2" htmlFor="start-whatsapp-instance">
            Instância WhatsApp
          </label>
          <select
            id="start-whatsapp-instance"
            value={selectedKey}
            disabled={accepted}
            onChange={(event) => onSelect(event.target.value)}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white disabled:opacity-60"
          >
            <option value="">Selecione uma instância...</option>
            {options.map((option) => (
              <option key={option.key} value={option.key}>{option.label}</option>
            ))}
          </select>
        </div>
        <div className="flex gap-3 justify-center">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors text-sm"
          >
            {closeLabel}
          </button>
          <button
            type="button"
            onClick={onAction}
            disabled={!canSubmit || starting || actionLocked || (!selectedKey && !accepted)}
            className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {starting && <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white" />}
            {!starting && <MessageSquarePlus className="w-4 h-4" aria-hidden="true" />}
            {actionLabel}
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
