// =====================================================
// COMPONENT: TRIGGER CONFIG PANEL
// Data: 14/03/2026
// Objetivo: Painel de configuração avançada para triggers
// =====================================================

import { useState, useEffect } from 'react'
import { X, Save, Plus, Trash2 } from 'lucide-react'
import { Node } from 'reactflow'
import { useAuth } from '../../contexts/AuthContext'
import { useWhatsAppInstances } from '../../hooks/useWhatsAppInstances'
import { useMetaWhatsAppInstances } from '../../hooks/useMetaWhatsAppInstances'
import { useSalesFunnels } from '../../hooks/useSalesFunnels'
import { useFunnelStages } from '../../hooks/useFunnelStages'
import { supabase } from '../../lib/supabase'
import type { TriggerType, ComparisonType, SessionControl, LostReason } from '../../types/automation'
import { LEAD_SOURCE_OPTIONS, LEAD_SOURCE_ANY } from './leadSourceOptions'

interface TriggerConfigPanelProps {
  selectedNode: Node | null
  onClose: () => void
  onSave: (nodeId: string, config: any) => void
}

export default function TriggerConfigPanel({ selectedNode, onClose, onSave }: TriggerConfigPanelProps) {
  const [config, setConfig] = useState<any>({
    triggerType: 'message.received',
    comparisonType: 'contains',
    keywords: [],
    sessionControl: 'if_not_active',
    listenGroups: false,
    receiveMetadata: false,
    funnelId: '',
    funnelName: '',
    fromStageId: '',
    fromStageName: '',
    toStageId: '',
    toStageName: '',
    initialStageId: '',
    initialStageName: '',
    lostReason: '',
    stageId: '',
    stageName: '',
    minValue: undefined,
    maxValue: undefined,
    ownerId: '',
    ownerName: '',
    previousStatus: 'won'
  })
  const [currentKeyword, setCurrentKeyword] = useState('')
  const [tags, setTags] = useState<{ id: string; name: string; color: string }[]>([])
  const [loadingTags, setLoadingTags] = useState(false)
  const { company } = useAuth()
  const { instances, loading: loadingInstances } = useWhatsAppInstances(company?.id)
  const { instances: metaInstances, loading: loadingMetaInstances } = useMetaWhatsAppInstances(company?.id)
  const { funnels, loading: loadingFunnels } = useSalesFunnels(company?.id)
  const { stages, loading: loadingStages } = useFunnelStages(config.funnelId || '')

  // Conexões Instagram — carregadas apenas para o trigger Instagram Direct
  const [igConnections, setIgConnections] = useState<{ id: string; name: string | null; instagram_username: string | null; status: string }[]>([])
  const [loadingIgConnections, setLoadingIgConnections] = useState(false)

  // Carregar conexões Instagram quando canal = instagram
  useEffect(() => {
    if (config.triggerType === 'message.received' && config.channel === 'instagram' && company?.id) {
      setLoadingIgConnections(true)
      supabase
        .from('instagram_connections')
        .select('id, name, instagram_username, status')
        .eq('company_id', company.id)
        .eq('status', 'active')
        .order('name')
        .then(({ data }) => setIgConnections(data ?? []))
        .finally(() => setLoadingIgConnections(false))
    }
  }, [config.triggerType, config.channel, company?.id])

  useEffect(() => {
    const type = config.triggerType
    if ((type === 'tag.added' || type === 'tag.removed') && company?.id && tags.length === 0) {
      setLoadingTags(true)
      supabase
        .from('lead_tags')
        .select('id, name, color')
        .eq('company_id', company.id)
        .eq('is_active', true)
        .order('name')
        .then(({ data }) => setTags(data || []))
        .finally(() => setLoadingTags(false))
    }
  }, [config.triggerType, company?.id])

  useEffect(() => {
    if (selectedNode) {
      const nodeConfig = selectedNode.data.config || {}
      setConfig({
        triggerType: nodeConfig.triggerType || 'message.received',
        comparisonType: nodeConfig.comparisonType || 'contains',
        keywords: nodeConfig.keywords || [],
        sessionControl: nodeConfig.sessionControl || 'if_not_active',
        listenGroups: nodeConfig.listenGroups || false,
        receiveMetadata: nodeConfig.receiveMetadata || false,
        instanceId: nodeConfig.instanceId || '',
        instanceName: nodeConfig.instanceName || '',
        funnelId: nodeConfig.funnelId || '',
        funnelName: nodeConfig.funnelName || '',
        fromStageId: nodeConfig.fromStageId || '',
        fromStageName: nodeConfig.fromStageName || '',
        toStageId: nodeConfig.toStageId || '',
        toStageName: nodeConfig.toStageName || '',
        initialStageId: nodeConfig.initialStageId || '',
        initialStageName: nodeConfig.initialStageName || '',
        lostReason: nodeConfig.lostReason || '',
        stageId: nodeConfig.stageId || '',
        stageName: nodeConfig.stageName || '',
        minValue: nodeConfig.minValue,
        maxValue: nodeConfig.maxValue,
        ownerId: nodeConfig.ownerId || '',
        ownerName: nodeConfig.ownerName || '',
        previousStatus: nodeConfig.previousStatus || 'won',
        source: nodeConfig.source || 'any',
        tagId: nodeConfig.tagId || '',
        tagName: nodeConfig.tagName || '',
        keywordMatch: nodeConfig.keywordMatch || 'any',
        channel: nodeConfig.channel || '',
        connectionId: nodeConfig.connectionId || '',
        connectionName: nodeConfig.connectionName || '',
      })
    }
  }, [selectedNode])

  if (!selectedNode) return null

  const handleSave = () => {
    const next = { ...config }
    if (next.channel === 'meta') {
      delete next.listenGroups
      delete next.receiveMetadata
      if (next.comparisonType === 'link_origin') next.comparisonType = 'contains'
    } else if (next.channel !== 'instagram') {
      delete next.channel
      delete next.connectionId
      delete next.connectionName
    }
    onSave(selectedNode.id, next)
    onClose()
  }

  const addKeyword = () => {
    if (currentKeyword.trim()) {
      setConfig({
        ...config,
        keywords: [...(config.keywords || []), currentKeyword.trim()]
      })
      setCurrentKeyword('')
    }
  }

  const removeKeyword = (index: number) => {
    setConfig({
      ...config,
      keywords: (config.keywords || []).filter((_: string, i: number) => i !== index)
    })
  }

  const handleKeywordKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      addKeyword()
    }
  }

  const handleFunnelChange = (funnelId: string) => {
    const funnel = funnels.find(f => f.id === funnelId)
    setConfig({
      ...config,
      funnelId,
      funnelName: funnel?.name || '',
      fromStageId: '',
      fromStageName: '',
      toStageId: '',
      toStageName: '',
      initialStageId: '',
      initialStageName: '',
      stageId: '',
      stageName: ''
    })
  }

  const triggerTypes: { value: TriggerType; label: string }[] = [
    { value: 'message.received', label: '📥 Mensagem Recebida' },
    { value: 'lead.created', label: '👤 Lead Criado' },
    { value: 'tag.added', label: '🏷️ Tag Adicionada' },
    { value: 'tag.removed', label: '🏷️ Tag Removida' },
    { value: 'opportunity.created', label: '💼 Oportunidade Criada' },
    { value: 'opportunity.stage_changed', label: '➡️ Oportunidade Movida' },
    { value: 'opportunity.won', label: '🎉 Oportunidade Ganha' },
    { value: 'opportunity.lost', label: '😔 Oportunidade Perdida' },
    { value: 'opportunity.owner_assigned', label: '👤 Vendedor Atribuído' },
    { value: 'opportunity.owner_removed', label: '👤 Vendedor Removido' },
    { value: 'nuvemshop.popup_signup', label: '🎁 NS: Cadastro no pop-up' },
    { value: 'nuvemshop.checkout_abandoned', label: '🛒 NS: Carrinho Abandonado' },
    { value: 'nuvemshop.order_created',      label: '📦 NS: Pedido Criado' },
    { value: 'nuvemshop.order_paid',         label: '💳 NS: Pedido Pago' },
    { value: 'nuvemshop.order_cancelled',    label: '❌ NS: Pedido Cancelado' },
    { value: 'nuvemshop.order_fulfilled',    label: '🚚 NS: Pedido Enviado' },
    { value: 'nuvemshop.order_packed',       label: '📫 NS: Pedido Embalado' },
    { value: 'nuvemshop.order_delivered',    label: '✅ NS: Pedido Entregue' },
    // Calendário — Fase 2+
    { value: 'calendar.activity_created',    label: '📅 Atividade Criada' },
    { value: 'calendar.activity_completed',  label: '✅ Atividade Concluída' },
    { value: 'calendar.activity_cancelled',  label: '❌ Atividade Cancelada' },
    { value: 'calendar.activity_rescheduled', label: '🕐 Atividade Reagendada' },
    { value: 'calendar.activity_assigned',   label: '👤 Responsável Alterado' },
    { value: 'calendar.activity_due_soon',   label: '⏰ Atividade Próxima do Horário' },
    { value: 'calendar.activity_overdue',    label: '🔴 Atividade Vencida' },
  ]

  const comparisonTypes: { value: ComparisonType; label: string }[] = [
    { value: 'contains', label: 'Contém' },
    { value: 'equals', label: 'É igual' },
    { value: 'starts_with', label: 'Começa com' },
    { value: 'ends_with', label: 'Termina com' },
    { value: 'not_contains', label: 'Não contém' },
    { value: 'not_equals', label: 'Diferente de' },
    { value: 'regex', label: 'Regex (avançado)' },
    { value: 'link_origin', label: 'Gerada por link' },
  ]

  const sessionControls: { value: SessionControl; label: string; description: string }[] = [
    { 
      value: 'always', 
      label: 'Sempre executar',
      description: 'Executa toda vez que o gatilho for acionado'
    },
    { 
      value: 'if_not_active', 
      label: 'Apenas se não estiver ativo',
      description: 'Não executa se já houver uma sessão ativa desta automação'
    },
    { 
      value: 'new_conversation', 
      label: 'Nova conversa',
      description: 'Executa apenas em novas conversas (24h sem mensagens)'
    },
  ]

  const lostReasons: { value: LostReason; label: string }[] = [
    { value: 'price', label: '💰 Preço' },
    { value: 'timing', label: '⏰ Timing' },
    { value: 'competitor', label: '🏆 Concorrente' },
    { value: 'no_interest', label: '❌ Sem Interesse' },
    { value: 'other', label: '📝 Outro' },
  ]

  const renderOpportunityCreatedConfig = () => (
    <div className="space-y-4">
      {/* Funil */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Funil (opcional)
        </label>
        {loadingFunnels ? (
          <div className="text-sm text-gray-500">Carregando funis...</div>
        ) : (
          <select
            value={config.funnelId || ''}
            onChange={(e) => handleFunnelChange(e.target.value)}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Qualquer funil</option>
            {funnels.map(funnel => (
              <option key={funnel.id} value={funnel.id}>
                {funnel.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Etapa Inicial */}
      {config.funnelId && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Etapa Inicial (opcional)
          </label>
          {loadingStages ? (
            <div className="text-sm text-gray-500">Carregando etapas...</div>
          ) : (
            <select
              value={config.initialStageId || ''}
              onChange={(e) => {
                const stage = stages.find(s => s.id === e.target.value)
                setConfig({
                  ...config,
                  initialStageId: e.target.value,
                  initialStageName: stage?.name || ''
                })
              }}
              className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
            >
              <option value="">Qualquer etapa</option>
              {stages.map(stage => (
                <option key={stage.id} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Valor Mínimo/Máximo */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Valor Mínimo (R$)
          </label>
          <input
            type="number"
            value={config.minValue || ''}
            onChange={(e) => setConfig({ ...config, minValue: e.target.value ? parseFloat(e.target.value) : undefined })}
            placeholder="0.00"
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Valor Máximo (R$)
          </label>
          <input
            type="number"
            value={config.maxValue || ''}
            onChange={(e) => setConfig({ ...config, maxValue: e.target.value ? parseFloat(e.target.value) : undefined })}
            placeholder="0.00"
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          />
        </div>
      </div>
    </div>
  )

  const renderOpportunityStageChangedConfig = () => (
    <div className="space-y-4">
      {/* Funil */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Funil *
        </label>
        {loadingFunnels ? (
          <div className="text-sm text-gray-500">Carregando funis...</div>
        ) : funnels.length === 0 ? (
          <div className="text-sm text-amber-600 bg-amber-50 p-3 rounded-md">
            ⚠️ Nenhum funil encontrado. Crie um funil primeiro.
          </div>
        ) : (
          <select
            value={config.funnelId || ''}
            onChange={(e) => handleFunnelChange(e.target.value)}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Selecione um funil</option>
            {funnels.map(funnel => (
              <option key={funnel.id} value={funnel.id}>
                {funnel.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* De qual etapa */}
      {config.funnelId && (
        <>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              De qual etapa (opcional)
            </label>
            {loadingStages ? (
              <div className="text-sm text-gray-500">Carregando etapas...</div>
            ) : (
              <select
                value={config.fromStageId || ''}
                onChange={(e) => {
                  const stage = stages.find(s => s.id === e.target.value)
                  setConfig({
                    ...config,
                    fromStageId: e.target.value,
                    fromStageName: stage?.name || ''
                  })
                }}
                className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
              >
                <option value="">Qualquer etapa</option>
                {stages.map(stage => (
                  <option key={stage.id} value={stage.id}>
                    {stage.name}
                  </option>
                ))}
              </select>
            )}
            <p className="text-xs text-gray-500 mt-1">
              Deixe vazio para disparar quando mover de qualquer etapa
            </p>
          </div>

          {/* Para qual etapa */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Para qual etapa *
            </label>
            {loadingStages ? (
              <div className="text-sm text-gray-500">Carregando etapas...</div>
            ) : (
              <select
                value={config.toStageId || ''}
                onChange={(e) => {
                  const stage = stages.find(s => s.id === e.target.value)
                  setConfig({
                    ...config,
                    toStageId: e.target.value,
                    toStageName: stage?.name || ''
                  })
                }}
                className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
              >
                <option value="">Selecione uma etapa</option>
                {stages.map(stage => (
                  <option key={stage.id} value={stage.id}>
                    {stage.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Valor Mínimo/Máximo */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Valor Mínimo (R$)
              </label>
              <input
                type="number"
                value={config.minValue || ''}
                onChange={(e) => setConfig({ ...config, minValue: e.target.value ? parseFloat(e.target.value) : undefined })}
                placeholder="0.00"
                className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Valor Máximo (R$)
              </label>
              <input
                type="number"
                value={config.maxValue || ''}
                onChange={(e) => setConfig({ ...config, maxValue: e.target.value ? parseFloat(e.target.value) : undefined })}
                placeholder="0.00"
                className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
              />
            </div>
          </div>
        </>
      )}
    </div>
  )

  const renderOpportunityWonConfig = () => (
    <div className="space-y-4">
      {/* Funil */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Funil (opcional)
        </label>
        {loadingFunnels ? (
          <div className="text-sm text-gray-500">Carregando funis...</div>
        ) : (
          <select
            value={config.funnelId || ''}
            onChange={(e) => handleFunnelChange(e.target.value)}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Qualquer funil</option>
            {funnels.map(funnel => (
              <option key={funnel.id} value={funnel.id}>
                {funnel.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Valor Mínimo/Máximo */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Valor Mínimo (R$)
          </label>
          <input
            type="number"
            value={config.minValue || ''}
            onChange={(e) => setConfig({ ...config, minValue: e.target.value ? parseFloat(e.target.value) : undefined })}
            placeholder="0.00"
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Valor Máximo (R$)
          </label>
          <input
            type="number"
            value={config.maxValue || ''}
            onChange={(e) => setConfig({ ...config, maxValue: e.target.value ? parseFloat(e.target.value) : undefined })}
            placeholder="0.00"
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          />
        </div>
      </div>

      <div className="text-sm text-blue-600 bg-blue-50 p-3 rounded-md">
        ℹ️ Este gatilho dispara quando uma oportunidade é marcada como "Ganha"
      </div>
    </div>
  )

  const renderOpportunityLostConfig = () => (
    <div className="space-y-4">
      {/* Funil */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Funil (opcional)
        </label>
        {loadingFunnels ? (
          <div className="text-sm text-gray-500">Carregando funis...</div>
        ) : (
          <select
            value={config.funnelId || ''}
            onChange={(e) => handleFunnelChange(e.target.value)}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Qualquer funil</option>
            {funnels.map(funnel => (
              <option key={funnel.id} value={funnel.id}>
                {funnel.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Motivo da Perda */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Motivo da Perda (opcional)
        </label>
        <select
          value={config.lostReason || ''}
          onChange={(e) => setConfig({ ...config, lostReason: e.target.value })}
          className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
        >
          <option value="">Qualquer motivo</option>
          {lostReasons.map(reason => (
            <option key={reason.value} value={reason.value}>
              {reason.label}
            </option>
          ))}
        </select>
      </div>

      {/* Etapa em que foi perdida */}
      {config.funnelId && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Etapa em que foi perdida (opcional)
          </label>
          {loadingStages ? (
            <div className="text-sm text-gray-500">Carregando etapas...</div>
          ) : (
            <select
              value={config.stageId || ''}
              onChange={(e) => {
                const stage = stages.find(s => s.id === e.target.value)
                setConfig({
                  ...config,
                  stageId: e.target.value,
                  stageName: stage?.name || ''
                })
              }}
              className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
            >
              <option value="">Qualquer etapa</option>
              {stages.map(stage => (
                <option key={stage.id} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Valor Mínimo/Máximo */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Valor Mínimo (R$)
          </label>
          <input
            type="number"
            value={config.minValue || ''}
            onChange={(e) => setConfig({ ...config, minValue: e.target.value ? parseFloat(e.target.value) : undefined })}
            placeholder="0.00"
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Valor Máximo (R$)
          </label>
          <input
            type="number"
            value={config.maxValue || ''}
            onChange={(e) => setConfig({ ...config, maxValue: e.target.value ? parseFloat(e.target.value) : undefined })}
            placeholder="0.00"
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          />
        </div>
      </div>
    </div>
  )

  const renderOpportunityOwnerAssignedConfig = () => (
    <div className="space-y-4">
      {/* Funil */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Funil (opcional)
        </label>
        {loadingFunnels ? (
          <div className="text-sm text-gray-500">Carregando funis...</div>
        ) : (
          <select
            value={config.funnelId || ''}
            onChange={(e) => handleFunnelChange(e.target.value)}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Qualquer funil</option>
            {funnels.map(funnel => (
              <option key={funnel.id} value={funnel.id}>
                {funnel.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="text-sm text-blue-600 bg-blue-50 p-3 rounded-md">
        ℹ️ Este gatilho dispara quando um vendedor é atribuído a uma oportunidade
      </div>
    </div>
  )

  const renderOpportunityOwnerRemovedConfig = () => (
    <div className="space-y-4">
      {/* Funil */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Funil (opcional)
        </label>
        {loadingFunnels ? (
          <div className="text-sm text-gray-500">Carregando funis...</div>
        ) : (
          <select
            value={config.funnelId || ''}
            onChange={(e) => handleFunnelChange(e.target.value)}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Qualquer funil</option>
            {funnels.map(funnel => (
              <option key={funnel.id} value={funnel.id}>
                {funnel.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="text-sm text-blue-600 bg-blue-50 p-3 rounded-md">
        ℹ️ Este gatilho dispara quando um vendedor é removido de uma oportunidade
      </div>
    </div>
  )

  const renderMessageReceivedConfig = () => {
    // Canal configurado: ausente = WhatsApp (retrocompatibilidade)
    const configuredChannel = config.channel || 'whatsapp'
    const isInstagram = configuredChannel === 'instagram'
    const isMeta = configuredChannel === 'meta'
    const connectedMeta = metaInstances.filter(inst => inst.status === 'connected')

    return (
    <div className="space-y-4">
      {/* Seletor de Canal */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Canal *
        </label>
        <select
          value={configuredChannel}
          onChange={(e) => {
            const channel = e.target.value
            const next = {
              ...config,
              channel,
              instanceId:     '',
              instanceName:   '',
              connectionId:   '',
              connectionName: '',
            }
            if (channel !== 'whatsapp') {
              delete next.listenGroups
              delete next.receiveMetadata
              if (next.comparisonType === 'link_origin') next.comparisonType = 'contains'
            }
            setConfig(next)
          }}
          className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
        >
          <option value="whatsapp">WhatsApp (Uazapi)</option>
          <option value="meta">API Oficial Meta</option>
          <option value="instagram">Instagram Direct</option>
        </select>
        {isInstagram && (
          <p className="text-xs text-amber-600 mt-1">
            ℹ️ As automações do Instagram podem levar até aproximadamente um minuto para iniciar.
          </p>
        )}
      </div>

      {/* Conta Instagram */}
      {isInstagram && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Conta Instagram *
          </label>
          {loadingIgConnections ? (
            <div className="text-sm text-gray-500">Carregando conexões...</div>
          ) : igConnections.length === 0 ? (
            <div className="text-sm text-amber-600 bg-amber-50 p-3 rounded-md">
              ⚠️ Nenhuma conta Instagram ativa. Conecte uma conta em Configurações → Integrações.
            </div>
          ) : (
            <select
              value={config.connectionId || ''}
              onChange={(e) => {
                const selected = igConnections.find(c => c.id === e.target.value)
                setConfig({
                  ...config,
                  connectionId:   e.target.value,
                  connectionName: selected?.instagram_username || selected?.name || '',
                })
              }}
              className="w-full rounded-md border-gray-300 shadow-sm focus:border-pink-500 focus:ring-pink-500"
            >
              <option value="">Selecione uma conta Instagram</option>
              {igConnections.map(conn => (
                <option key={conn.id} value={conn.id}>
                  📷 {conn.instagram_username ? `@${conn.instagram_username}` : conn.name}
                </option>
              ))}
            </select>
          )}
          {config.triggerType === 'message.received' && isInstagram && !config.connectionId && (
            <p className="text-xs text-red-500 mt-1">Selecione uma conta Instagram para salvar.</p>
          )}
        </div>
      )}

      {isMeta && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Conexão API Oficial *
          </label>
          {loadingMetaInstances ? (
            <div className="text-sm text-gray-500">Carregando conexões...</div>
          ) : connectedMeta.length === 0 ? (
            <div className="text-sm text-amber-600 bg-amber-50 p-3 rounded-md">
              Nenhuma conexão da API Oficial ativa nesta empresa.
            </div>
          ) : (
            <select
              value={config.instanceId || ''}
              onChange={(e) => {
                const selected = connectedMeta.find(inst => inst.id === e.target.value)
                setConfig({
                  ...config,
                  instanceId: e.target.value,
                  instanceName: selected?.display_name || selected?.verified_name || selected?.phone_number || '',
                })
              }}
              className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
            >
              <option value="">Selecione uma conexão</option>
              {connectedMeta.map(inst => (
                <option key={inst.id} value={inst.id}>
                  {inst.display_name || inst.verified_name || inst.phone_number || inst.id}
                </option>
              ))}
            </select>
          )}
          {!config.instanceId && (
            <p className="text-xs text-red-500 mt-1">Selecione a conexão autorizada desta empresa.</p>
          )}
        </div>
      )}

      {/* Instância WhatsApp — oculta para Instagram e API Oficial */}
      {!isInstagram && !isMeta && (
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Conexão Uazapi *
        </label>
        {loadingInstances ? (
          <div className="text-sm text-gray-500">Carregando instâncias...</div>
        ) : instances.length === 0 ? (
          <div className="text-sm text-amber-600 bg-amber-50 p-3 rounded-md">
            ⚠️ Nenhuma instância WhatsApp conectada. Configure uma instância primeiro.
          </div>
        ) : (
          <select
            value={config.instanceId || ''}
            onChange={(e) => {
              const selectedInstance = instances.find(inst => inst.id === e.target.value)
              setConfig({ 
                ...config, 
                instanceId: e.target.value,
                instanceName: selectedInstance?.instance_name || ''
              })
            }}
            className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
          >
            <option value="">Selecione uma instância</option>
            {instances
              .filter(inst => inst.status === 'connected')
              .map(inst => (
                <option key={inst.id} value={inst.id}>
                  📱 {inst.instance_name} {inst.phone_number ? `(${inst.phone_number})` : ''}
                </option>
              ))}
          </select>
        )}
      </div>
      )}

      {/* Tipo de Comparação */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Tipo de Comparação
        </label>
        <select
          value={config.comparisonType || 'contains'}
          onChange={(e) => {
            const newType = e.target.value
            // link_origin não usa keywords — limpar ao selecionar
            if (newType === 'link_origin') {
              setConfig({ ...config, comparisonType: newType, keywords: [], keyword: '' })
              setCurrentKeyword('')
              return
            }
            // Ao mudar para regex: manter apenas o primeiro padrão (se houver)
            const updatedKeywords =
              newType === 'regex' && Array.isArray(config.keywords) && config.keywords.length > 1
                ? [config.keywords[0]]
                : config.keywords
            setConfig({ ...config, comparisonType: newType, keywords: updatedKeywords })
          }}
          className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
        >
          {comparisonTypes
            .filter(type => !isMeta || type.value !== 'link_origin')
            .map(type => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
        {config.comparisonType === 'link_origin' && (
          <p className="text-xs text-gray-500 mt-1">
            A automação será executada apenas quando a mensagem for iniciada via link click-to-chat do WhatsApp.
          </p>
        )}
      </div>

      {/* Palavras-chave / Expressão regular — oculto em modo link_origin */}
      {config.comparisonType !== 'link_origin' && (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            {config.comparisonType === 'regex' ? 'Expressão regular' : 'Palavras-chave'}
          </label>
          <div className="space-y-2">
            {/* Lista de padrões — para regex mostra apenas o primeiro */}
            {(config.keywords || []).length > 0 && (
              <div className="flex flex-wrap gap-2 mb-2">
                {config.keywords.map((keyword: string, index: number) => (
                  <div
                    key={index}
                    className="inline-flex items-center gap-1 px-3 py-1 bg-green-100 text-green-800 rounded-full text-sm"
                  >
                    <span>{keyword}</span>
                    <button
                      onClick={() => removeKeyword(index)}
                      className="hover:bg-green-200 rounded-full p-0.5"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Input para adicionar — oculto em regex quando já há 1 padrão */}
            {!(config.comparisonType === 'regex' && (config.keywords || []).length >= 1) && (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={currentKeyword}
                  onChange={(e) => setCurrentKeyword(e.target.value)}
                  onKeyPress={handleKeywordKeyPress}
                  placeholder={
                    config.comparisonType === 'regex'
                      ? 'Ex: (?i)^(oi|olá|menu)$'
                      : 'Digite uma palavra-chave e pressione Enter'
                  }
                  className="flex-1 rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
                />
                <button
                  onClick={addKeyword}
                  className="px-3 py-2 bg-green-600 text-white rounded-md hover:bg-green-700"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            )}
            <p className="text-xs text-gray-500">
              {config.comparisonType === 'regex'
                ? 'Expressão regular JavaScript. Use (?i) no início para ignorar maiúsculas/minúsculas. Apenas um padrão é suportado.'
                : 'Deixe vazio para disparar em qualquer mensagem'}
            </p>
          </div>
        </div>
      )}

      {/* Controle de Sessão */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Controle de Sessão
        </label>
        <select
          value={config.sessionControl || 'if_not_active'}
          onChange={(e) => setConfig({ ...config, sessionControl: e.target.value })}
          className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
        >
          {sessionControls.map(control => (
            <option key={control.value} value={control.value}>
              {control.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-gray-500 mt-1">
          {sessionControls.find(c => c.value === config.sessionControl)?.description}
        </p>
        {config.sessionControl === 'new_conversation' && (
          <div className="mt-2 text-xs text-green-700 bg-green-50 border border-green-200 rounded-md p-2">
            Recomendado para ativar agente de IA: o flow roda apenas na primeira mensagem do lead, evitando disparos repetidos em conversas em andamento.
          </div>
        )}
        {(!config.sessionControl || config.sessionControl === 'always') && (
          <div className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2">
            Atenção: este modo dispara em toda mensagem recebida. Para ativar agente de IA, prefira "Nova conversa" para evitar execuções repetidas.
          </div>
        )}
      </div>

      {/* Opções Avançadas — apenas Uazapi */}
      {configuredChannel === 'whatsapp' && (
      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          Opções Avançadas
        </label>
        
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.listenGroups || false}
            onChange={(e) => setConfig({ ...config, listenGroups: e.target.checked })}
            className="rounded border-gray-300 text-green-600 focus:ring-green-500"
          />
          <span className="text-sm text-gray-700">Ouvir mensagens de grupos</span>
        </label>

        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.receiveMetadata || false}
            onChange={(e) => setConfig({ ...config, receiveMetadata: e.target.checked })}
            className="rounded border-gray-300 text-green-600 focus:ring-green-500"
          />
          <span className="text-sm text-gray-700">Receber metadados da mensagem</span>
        </label>
      </div>
      )}
    </div>
  )
}

  return (
    <div className="fixed right-0 top-0 h-full w-96 bg-white shadow-xl border-l border-gray-200 z-50 flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-gray-200">
        <h2 className="text-lg font-semibold text-gray-900">
          Configurar Gatilho
        </h2>
        <button
          onClick={onClose}
          className="p-2 hover:bg-gray-100 rounded-md transition-colors"
        >
          <X className="w-5 h-5 text-gray-500" />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="space-y-4">
          {/* Tipo de Gatilho */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Tipo de Gatilho *
            </label>
            <select
              value={config.triggerType || 'message.received'}
              onChange={(e) => setConfig({ ...config, triggerType: e.target.value })}
              className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
            >
              {triggerTypes.map(type => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </div>

          {/* Configurações específicas por tipo */}
          {config.triggerType === 'message.received' && renderMessageReceivedConfig()}
          
          {config.triggerType === 'lead.created' && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Origem do Lead
                </label>
                <select
                  value={config.source || LEAD_SOURCE_ANY}
                  onChange={(e) => setConfig({ ...config, source: e.target.value })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
                >
                  {LEAD_SOURCE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Filtre por como o lead foi criado. "Qualquer origem" dispara em todos os casos.
                </p>
              </div>
            </div>
          )}

          {(config.triggerType === 'tag.added' || config.triggerType === 'tag.removed') && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Tag específica (opcional)
                </label>
                {loadingTags ? (
                  <div className="text-sm text-gray-500">Carregando tags...</div>
                ) : (
                  <select
                    value={config.tagId || ''}
                    onChange={(e) => {
                      const tag = tags.find(t => t.id === e.target.value)
                      setConfig({ ...config, tagId: e.target.value, tagName: tag?.name || '' })
                    }}
                    className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
                  >
                    <option value="">Qualquer tag</option>
                    {tags.map(tag => (
                      <option key={tag.id} value={tag.id}>
                        {tag.name}
                      </option>
                    ))}
                  </select>
                )}
                <p className="text-xs text-gray-500 mt-1">
                  Deixe vazio para disparar quando qualquer tag for {config.triggerType === 'tag.added' ? 'adicionada' : 'removida'}.
                </p>
              </div>
            </div>
          )}

          {/* Gatilhos de Oportunidades */}
          {config.triggerType === 'opportunity.created' && renderOpportunityCreatedConfig()}
          {config.triggerType === 'opportunity.stage_changed' && renderOpportunityStageChangedConfig()}
          {config.triggerType === 'opportunity.won' && renderOpportunityWonConfig()}
          {config.triggerType === 'opportunity.lost' && renderOpportunityLostConfig()}
          {config.triggerType === 'opportunity.owner_assigned' && renderOpportunityOwnerAssignedConfig()}
          {config.triggerType === 'opportunity.owner_removed' && renderOpportunityOwnerRemovedConfig()}

          {/* Gatilhos Nuvemshop */}
          {config.triggerType === 'nuvemshop.popup_signup' && (
            <div className="space-y-3">
              <label className="block text-sm font-medium text-gray-700">
                Loja (opcional)
                <input
                  value={config.storeId ?? ''}
                  placeholder="Todas as lojas"
                  onChange={(e) => setConfig({ ...config, storeId: e.target.value || undefined })}
                  className="mt-1 w-full rounded-md border-gray-300 shadow-sm"
                />
              </label>
              <label className="block text-sm font-medium text-gray-700">
                Campanha (opcional)
                <input
                  value={config.campaignId ?? ''}
                  placeholder="Todas as campanhas"
                  onChange={(e) => setConfig({ ...config, campaignId: e.target.value || undefined })}
                  className="mt-1 w-full rounded-md border-gray-300 shadow-sm"
                />
              </label>
            </div>
          )}
          {config.triggerType === 'nuvemshop.checkout_abandoned' && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Valor mínimo do carrinho (R$)
                </label>
                <input
                  type="number"
                  min={0}
                  step={0.01}
                  placeholder="Qualquer valor (opcional)"
                  value={config.minCartTotal ?? ''}
                  onChange={(e) => setConfig({
                    ...config,
                    minCartTotal: e.target.value !== '' ? Number(e.target.value) : undefined,
                  })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-green-500 focus:ring-green-500"
                />
                <p className="text-xs text-gray-500 mt-1">
                  Deixe vazio para disparar em carrinhos com qualquer valor.
                </p>
              </div>
            </div>
          )}
          {/* demais nuvemshop.*: sem configuração adicional na v1 */}
          {(
            config.triggerType === 'nuvemshop.order_created'   ||
            config.triggerType === 'nuvemshop.order_paid'      ||
            config.triggerType === 'nuvemshop.order_cancelled' ||
            config.triggerType === 'nuvemshop.order_fulfilled' ||
            config.triggerType === 'nuvemshop.order_packed'    ||
            config.triggerType === 'nuvemshop.order_delivered'
          ) && (
            <div className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-md p-3">
              Este gatilho não possui filtros adicionais. Será acionado em todos os eventos do tipo correspondente na sua loja Nuvemshop.
            </div>
          )}

          {/* Calendário — filtros comuns (criada, concluída, cancelada, reagendada, responsável) */}
          {(
            config.triggerType === 'calendar.activity_created'    ||
            config.triggerType === 'calendar.activity_completed'  ||
            config.triggerType === 'calendar.activity_cancelled'  ||
            config.triggerType === 'calendar.activity_rescheduled' ||
            config.triggerType === 'calendar.activity_assigned'
          ) && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Tipo de Atividade
                </label>
                <select
                  value={config.activity_type || ''}
                  onChange={(e) => setConfig({ ...config, activity_type: e.target.value || undefined })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">Qualquer tipo</option>
                  <option value="call">Ligação</option>
                  <option value="meeting">Reunião</option>
                  <option value="email">E-mail</option>
                  <option value="task">Tarefa</option>
                  <option value="follow_up">Follow-up</option>
                  <option value="demo">Demo</option>
                  <option value="other">Outro</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Deixe vazio para disparar em qualquer tipo de atividade.
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Prioridade
                </label>
                <select
                  value={config.priority || ''}
                  onChange={(e) => setConfig({ ...config, priority: e.target.value || undefined })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">Qualquer prioridade</option>
                  <option value="low">Baixa</option>
                  <option value="medium">Média</option>
                  <option value="high">Alta</option>
                  <option value="urgent">Urgente</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Deixe vazio para disparar em qualquer prioridade.
                </p>
              </div>
            </div>
          )}

          {/* Calendário — due_soon: configuração de minutes_before + filtros */}
          {config.triggerType === 'calendar.activity_due_soon' && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Antecedência (minutos antes) <span className="text-red-500">*</span>
                </label>
                <select
                  value={config.minutes_before ?? 60}
                  onChange={(e) => setConfig({ ...config, minutes_before: Number(e.target.value) })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value={5}>5 minutos</option>
                  <option value={15}>15 minutos</option>
                  <option value={30}>30 minutos</option>
                  <option value={60}>1 hora</option>
                  <option value={120}>2 horas</option>
                  <option value={240}>4 horas</option>
                  <option value={480}>8 horas</option>
                  <option value={1440}>1 dia</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Quantos minutos antes do horário agendado este gatilho deve disparar.
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Tipo de Atividade
                </label>
                <select
                  value={config.activity_type || ''}
                  onChange={(e) => setConfig({ ...config, activity_type: e.target.value || undefined })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">Qualquer tipo</option>
                  <option value="call">Ligação</option>
                  <option value="meeting">Reunião</option>
                  <option value="email">E-mail</option>
                  <option value="task">Tarefa</option>
                  <option value="follow_up">Follow-up</option>
                  <option value="demo">Demo</option>
                  <option value="other">Outro</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Prioridade
                </label>
                <select
                  value={config.priority || ''}
                  onChange={(e) => setConfig({ ...config, priority: e.target.value || undefined })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">Qualquer prioridade</option>
                  <option value="low">Baixa</option>
                  <option value="medium">Média</option>
                  <option value="high">Alta</option>
                  <option value="urgent">Urgente</option>
                </select>
              </div>
              <div className="p-3 bg-yellow-50 border border-yellow-200 rounded-md">
                <p className="text-xs text-yellow-800">
                  <strong>Ativação temporal:</strong> Este gatilho é processado pelo cron de automação de calendário.
                  O disparo ocorre em até 1 minuto da janela configurada.
                </p>
              </div>
            </div>
          )}

          {/* Calendário — overdue: configuração de minutes_after + filtros */}
          {config.triggerType === 'calendar.activity_overdue' && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Tempo após o horário (minutos) <span className="text-red-500">*</span>
                </label>
                <select
                  value={config.minutes_after ?? 0}
                  onChange={(e) => setConfig({ ...config, minutes_after: Number(e.target.value) })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value={0}>Imediatamente após o horário</option>
                  <option value={5}>5 minutos após</option>
                  <option value={15}>15 minutos após</option>
                  <option value={30}>30 minutos após</option>
                  <option value={60}>1 hora após</option>
                  <option value={120}>2 horas após</option>
                  <option value={240}>4 horas após</option>
                  <option value={1440}>1 dia após</option>
                </select>
                <p className="text-xs text-gray-500 mt-1">
                  Quanto tempo após o horário agendado a atividade é considerada vencida.
                  Aplica-se apenas a atividades com status <em>pendente</em>.
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Tipo de Atividade
                </label>
                <select
                  value={config.activity_type || ''}
                  onChange={(e) => setConfig({ ...config, activity_type: e.target.value || undefined })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">Qualquer tipo</option>
                  <option value="call">Ligação</option>
                  <option value="meeting">Reunião</option>
                  <option value="email">E-mail</option>
                  <option value="task">Tarefa</option>
                  <option value="follow_up">Follow-up</option>
                  <option value="demo">Demo</option>
                  <option value="other">Outro</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Prioridade
                </label>
                <select
                  value={config.priority || ''}
                  onChange={(e) => setConfig({ ...config, priority: e.target.value || undefined })}
                  className="w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">Qualquer prioridade</option>
                  <option value="low">Baixa</option>
                  <option value="medium">Média</option>
                  <option value="high">Alta</option>
                  <option value="urgent">Urgente</option>
                </select>
              </div>
              <div className="p-3 bg-red-50 border border-red-200 rounded-md">
                <p className="text-xs text-red-800">
                  <strong>Ativação temporal:</strong> Este gatilho é processado pelo cron de automação de calendário.
                  Atividades concluídas ou canceladas não são afetadas.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="p-4 border-t border-gray-200 bg-gray-50">
        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50"
          >
            Cancelar
          </button>
          <button
            onClick={handleSave}
            className="flex-1 px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 flex items-center justify-center gap-2"
          >
            <Save className="w-4 h-4" />
            Salvar
          </button>
        </div>
      </div>
    </div>
  )
}
