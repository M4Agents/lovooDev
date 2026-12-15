// =====================================================
// WHATSAPP LIFE MODULE - COMPONENTE PRINCIPAL
// =====================================================
// Módulo principal isolado para gerenciar instâncias WhatsApp

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { Smartphone, Plus, Crown } from 'lucide-react';
import { useWhatsAppInstancesWebhook100 } from '../../hooks/useWhatsAppInstances_webhook100';
import { useInstanceStatusBroadcast } from '../../hooks/chat/useInstanceStatusBroadcast';
import { usePlanLimits } from '../../hooks/usePlanLimits';
import { useCompany } from '../../hooks/useCompany';
import { useAccessControl } from '../../hooks/useAccessControl';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { AddInstanceModal } from './AddInstanceModal';
import { QRCodeModal } from './QRCodeModal';
import { InstanceCard } from './InstanceCard';
import { funnelApi } from '../../services/funnelApi';
import { chatApi } from '../../services/chat/chatApi';
import { requestInstanceStatusSync } from '../../services/whatsapp/instanceStatusSyncApi';
import {
  requestInstanceSyncFreshness,
  type InstanceSyncFreshness,
} from '../../services/whatsapp/instanceSyncFreshnessApi';
import {
  notifyInstanceDirectoryChanged,
  reduceInstanceStatus,
  subscriptionInstanceIds,
  type InstanceStatusEvent,
} from '../../services/whatsapp/instanceStatusBroadcast';
import type { SalesFunnel } from '../../types/sales-funnel';

// =====================================================
// COMPONENTE PRINCIPAL (VERSÃO FUNCIONAL)
// =====================================================
export const WhatsAppLifeModule: React.FC = () => {
  const { company } = useCompany();
  const { companyTimezone } = useAuth();
  
  // Estados dos modais
  const [showAddModal, setShowAddModal] = useState(false);
  const [showQRModal, setShowQRModal] = useState(false);
  const [currentInstanceId, setCurrentInstanceId] = useState<string>('');
  const [currentInstanceName, setCurrentInstanceName] = useState<string>('');
  
  // Debug: Log company data
  console.log('[WhatsAppLifeModule] Company:', company);
  console.log('[WhatsAppLifeModule] 🚀 USANDO WEBHOOK 100% - VERSÃO OTIMIZADA!');
  
  const { 
    instances,
    loading: instancesLoading, 
    error: instancesError,
    generateQRCode,
    getTempInstanceStatus,
    getInstanceStatus,
    confirmConnection,
    getQRCode,
    syncWithUazapi,
    deleteInstance,
    updateInstanceName,
    fetchInstances,
    syncProfileData,
    updateAssignedUser,
    updateAvailableToAll,
    updateInstanceDefaultFunnel,
  } = useWhatsAppInstancesWebhook100(company?.id);

  const {
    canManageWhatsAppAssignedUser,
    canManageWhatsAppInstanceFunnel,
    canOperateWhatsAppInstance,
  } = useAccessControl();

  // Usuários disponíveis para seleção de responsável — carregados uma única vez no módulo
  const [companyUsers, setCompanyUsers] = useState<any[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [companyFunnels, setCompanyFunnels] = useState<SalesFunnel[]>([]);
  const [loadingFunnels, setLoadingFunnels] = useState(false);
  const [syncFreshness, setSyncFreshness] = useState<Record<string, InstanceSyncFreshness>>({});
  const [manualSyncing, setManualSyncing] = useState(false);
  
  const { 
    planLimits, 
    canAddInstance, 
    planConfig,
    loading: planLoading,
    error: planError
    // refetch: refetchPlan // TODO: Usar quando implementar atualização após conexão
  } = usePlanLimits(company?.id);

  // Debug: Log hook states
  console.log('[WhatsAppLifeModule] Plan Limits:', planLimits);
  console.log('[WhatsAppLifeModule] Plan Error:', planError);
  console.log('[WhatsAppLifeModule] Instances Error:', instancesError);

  const loading = instancesLoading || planLoading;

  // =====================================================
  // SINCRONIZAÇÃO AUTOMÁTICA DE STATUS AO ABRIR PÁGINA
  // =====================================================
  useEffect(() => {
    if (!company?.id) return;
    let cancelled = false;

    requestInstanceStatusSync(company.id)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          if (result.status === 401) {
            console.error('[WhatsAppLifeModule] Sessão expirada ou não autenticada.');
          } else if (result.status === 403) {
            console.error('[WhatsAppLifeModule] Sem permissão para sincronizar as instâncias.');
          } else {
            console.error('[WhatsAppLifeModule] Falha temporária na sincronização.');
          }
          return;
        }
        if (result.updatedCount > 0) fetchInstances();
      })
      .catch(() => {
        if (!cancelled) console.error('[WhatsAppLifeModule] Falha temporária na sincronização.');
      });

    return () => { cancelled = true; };
  }, [company?.id, fetchInstances]);

  const loadFreshness = useCallback(async () => {
    if (!company?.id) return;
    const result = await requestInstanceSyncFreshness(company.id);
    if (!result.ok) return;
    const next: Record<string, InstanceSyncFreshness> = {};
    for (const row of result.instances) next[row.instanceId] = row;
    setSyncFreshness(next);
  }, [company?.id]);

  useEffect(() => {
    void loadFreshness();
  }, [loadFreshness]);

  const managementVersions = useRef(new Map<string, { status: string; version: string }>());

  const getStatusInstanceIds = useCallback(async () => {
    if (!company?.id) return [];
    const rows = await chatApi.listInstancePresence(company.id);
    return subscriptionInstanceIds(rows, undefined);
  }, [company?.id]);

  const handleBroadcastStatus = useCallback((event: InstanceStatusEvent) => {
    const previous = managementVersions.current.get(event.instanceId);
    const reduced = reduceInstanceStatus(previous, event);
    if (!reduced.accept) return;
    managementVersions.current.set(event.instanceId, reduced.next);
    void fetchInstances();
    void loadFreshness();
  }, [fetchInstances, loadFreshness]);

  const instanceDirectoryKey = instances
    .map((item) => `${item.id}:${item.assigned_user_id ?? ''}:${item.available_to_all ? 1 : 0}`)
    .join('|');

  useEffect(() => {
    notifyInstanceDirectoryChanged();
  }, [instanceDirectoryKey]);

  useInstanceStatusBroadcast({
    companyId: company?.id || '',
    directoryKey: instanceDirectoryKey,
    getInstanceIds: getStatusInstanceIds,
    onStatus: handleBroadcastStatus,
  });

  const handleManualStatusSync = async () => {
    if (!company?.id || !canOperateWhatsAppInstance || manualSyncing) return;
    setManualSyncing(true);
    try {
      const result = await requestInstanceStatusSync(company.id);
      if (result.ok && result.updatedCount > 0) await fetchInstances();
      await loadFreshness();
    } finally {
      setManualSyncing(false);
    }
  };

  // Handler para abrir modal de criação
  const handleOpenAddModal = () => {
    if (!company?.id) {
      alert('Erro: Dados da empresa não encontrados');
      return;
    }
    
    if (!canAddInstance) {
      alert('Erro: Limite de instâncias atingido para seu plano');
      return;
    }
    
    setShowAddModal(true);
  };

  // Handler para confirmar criação da instância (MODAL IMEDIATO + LOADING)
  const handleConfirmCreateInstance = useCallback(async (name: string) => {
    if (!name.trim()) {
      return;
    }

    try {
      console.log('[WhatsAppLifeModule] Creating instance:', name);
      
    const reusableId = currentInstanceName === name && currentInstanceId && currentInstanceId !== 'loading'
      ? currentInstanceId
      : undefined;
    setCurrentInstanceName(name);
    setShowQRModal(true);
      
      // Inicializar dados com loading
      setQrCodeData({
        temp_instance_id: reusableId || 'loading',
        status: 'loading',
        message: 'Gerando QR Code...',
        qrcode: null,
        instance_name: name,
      });
      
      const result = await generateQRCode(name, reusableId);
      console.log('[WhatsAppLifeModule] QR Code result:', result.success);

      if (result.success && result.data) {
        // Atualizar dados do QR Code
        setQrCodeData(result.data);
        setCurrentInstanceId(result.data.temp_instance_id);
        
        // Iniciar polling para detectar conexão
        if (result.data.temp_instance_id) {
          startTempInstancePolling(result.data.temp_instance_id, false); // false = criação nova
        }
      } else {
        if (result.recovery?.temp_instance_id) {
          setCurrentInstanceId(result.recovery.temp_instance_id);
        }
        setQrCodeData((prev: any) => ({
          ...prev,
          qrcode: null,
          temp_instance_id: result.recovery?.temp_instance_id || prev?.temp_instance_id,
          status: 'error',
          recovery_status: result.recovery?.status,
          message: result.error || 'Erro ao gerar QR Code',
          error_message: result.error,
        }));
      }
    } catch (error) {
      console.error('[WhatsAppLifeModule] Erro ao criar instância:', error);
      setQrCodeData((prev: any) => ({
        ...prev,
        status: 'error',
        message: error instanceof Error ? error.message : 'Erro interno',
        error_message: error instanceof Error ? error.message : 'Erro interno',
      }));
    }
  }, [generateQRCode, currentInstanceId, currentInstanceName]);

  // Handlers para editar e excluir instâncias
  const handleEditInstance = useCallback(async (instance: any) => {
    const newName = prompt(`Alterar nome da instância "${instance.instance_name}":`, instance.instance_name);
    
    if (newName && newName.trim() && newName.trim() !== instance.instance_name) {
      try {
        const result = await updateInstanceName(instance.id, newName.trim());
        
        if (result.success) {
          alert(`Nome alterado com sucesso!\nDe: "${instance.instance_name}"\nPara: "${newName.trim()}"`);
        } else {
          alert(`Erro ao alterar nome: ${result.error}`);
        }
      } catch (error) {
        alert(`Erro ao alterar nome: ${error instanceof Error ? error.message : 'Erro desconhecido'}`);
      }
    }
  }, [updateInstanceName]);

  const handleDeleteInstance = useCallback(async (instance: any) => {
    const confirmDelete = confirm(
      `Tem certeza que deseja excluir a instância "${instance.instance_name}"?\n\n` +
      `Esta ação irá remover a instância da aplicação e não poderá ser desfeita.\n\n` +
      `Confirmar exclusão?`
    );
    
    if (confirmDelete) {
      try {
        const result = await deleteInstance(instance.id);
        
        if (result.success) {
          alert(`Instância "${instance.instance_name}" excluída com sucesso!`);
        } else {
          alert(`Erro ao excluir instância: ${result.error}`);
        }
      } catch (error) {
        alert(`Erro ao excluir instância: ${error instanceof Error ? error.message : 'Erro desconhecido'}`);
      }
    }
  }, [deleteInstance]);

  // =====================================================
  // HANDLER: SINCRONIZAR PERFIL DA INSTÂNCIA
  // =====================================================
  const handleSyncProfile = useCallback(async (instance: any) => {
    try {
      const result = await syncProfileData(instance.id);
      
      if (result.success) {
        alert(`Perfil da instância "${instance.instance_name}" sincronizado com sucesso!`);
      } else {
        alert(`Erro ao sincronizar perfil: ${result.error}`);
      }
    } catch (error) {
      alert(`Erro ao sincronizar perfil: ${error instanceof Error ? error.message : 'Erro desconhecido'}`);
    }
  }, [syncProfileData]);

  // Estado para armazenar dados do QR Code gerado
  const [qrCodeData, setQrCodeData] = useState<any>(null);
  
  // Estado para controlar polling
  const [pollingInterval, setPollingInterval] = useState<NodeJS.Timeout | null>(null);
  
  // Estados para modais de edição/exclusão
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [selectedInstance, setSelectedInstance] = useState<any>(null);

  // Rastreia IDs de instâncias já tentadas nesta sessão para evitar loop
  // infinito: syncProfileData → fetchInstances → instances muda → useEffect
  // dispara novamente com profile_picture_url ainda vazio/nulo.
  const syncedInstancesRef = useRef<Set<string>>(new Set());

  // =====================================================
  // SINCRONIZAÇÃO AUTOMÁTICA DE PERFIS SEM FOTO
  // =====================================================
  useEffect(() => {
    if (!instances || instances.length === 0) return;

    // Buscar instâncias conectadas sem foto de perfil que ainda não foram tentadas
    const instancesWithoutPhoto = instances.filter(instance => 
      instance.status === 'connected' && 
      instance.provider_type === 'uazapi' &&
      (!instance.profile_picture_url || instance.profile_picture_url.trim() === '') &&
      !syncedInstancesRef.current.has(instance.id)
    );

    if (instancesWithoutPhoto.length > 0) {
      // Sincronizar perfis em background (sem aguardar)
      instancesWithoutPhoto.forEach(async (instance) => {
        // Marca antes de tentar para evitar re-tentativas causadas por re-renders
        syncedInstancesRef.current.add(instance.id);
        try {
          await syncProfileData(instance.id);
        } catch {
          // falha silenciosa — será retentada na próxima sessão
        }
      });
    }
  }, [instances, syncProfileData]);

  // =====================================================
  // CARREGAR USUÁRIOS PARA SELETOR DE RESPONSÁVEL
  // =====================================================
  useEffect(() => {
    if (!company?.id || !canManageWhatsAppAssignedUser) return;

    const loadUsers = async () => {
      setLoadingUsers(true);
      try {
        const { data, error } = await supabase.rpc('get_assignable_users', {
          p_company_id: company.id,
        });
        if (error) throw error;
        setCompanyUsers(data || []);
      } catch (err) {
        console.error('[WhatsAppLifeModule] Erro ao carregar usuários:', err);
        setCompanyUsers([]);
      } finally {
        setLoadingUsers(false);
      }
    };

    loadUsers();
  }, [company?.id, canManageWhatsAppAssignedUser]);

  useEffect(() => {
    if (!company?.id || !canManageWhatsAppInstanceFunnel) return;

    const loadFunnels = async () => {
      setLoadingFunnels(true);
      try {
        const rows = await funnelApi.getFunnels(company.id, {
          company_id: company.id,
          is_active: true,
        });
        setCompanyFunnels(rows);
      } catch (err) {
        console.error('[WhatsAppLifeModule] Erro ao carregar funis:', err);
        setCompanyFunnels([]);
      } finally {
        setLoadingFunnels(false);
      }
    };

    loadFunnels();
  }, [company?.id, canManageWhatsAppInstanceFunnel]);

  // =====================================================
  // HANDLER: ATUALIZAR RESPONSÁVEL DA INSTÂNCIA
  // =====================================================
  const handleAssignedUserChange = useCallback(async (
    instanceId: string,
    assignedUserId: string | null
  ) => {
    return await updateAssignedUser(instanceId, assignedUserId);
  }, [updateAssignedUser]);

  // =====================================================
  // FASE 5ZE: HANDLER — DISPONÍVEL PARA TODOS
  // =====================================================
  const handleAvailableToAllChange = useCallback(async (
    instanceId: string,
    value: boolean
  ) => {
    return await updateAvailableToAll(instanceId, value);
  }, [updateAvailableToAll]);

  const handleDefaultFunnelChange = useCallback(async (
    instanceId: string,
    funnelId: string | null,
    stageId: string | null,
    enabled: boolean
  ) => {
    return await updateInstanceDefaultFunnel(instanceId, funnelId, stageId, enabled);
  }, [updateInstanceDefaultFunnel]);

  // Função para iniciar polling de instância temporária
  const startTempInstancePolling = useCallback((tempInstanceId: string, isReconnect: boolean = false) => {
    console.log('[WhatsAppLifeModule] Iniciando polling:', { tempInstanceId, isReconnect });
    
    // Limpar polling anterior se existir
    if (pollingInterval) {
      clearInterval(pollingInterval);
    }
    
    let attempts = 0;
    const maxAttempts = 12; // 3 minutos (12 * 15s = 180s)
    
    const interval = setInterval(async () => {
      attempts++;
      console.log(`[WhatsAppLifeModule] Polling attempt ${attempts}/${maxAttempts} (15s interval)`);
      
      try {
        // Polling híbrido: usar função correta baseado no tipo
        const status = isReconnect 
          ? await getInstanceStatus(tempInstanceId)
          : await getTempInstanceStatus(tempInstanceId);
        console.log('[WhatsAppLifeModule] Status response:', status);
        
        // Para reconexão, dados vêm direto em status; para criação, vêm em status.data
        const statusData = isReconnect ? status : status.data;
        
        if (status.success && statusData) {
          const { 
            qrcode, 
            status: instanceStatus, 
            error_message,
            connected,
            logged_in,
            profile_name,
            phone_number,
            message
          } = statusData;
          
          // Atualizar dados do QR Code
          setQrCodeData((prev: any) => ({
            ...prev,
            qrcode,
            status: instanceStatus,
            error_message,
            connected,
            logged_in,
            profile_name,
            phone_number,
            message,
            updated_at: statusData?.updated_at
          }));
          
          // DETECTAR CONEXÃO AUTOMÁTICA
          if (connected && logged_in && instanceStatus === 'connected') {
            console.log('[WhatsAppLifeModule] 🎉 WhatsApp conectado com sucesso!', {
              profile_name,
              phone_number
            });
            
            // Parar polling - conexão estabelecida
            clearInterval(interval);
            setPollingInterval(null);
            
            // 🎯 CONFIRMAR CONEXÃO E MOVER DE TEMP → PERMANENTE
            try {
              console.log('[WhatsAppLifeModule] 📞 Confirmando conexão e configurando webhook...');
              
              const confirmResult = await confirmConnection(
                tempInstanceId,
                company.id,
                qrCodeData?.instance_name || currentInstanceName,
                phone_number,
                profile_name
              );
              
              if (confirmResult.success) {
                console.log('[WhatsAppLifeModule] ✅ Conexão confirmada!');
                console.log('[WhatsAppLifeModule] 🎯 Trigger configurará webhook automaticamente');
                
                // MOSTRAR MENSAGEM DE SUCESSO NO MODAL
                setQrCodeData((prev: any) => ({
                  ...prev,
                  status: 'success',
                  message: `WhatsApp conectado! Configurando webhook...`,
                  connected: true,
                  logged_in: true,
                  profile_name,
                  phone_number
                }));
                
                // Fechar modal e recarregar após 3 segundos
                setTimeout(async () => {
                  setShowQRModal(false);
                  
                  // Recarregar lista de instâncias
                  await fetchInstances();
                  
                  // 🎯 SINCRONIZAÇÃO AUTOMÁTICA DO PERFIL APÓS CONEXÃO
                  try {
                    console.log('[WhatsAppLifeModule] 🔄 Sincronizando perfil automaticamente...');
                    
                    // Buscar a instância pelo nome para sincronizar perfil
                    const instanceName = qrCodeData?.instance_name || currentInstanceName;
                    if (instanceName && instances.length > 0) {
                      const connectedInstance = instances.find(inst => 
                        inst.instance_name === instanceName && 
                        inst.status === 'connected'
                      );
                      
                      if (connectedInstance) {
                        console.log('[WhatsAppLifeModule] 📸 Sincronizando foto do perfil...');
                        const syncResult = await syncProfileData(connectedInstance.id);
                        
                        if (syncResult.success) {
                          console.log('[WhatsAppLifeModule] ✅ Foto sincronizada automaticamente!');
                        } else {
                          console.log('[WhatsAppLifeModule] ⚠️ Erro na sincronização automática:', syncResult.error);
                        }
                      }
                    }
                  } catch (error) {
                    console.log('[WhatsAppLifeModule] ⚠️ Erro na sincronização automática:', error);
                  }
                }, 3000);
                
              } else {
                // confirmConnection é stub nesta versão — instância já foi criada pelo polling da RPC
                console.log('[WhatsAppLifeModule] ℹ️ confirmConnection retornou false (esperado) — instância já persistida pela RPC');
                
                setQrCodeData((prev: any) => ({
                  ...prev,
                  status: 'success',
                  message: `WhatsApp conectado com sucesso!`,
                  connected: true,
                  logged_in: true,
                  profile_name,
                  phone_number
                }));
                
                setTimeout(() => {
                  setShowQRModal(false);
                  fetchInstances();
                }, 3000);
              }
            } catch (error) {
              console.error('[WhatsAppLifeModule] ❌ Erro ao confirmar conexão:', error);
              
              // Mostrar erro mas não bloquear
              setQrCodeData((prev: any) => ({
                ...prev,
                status: 'success',
                message: `WhatsApp conectado! (Aviso: erro na confirmação)`,
                connected: true,
                logged_in: true,
                profile_name,
                phone_number
              }));
              
              // Fechar modal mesmo com erro
              setTimeout(() => {
                setShowQRModal(false);
                fetchInstances();
              }, 3000);
            }
            
            return;
          }
          
          // Se QR Code está disponível ou houve erro, parar polling
          // INCLUIR TRATAMENTO PARA created_awaiting_connect
          if (qrcode || instanceStatus === 'ready' || instanceStatus === 'error' || instanceStatus === 'created_awaiting_connect' || error_message) {
            console.log('[WhatsAppLifeModule] Polling concluído:', { qrcode: !!qrcode, instanceStatus, error_message });
            clearInterval(interval);
            setPollingInterval(null);
          }
        }
        
        // Parar polling se atingir máximo de tentativas
        if (attempts >= maxAttempts) {
          console.log('[WhatsAppLifeModule] Polling timeout após', maxAttempts, 'tentativas');
          clearInterval(interval);
          setPollingInterval(null);
          
          // Atualizar com erro de timeout
          setQrCodeData((prev: any) => ({
            ...prev,
            error_message: 'Timeout: QR Code não foi gerado em 3 minutos',
            status: 'error'
          }));
        }
      } catch (error) {
        console.error('[WhatsAppLifeModule] Erro no polling:', error);
        
        // Em caso de erro, continuar tentando até o máximo
        if (attempts >= maxAttempts) {
          clearInterval(interval);
          setPollingInterval(null);
          
          setQrCodeData((prev: any) => ({
            ...prev,
            error_message: 'Erro ao verificar status da instância',
            status: 'error'
          }));
        }
      }
    }, 15000); // A cada 15 segundos (otimizado)
    
    setPollingInterval(interval);
  }, [getTempInstanceStatus, getInstanceStatus, pollingInterval]);

  // Limpar polling quando componente for desmontado
  useEffect(() => {
    return () => {
      if (pollingInterval) {
        clearInterval(pollingInterval);
      }
    };
  }, [pollingInterval]);

  // Handler para QR Code personalizado (usa dados da geração)
  const handleGetQRCode = async (tempInstanceId: string) => {
    console.log('[WhatsAppLifeModule] Getting QR Code for temp instance:', tempInstanceId);
    
    // Se temos dados do QR Code armazenados, usar eles
    if (qrCodeData && qrCodeData.temp_instance_id === tempInstanceId) {
      if (qrCodeData.error_message && !qrCodeData.qrcode) {
        return { success: false, error: qrCodeData.error_message };
      }
      return {
        success: true,
        data: {
          qrcode: qrCodeData.qrcode,
          expires_at: qrCodeData.expires_at,
          status: qrCodeData.status,
        },
      };
    }
    
    if (tempInstanceId.includes('-')) {
      try {
        const result = await generateQRCode(currentInstanceName, tempInstanceId);
        if (result.success && result.data) {
          setQrCodeData(result.data);
          return {
            success: true,
            data: {
              qrcode: result.data.qrcode,
              expires_at: result.data.expires_at,
              status: result.data.status,
            },
          };
        }
        return { success: false, error: result.error || 'Não foi possível gerar o QR Code' };
      } catch (error) {
        console.error('[WhatsAppLifeModule] Erro ao regenerar QR Code:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Não foi possível gerar o QR Code' };
      }
    } else {
      // É uma instância real, usar método normal
      return await getQRCode(tempInstanceId);
    }
  };

  // =====================================================
  // RENDER PRINCIPAL
  // =====================================================
  return (
    <div className="space-y-6">
      {/* Debug Info */}
      {(planError || instancesError) && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <h3 className="text-red-800 font-medium mb-2">🔍 Debug Info:</h3>
          {planError && <p className="text-red-700 text-sm">Plan Error: {planError}</p>}
          {instancesError && <p className="text-red-700 text-sm">Instances Error: {instancesError}</p>}
          <p className="text-red-700 text-sm">Company ID: {company?.id || 'undefined'}</p>
          <p className="text-red-700 text-sm">Company Name: {company?.name || 'undefined'}</p>
        </div>
      )}
      
      {/* Header */}
      <div className="bg-white rounded-lg shadow-sm border p-6">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Smartphone className="h-8 w-8 text-blue-600" />
            <div>
              <h1 className="text-xl font-semibold text-gray-900">WhatsApp Business</h1>
              <p className="text-sm text-gray-600">
                Gerencie suas conexões WhatsApp
              </p>
            </div>
          </div>
          
          {canOperateWhatsAppInstance && (
          <button 
            onClick={handleOpenAddModal}
            disabled={!canAddInstance || loading}
            className="flex items-center gap-2 bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="h-4 w-4" />
            Conectar WhatsApp
          </button>
          )}
        </div>

        {/* Status Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          <div className="bg-blue-50 rounded-lg p-4">
            <div className="text-2xl font-bold text-blue-600">{planLimits.currentCount}</div>
            <div className="text-sm text-blue-700">Números Conectados</div>
          </div>
          
          <div className="bg-green-50 rounded-lg p-4">
            <div className="text-2xl font-bold text-green-600">
              {planLimits.remaining === null ? '∞' : planLimits.remaining}
            </div>
            <div className="text-sm text-green-700">Disponíveis</div>
          </div>
          
          <div className="bg-purple-50 rounded-lg p-4">
            <div className="text-2xl font-bold text-purple-600">
              {planLimits.maxAllowed === null ? '∞' : planLimits.maxAllowed}
            </div>
            <div className="text-sm text-purple-700">Limite do Plano</div>
          </div>
        </div>

        {/* Lista de Instâncias */}
        <div className="border-t pt-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-medium text-gray-900">Instâncias WhatsApp</h3>
            {canOperateWhatsAppInstance && (
              <button
                type="button"
                onClick={handleManualStatusSync}
                disabled={manualSyncing}
                className="text-sm text-blue-600 hover:text-blue-800 disabled:opacity-50"
              >
                {manualSyncing ? 'Atualizando…' : 'Atualizar status'}
              </button>
            )}
          </div>
          
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
            </div>
          ) : instances.length === 0 ? (
            <div className="text-center py-12">
              <Smartphone className="h-12 w-12 text-gray-400 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">
                Nenhum WhatsApp conectado
              </h3>
              <p className="text-gray-600 mb-4">
                Conecte seu primeiro número WhatsApp para começar a usar o atendimento integrado
              </p>
              {canOperateWhatsAppInstance && (
              <button 
                onClick={handleOpenAddModal}
                disabled={!canAddInstance || loading}
                className="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Conectar Primeiro WhatsApp
              </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {instances.map((instance) => (
                <InstanceCard
                  key={instance.id}
                  instance={instance}
                  companyUsers={companyUsers}
                  loadingUsers={loadingUsers}
                  canManageWhatsAppAssignedUser={canManageWhatsAppAssignedUser}
                  canManageWhatsAppInstanceFunnel={canManageWhatsAppInstanceFunnel}
                  canOperateWhatsAppInstance={canOperateWhatsAppInstance}
                  funnels={companyFunnels}
                  loadingFunnels={loadingFunnels}
                  onAssignedUserChange={handleAssignedUserChange}
                  onAvailableToAllChange={handleAvailableToAllChange}
                  onDefaultFunnelChange={handleDefaultFunnelChange}
                  onSyncProfile={handleSyncProfile}
                  onEdit={handleEditInstance}
                  onDelete={handleDeleteInstance}
                  syncFreshness={syncFreshness[instance.id] || null}
                  timeZone={companyTimezone}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Informações do Plano */}
      <div className="bg-white rounded-lg shadow-sm border p-6">
        <div className="flex items-center gap-3 mb-4">
          <Crown className="h-6 w-6 text-purple-600" />
          <div>
            <h3 className="text-lg font-medium text-gray-900">Plano Atual</h3>
            <p className="text-sm text-gray-600">Gerencie seu plano e limites</p>
          </div>
        </div>

        <div className="bg-purple-50 rounded-lg p-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-lg font-semibold text-purple-900">Plano {planConfig.planType}</div>
              <div className="text-sm text-purple-700">
                {planLimits.maxAllowed === null ? 'Ilimitado' : `Até ${planLimits.maxAllowed}`} números WhatsApp
              </div>
            </div>
            <div className="text-right">
              <div className="text-lg font-semibold text-purple-900">{planConfig.price}</div>
              <button className="text-sm text-purple-600 hover:text-purple-800">
                Fazer Upgrade
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modais */}
      <AddInstanceModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onConfirm={handleConfirmCreateInstance}
        loading={instancesLoading}
        planLimits={planLimits}
      />

      <QRCodeModal
        isOpen={showQRModal}
        onClose={() => setShowQRModal(false)}
        instanceId={currentInstanceId}
        instanceName={currentInstanceName}
        onGetQRCode={handleGetQRCode}
        onRetry={() => { void handleConfirmCreateInstance(currentInstanceName); }}
        qrCodeData={qrCodeData}
      />
    </div>
  );
};
