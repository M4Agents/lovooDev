// =====================================================
// COMPONENTE: EditFunnelModal
// Data: 03/03/2026
// Objetivo: Modal para editar funil de vendas existente
// =====================================================

import { useState, useEffect, useRef } from 'react'
import { X, Loader2, AlertCircle, Trash2, GripVertical, Plus, Edit2, Save, XCircle, Clipboard, Check, ShoppingBag, Tag, AlertTriangle } from 'lucide-react'
import type { SalesFunnel, FunnelStage, UpdateFunnelForm } from '../../types/sales-funnel'
import { validateFunnelName } from '../../types/sales-funnel'
import { funnelApi } from '../../services/funnelApi'
import { catalogApi } from '../../services/catalogApi'
import { saleTypesApi } from '../../services/saleTypesApi'
import { lossTypesApi } from '../../services/lossTypesApi'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'

interface EditFunnelModalProps {
  isOpen: boolean
  onClose: () => void
  funnel: SalesFunnel
  onUpdate: () => Promise<void>
  onDelete?: (funnelId: string) => Promise<void>
}

export const EditFunnelModal: React.FC<EditFunnelModalProps> = ({
  isOpen,
  onClose,
  funnel,
  onUpdate,
  onDelete
}) => {
  const { company } = useAuth()
  const companyId = company?.id ?? ''

  const [formData, setFormData] = useState<UpdateFunnelForm>({
    name: funnel.name,
    description: funnel.description || '',
    is_default: funnel.is_default,
    is_active: funnel.is_active
  })
  const [stages, setStages] = useState<FunnelStage[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingStages, setLoadingStages] = useState(true)
  const [error, setError] = useState<string>()
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [opportunityCount, setOpportunityCount] = useState(0)
  const [canDelete, setCanDelete] = useState(true)

  // ── require_won_items ──
  const [requireWonItems, setRequireWonItems] = useState<boolean>(funnel.require_won_items ?? false)
  const [catalogEntitled, setCatalogEntitled] = useState(false)
  const [savingRequireItems, setSavingRequireItems] = useState(false)

  // ── require_won_sale_type ──
  const [requireWonSaleType, setRequireWonSaleType] = useState<boolean>(funnel.require_won_sale_type ?? false)
  const [savingRequireSaleType, setSavingRequireSaleType] = useState(false)
  const [saleTypeError, setSaleTypeError] = useState<string | undefined>(undefined)

  // ── require_lost_loss_type ──
  const [requireLostLossType, setRequireLostLossType] = useState<boolean>(funnel.require_lost_loss_type ?? false)
  const [savingRequireLossType, setSavingRequireLossType] = useState(false)
  const [lossTypeError, setLossTypeError] = useState<string | undefined>(undefined)
  
  // Estados para gerenciamento de etapas
  const [editingStageId, setEditingStageId] = useState<string | null>(null)
  const [editingStageName, setEditingStageName] = useState('')
  const [showAddStage, setShowAddStage] = useState(false)
  const [newStageName, setNewStageName] = useState('')
  const [newStageColor, setNewStageColor] = useState('#93C5FD')
  const [deletingStageId, setDeletingStageId] = useState<string | null>(null)
  const [moveToStageId, setMoveToStageId] = useState<string>('')
  const [draggedStage, setDraggedStage] = useState<FunnelStage | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const [copiedStageId, setCopiedStageId] = useState<string | null>(null)
  const editInputRef = useRef<HTMLInputElement>(null)

  // Carregar etapas do funil, verificar se pode deletar e buscar entitlement
  useEffect(() => {
    if (isOpen && funnel.id) {
      loadStages()
      checkCanDelete()
      checkCatalogEntitlement()
      setRequireWonItems(funnel.require_won_items ?? false)
      setRequireWonSaleType(funnel.require_won_sale_type ?? false)
      setSaleTypeError(undefined)
      setRequireLostLossType(funnel.require_lost_loss_type ?? false)
      setLossTypeError(undefined)
    }
  }, [isOpen, funnel.id])

  const checkCatalogEntitlement = async () => {
    if (!companyId) return
    try {
      const result = await catalogApi.getOpportunityItemsEntitlement(companyId)
      // Exibir toggle para todos os planos — verifica apenas se o catálogo está habilitado
      setCatalogEntitled(result.company_enabled === true)
    } catch {
      setCatalogEntitled(false)
    }
  }

  const handleToggleRequireWonItems = async (value: boolean) => {
    if (!companyId) return
    setSavingRequireItems(true)
    setError(undefined)
    try {
      const { error: rpcError } = await supabase.rpc('set_funnel_require_won_items', {
        p_funnel_id:  funnel.id,
        p_company_id: companyId,
        p_value:      value,
      })
      if (rpcError) throw new Error(rpcError.message)
      setRequireWonItems(value)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar configuração'
      if (msg.includes('REQUIRE_WON_ITEMS_NOT_ENTITLED')) {
        setError('Recurso não disponível no seu plano ou catálogo não habilitado.')
      } else {
        setError(msg)
      }
    } finally {
      setSavingRequireItems(false)
    }
  }

  const handleToggleRequireWonSaleType = async (value: boolean) => {
    if (!companyId) return
    setSavingRequireSaleType(true)
    setSaleTypeError(undefined)
    try {
      await saleTypesApi.setFunnelRequireWonSaleType(companyId, funnel.id, value)
      setRequireWonSaleType(value)
      onUpdate()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar configuração'
      if (msg.includes('NO_ACTIVE_SALE_TYPES')) {
        setSaleTypeError('Cadastre ou ative ao menos um tipo de venda antes de habilitar esta opção.')
      } else {
        setSaleTypeError(msg)
      }
    } finally {
      setSavingRequireSaleType(false)
    }
  }

  const handleToggleRequireLostLossType = async (value: boolean) => {
    if (!companyId) return
    setSavingRequireLossType(true)
    setLossTypeError(undefined)
    try {
      await lossTypesApi.setFunnelRequireLostLossType(companyId, funnel.id, value)
      setRequireLostLossType(value)
      onUpdate()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar configuração'
      if (msg.includes('NO_ACTIVE_LOSS_TYPES')) {
        setLossTypeError('Cadastre ou ative ao menos um tipo de perda antes de habilitar esta opção.')
      } else {
        setLossTypeError(msg)
      }
    } finally {
      setSavingRequireLossType(false)
    }
  }

  const checkCanDelete = async () => {
    try {
      const check = await funnelApi.canDeleteFunnel(funnel.id)
      setCanDelete(check.canDelete)
      setOpportunityCount(check.opportunityCount)
    } catch (err) {
      console.error('Error checking funnel:', err)
    }
  }

  const loadStages = async () => {
    try {
      setLoadingStages(true)
      const data = await funnelApi.getStages(funnel.id)
      setStages(data)
    } catch (err) {
      console.error('Error loading stages:', err)
    } finally {
      setLoadingStages(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    
    // Validar nome
    if (!formData.name) {
      setError('Nome do funil é obrigatório')
      return
    }
    
    const validation = validateFunnelName(formData.name)
    if (!validation.valid) {
      setError(validation.error)
      return
    }

    try {
      setLoading(true)
      setError(undefined)
      await funnelApi.updateFunnel(funnel.id, {
        ...formData,
        description: formData.description || undefined
      })
      // Não chamar onUpdate aqui pois isso recarrega dados do servidor
      // e sobrescreve mudanças de is_hidden feitas individualmente
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar funil')
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteFunnel = async () => {
    if (!showDeleteConfirm) {
      setShowDeleteConfirm(true)
      return
    }

    try {
      setLoading(true)
      setError(undefined)
      
      if (onDelete) {
        await onDelete(funnel.id)
      } else {
        await funnelApi.deleteFunnel(funnel.id)
      }
      
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao deletar funil')
      setShowDeleteConfirm(false)
    } finally {
      setLoading(false)
    }
  }

  // Gerenciamento de etapas
  const handleEditStage = (stage: FunnelStage) => {
    setEditingStageId(stage.id)
    setEditingStageName(stage.name)
    setTimeout(() => editInputRef.current?.focus(), 0)
  }

  const handleSaveEditStage = async () => {
    if (!editingStageId || !editingStageName.trim()) return

    try {
      const response = await fetch('/api/funnel/update-stage', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stage_id: editingStageId,
          name: editingStageName.trim()
        })
      })

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('API ainda não disponível. Aguarde 1-2 minutos para o deploy completar.')
        }
        const contentType = response.headers.get('content-type')
        if (contentType && contentType.includes('application/json')) {
          const data = await response.json()
          throw new Error(data.error || 'Erro ao atualizar etapa')
        } else {
          throw new Error('Erro ao atualizar etapa. Aguarde o deploy completar.')
        }
      }

      await loadStages()
      setEditingStageId(null)
      setEditingStageName('')
      setError(undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar etapa')
    }
  }

  const handleCancelEditStage = () => {
    setEditingStageId(null)
    setEditingStageName('')
  }

  const handleAddStage = async () => {
    if (!newStageName.trim()) {
      setError('Nome da etapa é obrigatório')
      return
    }

    try {
      const response = await fetch('/api/funnel/create-stage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          funnel_id: funnel.id,
          name: newStageName.trim(),
          color: newStageColor
        })
      })

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('API ainda não disponível. Aguarde 1-2 minutos para o deploy completar.')
        }
        const contentType = response.headers.get('content-type')
        if (contentType && contentType.includes('application/json')) {
          const data = await response.json()
          // Erro de limite de plano (422): mensagem amigável
          if (response.status === 422) {
            const limit = data.details?.limit
            throw new Error(data.message || (
              limit
                ? `Este funil já atingiu o limite de ${limit} etapas do plano. Apague uma etapa que não estiver em uso ou faça upgrade para criar outra.`
                : 'Este funil já atingiu o limite de etapas do plano. Apague uma etapa que não estiver em uso ou faça upgrade para criar outra.'
            ))
          }
          throw new Error(data.message || data.error || 'Erro ao criar etapa')
        } else {
          throw new Error('Erro ao criar etapa. Aguarde o deploy completar.')
        }
      }

      await loadStages()
      setShowAddStage(false)
      setNewStageName('')
      setNewStageColor('#93C5FD')
      setError(undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar etapa')
    }
  }

  const handleDeleteStage = async (stageId: string) => {
    setDeletingStageId(stageId)
    setMoveToStageId('')
  }

  const handleConfirmDeleteStage = async () => {
    if (!deletingStageId) return

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        throw new Error('Sessão expirada. Recarregue a página e tente novamente.')
      }

      const response = await fetch('/api/funnel/delete-stage', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          stage_id: deletingStageId,
          move_to_stage_id: moveToStageId || undefined
        })
      })

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('API ainda não disponível. Aguarde 1-2 minutos para o deploy completar.')
        }
        const contentType = response.headers.get('content-type')
        if (contentType && contentType.includes('application/json')) {
          const data = await response.json()
          if (data.lead_count > 0 && !moveToStageId) {
            setError(data.message)
            return
          }
          throw new Error(data.error || 'Erro ao deletar etapa')
        } else {
          throw new Error('Erro ao deletar etapa. Aguarde o deploy completar.')
        }
      }

      await loadStages()
      setDeletingStageId(null)
      setMoveToStageId('')
      setError(undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao deletar etapa')
    }
  }

  const handleToggleStageHidden = async (stageId: string) => {
    try {
      const stage = stages.find(s => s.id === stageId)
      if (!stage) {
        console.error('Stage not found:', stageId)
        return
      }

      const newHiddenValue = !stage.is_hidden

      // Atualizar estado local imediatamente para feedback visual
      setStages(prev => prev.map(s => 
        s.id === stageId ? { ...s, is_hidden: newHiddenValue } : s
      ))

      // Update direto no Supabase
      const { error: updateError } = await supabase
        .from('funnel_stages')
        .update({ is_hidden: newHiddenValue })
        .eq('id', stageId)
        .select()
        .single()

      if (updateError) {
        console.error('Supabase update error:', updateError)
        // Reverter estado local em caso de erro
        setStages(prev => prev.map(s => 
          s.id === stageId ? { ...s, is_hidden: stage.is_hidden } : s
        ))
        throw new Error(updateError.message || 'Erro ao atualizar visibilidade da etapa')
      }

      setError(undefined)
    } catch (err) {
      console.error('Toggle hidden error:', err)
      setError(err instanceof Error ? err.message : 'Erro ao atualizar etapa')
    }
  }

  const handleDragStart = (e: React.DragEvent, stage: FunnelStage) => {
    e.dataTransfer.effectAllowed = 'move'
    setDraggedStage(stage)
  }

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragOverIndex(index)
  }

  const handleDragLeave = () => {
    setDragOverIndex(null)
  }

  const handleDrop = async (e: React.DragEvent, dropIndex: number) => {
    e.preventDefault()
    
    if (!draggedStage) return

    const currentIndex = stages.findIndex(s => s.id === draggedStage.id)
    
    if (currentIndex === dropIndex) {
      setDraggedStage(null)
      setDragOverIndex(null)
      return
    }

    // Reordenar localmente
    const newStages = [...stages]
    newStages.splice(currentIndex, 1)
    newStages.splice(dropIndex, 0, draggedStage)

    // Atualizar posições
    const updatedStages = newStages.map((stage, index) => ({
      id: stage.id,
      position: index
    }))

    try {
      const response = await fetch('/api/funnel/reorder-stages', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          funnel_id: funnel.id,
          stages: updatedStages
        })
      })

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('API ainda não disponível. Aguarde 1-2 minutos para o deploy completar.')
        }
        const contentType = response.headers.get('content-type')
        if (contentType && contentType.includes('application/json')) {
          const data = await response.json()
          throw new Error(data.error || 'Erro ao reordenar etapas')
        } else {
          throw new Error('Erro ao reordenar etapas. Aguarde o deploy completar.')
        }
      }

      console.log('Reorder successful')
      await loadStages()
      setError(undefined)
    } catch (err) {
      console.error('Reorder error:', err)
      setError(err instanceof Error ? err.message : 'Erro ao reordenar etapas')
    } finally {
      setDraggedStage(null)
      setDragOverIndex(null)
    }
  }

  const handleDragEnd = () => {
    setDraggedStage(null)
    setDragOverIndex(null)
  }

  const handleCopyStageId = (stageId: string) => {
    navigator.clipboard.writeText(stageId).catch(() => {})
    setCopiedStageId(stageId)
    setTimeout(() => setCopiedStageId(null), 1500)
  }

  const handleClose = () => {
    if (!loading) {
      setFormData({
        name: funnel.name,
        description: funnel.description || '',
        is_default: funnel.is_default,
        is_active: funnel.is_active
      })
      setError(undefined)
      setShowDeleteConfirm(false)
      setEditingStageId(null)
      setShowAddStage(false)
      setDeletingStageId(null)
      onClose()
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <h2 className="text-xl font-semibold text-gray-900">
            Editar Funil
          </h2>
          <button
            onClick={handleClose}
            disabled={loading}
            className="text-gray-400 hover:text-gray-600 transition-colors disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Erro */}
            {error && (
              <div className="flex items-center gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Aviso - Não pode deletar */}
            {!canDelete && showDeleteConfirm && (
              <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-5 h-5 text-yellow-600 flex-shrink-0 mt-0.5" />
                  <div className="text-sm text-yellow-800">
                    <p className="font-medium mb-1">Este funil não pode ser excluído</p>
                    <p>
                      Existem {opportunityCount} oportunidade{opportunityCount > 1 ? 's' : ''} neste funil. 
                      Para excluí-lo, você precisa primeiro mover ou concluir todas as oportunidades.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Nome */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Nome do Funil *
              </label>
              <input
                type="text"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="Ex: Vendas Corporativas"
                required
                disabled={loading}
              />
            </div>

            {/* Descrição */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Descrição
              </label>
              <textarea
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                placeholder="Descreva o objetivo deste funil..."
                rows={3}
                disabled={loading}
              />
            </div>

            {/* Opções */}
            <div className="space-y-3">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.is_default}
                  onChange={(e) => setFormData({ ...formData, is_default: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                  disabled={loading}
                />
                <span className="text-sm text-gray-700">Definir como funil padrão</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.is_active}
                  onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                  disabled={loading}
                />
                <span className="text-sm text-gray-700">Funil ativo</span>
              </label>

              {/* Toggle require_won_items — visível apenas com entitlement */}
              {catalogEntitled && (
                <div className="pt-2 border-t border-gray-100">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <div className="mt-0.5">
                      {savingRequireItems
                        ? <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                        : (
                          <input
                            type="checkbox"
                            checked={requireWonItems}
                            onChange={(e) => handleToggleRequireWonItems(e.target.checked)}
                            className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                            disabled={loading || savingRequireItems}
                          />
                        )
                      }
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <ShoppingBag className="w-3.5 h-3.5 text-emerald-600" />
                        <span className="text-sm font-medium text-gray-700">
                          Exigir produto/serviço ao fechar como Ganho
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 mt-0.5">
                        Quando ativado, o vendedor deve selecionar ao menos um produto ou serviço antes de fechar a oportunidade como ganha.
                      </p>
                    </div>
                  </label>
                </div>
              )}

              {/* Toggle require_won_sale_type — sempre visível para admins */}
              <div className="pt-2 border-t border-gray-100">
                <label className="flex items-start gap-3 cursor-pointer">
                  <div className="mt-0.5">
                    {savingRequireSaleType
                      ? <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                      : (
                        <input
                          type="checkbox"
                          checked={requireWonSaleType}
                          onChange={(e) => handleToggleRequireWonSaleType(e.target.checked)}
                          className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                          disabled={loading || savingRequireSaleType}
                        />
                      )
                    }
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-indigo-600" />
                      <span className="text-sm font-medium text-gray-700">
                        Exigir tipo de venda ao fechar como Ganho
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Quando ativado, o vendedor deve selecionar ao menos um tipo de venda antes de fechar a oportunidade como ganha.
                    </p>
                    {saleTypeError && (
                      <p className="text-xs text-red-600 mt-1 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 shrink-0" />
                        {saleTypeError}
                      </p>
                    )}
                  </div>
                </label>
              </div>

              {/* Toggle require_lost_loss_type */}
              <div className="pt-2 border-t border-gray-100">
                <label className="flex items-start gap-3 cursor-pointer">
                  <div className="mt-0.5">
                    {savingRequireLossType
                      ? <Loader2 className="w-4 h-4 animate-spin text-red-500" />
                      : (
                        <input
                          type="checkbox"
                          checked={requireLostLossType}
                          onChange={(e) => handleToggleRequireLostLossType(e.target.checked)}
                          className="w-4 h-4 text-red-600 border-gray-300 rounded focus:ring-red-500"
                          disabled={loading || savingRequireLossType}
                        />
                      )
                    }
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-red-500" />
                      <span className="text-sm font-medium text-gray-700">
                        Exigir tipo de perda ao fechar como Perdido
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Quando ativado, o vendedor deve selecionar ao menos um tipo de perda antes de fechar a oportunidade como perdida.
                    </p>
                    {lossTypeError && (
                      <p className="text-xs text-red-600 mt-1 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 shrink-0" />
                        {lossTypeError}
                      </p>
                    )}
                  </div>
                </label>
              </div>
            </div>

            {/* Etapas */}
            <div className="border-t border-gray-200 pt-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-medium text-gray-900">
                  Etapas do Funil ({stages.length})
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    if (funnel.is_over_plan) return
                    setShowAddStage(true)
                  }}
                  disabled={loading || showAddStage || !!funnel.is_over_plan}
                  title={funnel.is_over_plan ? 'Este funil está acima do limite do plano. Faça upgrade para adicionar etapas.' : undefined}
                  className="flex items-center gap-1 px-3 py-1.5 text-sm text-blue-600 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Plus className="w-4 h-4" />
                  Adicionar
                </button>
              </div>

              {/* Aviso de limite de plano */}
              {funnel.is_over_plan && (
                <div className="mb-4 p-3 bg-orange-50 border border-orange-200 rounded-lg flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-orange-500 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-medium text-orange-800">Funil acima do limite do plano</p>
                    <p className="text-xs text-orange-700 mt-0.5">
                      Você atingiu o limite de funis do seu plano. Faça upgrade ou remova outros funis para editar este.
                    </p>
                  </div>
                </div>
              )}

              {loadingStages ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
                </div>
              ) : (
                <div className="space-y-2 max-h-96 overflow-y-auto">
                  {/* Form de adicionar etapa */}
                  {showAddStage && (
                    <div className="p-3 bg-blue-50 rounded-lg border-2 border-blue-200">
                      <div className="flex items-center gap-2 mb-2">
                        <input
                          type="color"
                          value={newStageColor}
                          onChange={(e) => setNewStageColor(e.target.value)}
                          className="w-8 h-8 rounded cursor-pointer"
                        />
                        <input
                          type="text"
                          value={newStageName}
                          onChange={(e) => setNewStageName(e.target.value)}
                          placeholder="Nome da nova etapa..."
                          className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleAddStage()
                            if (e.key === 'Escape') {
                              setShowAddStage(false)
                              setNewStageName('')
                            }
                          }}
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleAddStage}
                          className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm"
                        >
                          <Save className="w-3 h-3" />
                          Salvar
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddStage(false)
                            setNewStageName('')
                            setError(undefined)
                          }}
                          className="px-3 py-1.5 text-gray-600 hover:bg-gray-100 rounded-lg text-sm"
                        >
                          Cancelar
                        </button>
                      </div>
                      {error && (
                        <p className="mt-2 text-sm text-red-700">{error}</p>
                      )}
                    </div>
                  )}

                  {/* Lista de etapas */}
                  {stages.map((stage, index) => (
                    <div
                      key={stage.id}
                      draggable={!editingStageId && !deletingStageId}
                      onDragStart={(e) => handleDragStart(e, stage)}
                      onDragOver={(e) => handleDragOver(e, index)}
                      onDragLeave={handleDragLeave}
                      onDrop={(e) => handleDrop(e, index)}
                      onDragEnd={handleDragEnd}
                      className={`
                        flex items-center gap-3 p-3 rounded-lg border transition-all
                        ${dragOverIndex === index ? 'border-blue-400 bg-blue-50' : 'border-gray-200 bg-gray-50'}
                        ${draggedStage?.id === stage.id ? 'opacity-50' : ''}
                        ${!editingStageId && !deletingStageId ? 'cursor-move' : ''}
                      `}
                    >
                      <GripVertical className="w-4 h-4 text-gray-400 flex-shrink-0" />
                      <div
                        className="w-3 h-3 rounded-full flex-shrink-0"
                        style={{ backgroundColor: stage.color }}
                      />
                      
                      {editingStageId === stage.id ? (
                        <input
                          ref={editInputRef}
                          type="text"
                          value={editingStageName}
                          onChange={(e) => setEditingStageName(e.target.value)}
                          className="flex-1 px-2 py-1 border border-blue-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveEditStage()
                            if (e.key === 'Escape') handleCancelEditStage()
                          }}
                        />
                      ) : (
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="text-sm font-medium text-gray-900 truncate">
                              {stage.name}
                            </p>
                            {stage.is_over_plan && (
                              <span
                                className="px-1.5 py-0.5 bg-orange-100 text-orange-700 text-xs rounded font-medium flex-shrink-0"
                                title="Acima do limite do plano"
                              >
                                Acima do limite
                              </span>
                            )}
                          </div>
                          {stage.is_system_stage && (
                            <p className="text-xs text-gray-500">Etapa do sistema</p>
                          )}
                        </div>
                      )}

                      <span className="text-xs text-gray-500 flex-shrink-0">#{index + 1}</span>

                      <button
                        type="button"
                        onClick={() => handleCopyStageId(stage.id)}
                        title="Copiar ID da etapa"
                        className={`p-1.5 rounded transition-colors flex-shrink-0 ${
                          copiedStageId === stage.id
                            ? 'text-green-600 bg-green-50'
                            : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
                        }`}
                      >
                        {copiedStageId === stage.id
                          ? <Check className="w-3.5 h-3.5" />
                          : <Clipboard className="w-3.5 h-3.5" />
                        }
                      </button>

                      <label className="flex items-center gap-1 cursor-pointer" title="Ocultar esta etapa do funil visual">
                        <input
                          type="checkbox"
                          checked={stage.is_hidden || false}
                          onChange={() => handleToggleStageHidden(stage.id)}
                          className="w-4 h-4 text-blue-600 rounded focus:ring-2 focus:ring-blue-500"
                        />
                        <span className="text-xs text-gray-600">Ocultar</span>
                      </label>

                      {editingStageId === stage.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={handleSaveEditStage}
                            className="p-1.5 text-green-600 hover:bg-green-50 rounded transition-colors"
                            title="Salvar"
                          >
                            <Save className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelEditStage}
                            className="p-1.5 text-gray-600 hover:bg-gray-100 rounded transition-colors"
                            title="Cancelar"
                          >
                            <XCircle className="w-4 h-4" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          {(() => {
                            const isProtected = stage.is_system_stage || stage.stage_type === 'won' || stage.stage_type === 'lost'
                            return (
                              <>
                                <button
                                  type="button"
                                  onClick={() => !isProtected && handleEditStage(stage)}
                                  disabled={!!editingStageId || !!deletingStageId || !!stage.is_over_plan || isProtected}
                                  title={
                                    isProtected
                                      ? 'Esta etapa é protegida e não pode ser renomeada'
                                      : stage.is_over_plan
                                        ? 'Etapa acima do limite do plano. Faça upgrade para editar.'
                                        : 'Editar'
                                  }
                                  className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                                >
                                  <Edit2 className="w-4 h-4" />
                                </button>
                                {!isProtected && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteStage(stage.id)}
                                    disabled={!!editingStageId || !!deletingStageId}
                                    className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-50"
                                    title="Deletar"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </>
                            )
                          })()}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Modal de confirmação de deleção */}
              {deletingStageId && (
                <div className="mt-4 p-4 bg-red-50 border border-red-200 rounded-lg">
                  <p className="text-sm font-medium text-red-900 mb-3">
                    ⚠️ Confirmar exclusão da etapa
                  </p>
                  <p className="text-sm text-red-700 mb-3">
                    Escolha para onde mover os leads desta etapa:
                  </p>
                  <select
                    value={moveToStageId}
                    onChange={(e) => setMoveToStageId(e.target.value)}
                    className="w-full px-3 py-2 border border-red-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500 mb-3"
                  >
                    <option value="">Selecione uma etapa...</option>
                    {stages
                      .filter(s => s.id !== deletingStageId)
                      .map(s => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))
                    }
                  </select>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleConfirmDeleteStage}
                      className="px-3 py-1.5 bg-red-600 text-white rounded-lg hover:bg-red-700 text-sm"
                    >
                      Confirmar Exclusão
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeletingStageId(null)
                        setMoveToStageId('')
                        setError(undefined)
                      }}
                      className="px-3 py-1.5 text-gray-600 hover:bg-gray-100 rounded-lg text-sm"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}
            </div>
          </form>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-6 border-t border-gray-200 bg-gray-50">
          <button
            type="button"
            onClick={handleDeleteFunnel}
            disabled={loading || !canDelete}
            className={`
              flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors
              ${!canDelete 
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed' 
                : showDeleteConfirm 
                  ? 'bg-red-600 text-white hover:bg-red-700' 
                  : 'text-red-600 hover:bg-red-50'
              }
            `}
            title={!canDelete ? `Funil possui ${opportunityCount} oportunidade${opportunityCount > 1 ? 's' : ''}` : ''}
          >
            <Trash2 className="w-4 h-4" />
            <span className="text-sm">
              {!canDelete 
                ? `Não pode excluir (${opportunityCount} oportunidade${opportunityCount > 1 ? 's' : ''})` 
                : showDeleteConfirm 
                  ? 'Confirmar Exclusão' 
                  : 'Deletar Funil'
              }
            </span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={loading}
              className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg font-medium transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              onClick={handleSubmit}
              disabled={loading}
              className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium transition-colors disabled:opacity-50"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Salvar Alterações</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
