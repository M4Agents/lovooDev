// =====================================================
// useAccessControl — camada centralizada de acesso
//
// Centraliza todas as regras de autorização do sistema,
// delegando para AuthContext e utilitários existentes.
// NÃO duplica lógica — apenas expõe nomes semânticos.
//
// Hierarquia de roles em empresa parent:
//   super_admin  → dono da plataforma, acesso total + páginas SaaS
//   system_admin → acesso total, SEM acesso às páginas SaaS
//   partner      → visão apenas das empresas atribuídas
//
// Adoção gradual: os componentes ainda podem usar as
// expressões originais; migrar um arquivo por vez.
// =====================================================

import { useAuth } from '../contexts/AuthContext'
import { canManageOpenAIIntegration } from '../utils/openaiIntegrationAccess'
import { canAccessCriticalPermissions } from '../utils/permissionUtils'

export function useAccessControl() {
  const {
    company,
    currentRole,
    userRoles,
    isImpersonating,
    hasPermission,
  } = useAuth()

  // ── Primitivas de identidade ────────────────────────────────

  // Dono da plataforma — único com acesso às páginas SaaS (Companies, Plans, etc.)
  const isSaaSAdmin =
    currentRole === 'super_admin' && company?.company_type === 'parent'

  // Administrador de sistema — acesso total de operação, mas SEM páginas SaaS
  const isSystemAdmin =
    currentRole === 'system_admin' && company?.company_type === 'parent'

  // Partner — opera apenas as empresas que foram explicitamente atribuídas
  const isPartner =
    currentRole === 'partner' && company?.company_type === 'parent'

  // Acesso privilegiado para operação interna (notificações, dados globais)
  // Inclui super_admin, system_admin e admin
  const isMaster =
    currentRole === 'super_admin' ||
    currentRole === 'system_admin' ||
    currentRole === 'admin'

  // Tem role super_admin em qualquer empresa — usado em fórmula de isManager no Sales Funnel
  const hasPlatformElevatedRole =
    userRoles.some(r => r.role === 'super_admin' || r.role === 'system_admin')

  // Exclusão de pasta. O backend permanece a autoridade.
  // admin na empresa atual; super_admin e system_admin no escopo elevado.
  const canDeleteCompanyFolder =
    currentRole === 'admin' ||
    currentRole === 'super_admin' ||
    currentRole === 'system_admin' ||
    isImpersonating ||
    hasPlatformElevatedRole

  // ── Navegação / páginas SaaS ───────────────────────────────
  // super_admin e system_admin acessam a gestão de empresas (Governância Lovoo).
  // Apenas super_admin acessa planos e analytics SaaS.
  const canAccessCompanies     = isSaaSAdmin || isSystemAdmin
  const canAccessPlans         = isSaaSAdmin
  const canAccessSaaSAnalytics = isSaaSAdmin

  // ── Integrações SaaS ───────────────────────────────────────
  const canManageOpenAI     = canManageOpenAIIntegration(company, currentRole)
  const canManageElevenLabs = canManageOpenAI
  const canManageAgents     = canManageOpenAI

  // ── Agentes conversacionais (por empresa) ──────────────────
  // Permite admin, system_admin ou super_admin de qualquer empresa
  // gerenciar assignments e routing rules da sua própria empresa.
  // Independente de company_type — não restrito à empresa-pai.
  // Durante impersonação: currentRole é null (super_admin não tem membership
  // na empresa filha), mas o acesso deve ser mantido — o backend valida.
  const canManageConversationalAgents =
    currentRole === 'admin' ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin' ||
    isImpersonating

  // ── Compra de créditos de IA ───────────────────────────────
  // Funcionalidade financeira/comercial: somente admin e acima podem
  // autorizar a compra de pacotes de créditos adicionais.
  // Mesma hierarquia de canManageConversationalAgents por design, mas
  // com semântica explícita de billing — NÃO usar canManageConversationalAgents
  // para proteger features financeiras.
  const canPurchaseAiCredits =
    currentRole === 'admin' ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin' ||
    isImpersonating

  // ── Governança global de IA ────────────────────────────────
  // Restrito à empresa-pai + super_admin.
  // Permite criar e editar as diretrizes globais aplicadas a TODOS os agentes.
  const canManageAiGovernance = isSaaSAdmin

  // ── Notificações automáticas ───────────────────────────────
  // super_admin e system_admin da empresa pai podem configurar canais
  // e editar templates de notificações automáticas (ex: trial alerts).
  // system_admin tem acesso aqui diferente de canManageAiGovernance (só isSaaSAdmin).
  const canManageNotifications = isSaaSAdmin || isSystemAdmin

  // ── Histórico de importações via API ──────────────────────
  // Restrito a admin+: quem configura a API key também pode ver o histórico.
  // manager e seller não operam a API de importação.
  const canViewImportHistory =
    currentRole === 'admin' ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin' ||
    isImpersonating

  // ── Importação de leads por arquivo ───────────────────────
  // admin/system_admin/super_admin: acesso implícito.
  // manager/seller: somente se company_users.permissions.import_leads === true.
  // isImpersonating: super_admin impersonando empresa mantém acesso.
  const canImportLeads =
    currentRole === 'admin' ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin' ||
    hasPermission('import_leads') ||
    isImpersonating

  // ── Consultoria ────────────────────────────────────────────
  // Compra de pacotes consultivos: mesma hierarquia de canPurchaseAiCredits
  const canPurchaseConsulting =
    currentRole === 'admin' ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin' ||
    isImpersonating

  // Catálogo de consultoria: apenas platform admin (empresa pai)
  const canManageConsultingCatalog = isSaaSAdmin || isSystemAdmin

  // Lançamento de horas: apenas platform admin (equipe interna)
  const canLogConsultingHours = isSaaSAdmin || isSystemAdmin

  // ── Impersonação ───────────────────────────────────────────
  // super_admin e system_admin podem impersonar empresas para suporte
  const canImpersonate = isSaaSAdmin || isSystemAdmin

  // ── Usuários ───────────────────────────────────────────────
  const canViewUsers   = hasPermission('users')
  const canCreateUsers = hasPermission('create_users')
  const canEditUsers   = hasPermission('edit_users')
  const canDeleteUsers = hasPermission('delete_users')

  // ── Permissões críticas ────────────────────────────────────
  const canAccessCriticalPerms = canAccessCriticalPermissions(
    company?.company_type,
    currentRole ?? undefined,
    isSaaSAdmin
  )

  // ── Instâncias WhatsApp — responsável automático ──────────
  // Alinhado com update_instance_assigned_user RPC:
  // roles permitidos: super_admin, system_admin, admin, manager.
  // seller e partner não têm acesso a esta configuração.
  const canManageWhatsAppAssignedUser =
    currentRole === 'admin'        ||
    currentRole === 'manager'      ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'  ||
    isImpersonating

  // Mesma matriz da RPC update_instance_default_funnel
  // (super_admin, system_admin, admin, manager). seller/partner não editam.
  const canManageWhatsAppInstanceFunnel = canManageWhatsAppAssignedUser

  // Conectar, migrar conversa, excluir, renomear e sincronizar.
  // Seller permanece. Partner continua vendo a ação: a atribuição ativa
  // é exigida na RPC, não por este indicador.
  // Não libera responsável, funil, available_to_all nem credencial.
  const canOperateWhatsAppInstance =
    currentRole === 'admin' ||
    currentRole === 'manager' ||
    currentRole === 'seller' ||
    currentRole === 'partner' ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'

  // ── Integração Instagram ───────────────────────────────────
  // Ver aba: admin, manager, super_admin, system_admin, impersonando
  const canManageInstagramIntegration =
    currentRole === 'admin' ||
    currentRole === 'manager' ||
    currentRole === 'super_admin' ||
    currentRole === 'system_admin' ||
    isImpersonating

  // Conectar/desconectar: admin+ apenas (alinha com CONNECT_ROLES do backend)
  // manager visualiza mas NÃO pode conectar/desconectar
  const canConnectInstagram =
    currentRole === 'admin' ||
    currentRole === 'super_admin' ||
    currentRole === 'system_admin' ||
    isImpersonating

  // ── Provisionamento Meta WhatsApp Cloud API ────────────────
  // Habilitar/desabilitar companies.meta_whatsapp_enabled via endpoint administrativo.
  // Alinhado com o backend (E1): super_admin e system_admin de empresa parent.
  // Esta capability é somente UX — o backend valida a relação parent→client.
  const canProvisionMetaWhatsApp = isSaaSAdmin || isSystemAdmin

  // Conectar/desconectar instância Meta: espelha META_CONNECT_ROLES do backend
  // (validateMetaCaller). seller e manager visualizam o painel (GET) mas NÃO
  // veem a ação de desconexão. Partner entra só para UX — assignment ativo é
  // validado obrigatoriamente no backend. Sem matriz paralela.
  const canConnectMetaWhatsApp =
    currentRole === 'admin'        ||
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    currentRole === 'partner'      ||
    isImpersonating

  // ── Integração Nuvemshop ────────────────────────────────────
  // Espelha a matriz do backend (validateNuvemshopCaller.js):
  //   VIEW_DATA_ROLES      → ver dados NS em Leads e Oportunidades (inclui seller)
  //   ALLOWED_ROLES        → gerenciar painel de integração nas Configurações
  //   CONNECT_ROLES        → conectar/desconectar OAuth
  //   SENSITIVE_DATA_ROLES → acessar dados sensíveis (checkout_url)

  // Visualizar dados Nuvemshop dentro de Leads e Oportunidades — VIEW_DATA_ROLES
  // IMPORTANTE: partner é incluído aqui apenas para UX (visibilidade de elementos).
  // O backend (validateNuvemshopCaller.js) valida OBRIGATORIAMENTE o assignment ativo
  // em partner_company_assignments. Este hook NÃO garante acesso — apenas mostra UI.
  const canViewNuvemshopData =
    currentRole === 'seller'       ||
    currentRole === 'admin'        ||
    currentRole === 'manager'      ||
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    currentRole === 'partner'      ||   // assignment validado pelo backend, não aqui
    isImpersonating

  // Gerenciar painel de integração nas Configurações — ALLOWED_ROLES (sem seller)
  const canManageNuvemshopIntegration =
    currentRole === 'admin'        ||
    currentRole === 'manager'      ||
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    currentRole === 'partner'      ||
    isImpersonating

  // Acessar dados sensíveis como checkout_url — SENSITIVE_DATA_ROLES
  // Partner excluído deliberadamente: checkout_url contém link direto ao carrinho do
  // cliente final. Partner administra a empresa mas não deve ter acesso irrestrito
  // a dados sensíveis de clientes sem validação de empresa atribuída explícita.
  // Seller excluído por razões óbvias de hierarquia.
  // ATENÇÃO: validação definitiva de partner assignment SEMPRE ocorre no backend.
  const canViewNuvemshopSensitiveData =
    currentRole === 'admin'        ||
    currentRole === 'manager'      ||
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    isImpersonating

  // Conectar/reconectar/desconectar: admin+ e partner (com assignment ativo validado no backend)
  // manager visualiza mas NÃO pode conectar/desconectar
  const canConnectNuvemshop =
    currentRole === 'admin'        ||
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    currentRole === 'partner'      ||
    isImpersonating

  // ── Landing pages ──────────────────────────────────────────
  const canSeeLandingPageOwner = currentRole === 'super_admin'

  // ── Abas de Configurações — controle de acesso por role ────
  // Seller e partner bloqueados em todas as abas administrativas.
  // Matriz explícita por role — sem hasPermission(), sem template,
  // sem comparação por tier.
  const _settingsManagerOrAdmin =
    currentRole === 'admin'        ||
    currentRole === 'manager'      ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'  ||
    isImpersonating

  // Aba Usuários
  const canAccessUsersTab = _settingsManagerOrAdmin

  // Aba Planos e Uso
  const canAccessPlanUsageTab = _settingsManagerOrAdmin

  // Aba Automações (e rotas /automations, /automations/:id/edit)
  const canAccessAutomations = _settingsManagerOrAdmin

  // Aba Sistema
  const canAccessSystemSettings = _settingsManagerOrAdmin

  // Aba Tracking Site / Landing Pages
  const canAccessTrackingSite = _settingsManagerOrAdmin

  // Aba Dados da Empresa
  const canAccessCompanyData = _settingsManagerOrAdmin

  // Catálogo — escrita (criar, editar, excluir produtos/serviços/categorias)
  // Seller: somente leitura. Manager+: leitura e escrita.
  const canWriteCatalog = _settingsManagerOrAdmin

  // ── Motor de Ciclos de Contato ──────────────────────────────
  // Visualizar estado de ciclos: qualquer membro ativo (seller+).
  const canViewContactCycles = !!currentRole

  // Gerenciar configuração, motivos e perguntas: admin+.
  // Manager fecha ciclos (validado no backend) mas não configura o módulo.
  const canManageContactCycles =
    currentRole === 'admin'        ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'

  // Operações sobre ciclos ativos: fechar ciclo e cancelar tentativa.
  // Manager incluído — ação operacional, não de configuração.
  const canOperateContactCycles =
    currentRole === 'manager'      ||
    currentRole === 'admin'        ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'

  // ── Leads ───────────────────────────────────────────────────
  const canViewLeads    = hasPermission('leads')
  const canViewAllLeads = hasPermission('view_all_leads')
  const canEditAllLeads = hasPermission('edit_all_leads')

  // ── Funil de Vendas: seleção múltipla de oportunidades ───────
  // Infraestrutura de seleção disponível para todos os membros ativos.
  // Utilizada hoje para bulk assign (admin+) e no futuro para mover
  // oportunidades em lote (todos os roles).
  // Qualquer membro ativo da empresa tem currentRole != null.
  const canSelectOpportunities = !!currentRole

  // ── Funil de Vendas: atribuição em massa de responsável ────
  // Espelha EXATAMENTE a matriz ALLOWED_ROLES do endpoint api/leads/bulk-assign.ts:
  //   { 'super_admin', 'system_admin', 'admin' }
  // Baseado EXCLUSIVAMENTE em company_users.role.
  // NÃO consulta: hasPermission, permissions JSONB, template de permissões.
  // manager: excluído — permissão insuficiente para esta ação de produto.
  // isImpersonating: o JWT do super_admin continua válido e o backend aceita
  // a operação via assertMembership (Trilha 2 parent→child). Sem isImpersonating
  // a UI ocultaria a feature enquanto o backend a aceita — divergência indesejada.
  const canBulkAssignLeads =
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    currentRole === 'admin'        ||
    isImpersonating

  // ── Leads: atribuição em massa de tags ─────────────────────
  // Espelha a matriz ALLOWED_ROLES de api/leads/bulk-tag.ts:
  //   { 'super_admin', 'system_admin', 'admin', 'manager' }
  // Baseado EXCLUSIVAMENTE em company_users.role.
  // NÃO consulta: hasPermission, permissions JSONB, template de permissões.
  // manager: incluído por decisão de produto (09/09/2026) — tags são menos
  //   críticas do que atribuição de responsável.
  // partner / seller: bloqueados — sem permissão de edição em lote.
  // isImpersonating: mesmo padrão de canBulkAssignLeads.
  const canBulkTagLeads =
    currentRole === 'super_admin'  ||
    currentRole === 'system_admin' ||
    currentRole === 'admin'        ||
    currentRole === 'manager'      ||
    isImpersonating

  // ── Leads: visibilidade da barra de bulk actions ────────────
  // Gate combinado para exibir checkboxes de seleção e barra flutuante.
  // Garante que manager (autorizado para Bulk Tag mas não Bulk Assign) veja
  // a infraestrutura de seleção sem depender de canEditAllLeads (template JSONB).
  const canSeeBulkBar = canBulkAssignLeads || canBulkTagLeads

  // ── Relatório do Agente de IA ──────────────────────────────
  // Controle de UI apenas — a autorização real é feita na RPC.
  // manager e admin da empresa veem o relatório.
  // super_admin, system_admin e impersonação também têm acesso.
  // partner e seller: bloqueados no frontend (e na RPC).
  const canViewAgentReport =
    currentRole === 'manager'      ||
    currentRole === 'admin'        ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'  ||
    isImpersonating

  // ── Dashboard — visibilidade de blocos por role ────────────
  // Partner NÃO incluído: acesso depende de empresas atribuídas,
  // não é um manager operacional da empresa.
  const canViewTeamDashboard =
    currentRole === 'manager'      ||
    currentRole === 'admin'        ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'  ||
    isImpersonating

  const canViewPipelineDashboard = canViewTeamDashboard
  const canViewFunnelExecutive   = canViewTeamDashboard
  const canViewFunnelFlow        = canViewTeamDashboard
  const canViewLeadOrigins       = canViewTeamDashboard

  // Cadastro de tipos de atividade: ocultar/exibir.
  // Admin da empresa, system_admin, super_admin e admin da pai em impersonação.
  // Partner, manager e seller não entram. O banco confirma na RPC.
  const canManageActivityTypes =
    currentRole === 'admin'        ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'  ||
    isImpersonating

  // Configuração de alertas: admin+ e impersonação
  const canViewDashboardSettings =
    currentRole === 'admin'        ||
    currentRole === 'system_admin' ||
    currentRole === 'super_admin'  ||
    isImpersonating

  return {
    // Identidade
    isSaaSAdmin,
    isSystemAdmin,
    isPartner,
    isMaster,
    hasPlatformElevatedRole,
    canDeleteCompanyFolder,
    isImpersonating,

    // Navegação / páginas SaaS
    canAccessCompanies,
    canAccessPlans,
    canAccessSaaSAnalytics,

    // Integrações
    canManageOpenAI,
    canManageElevenLabs,
    canManageAgents,

    // Agentes conversacionais por empresa
    canManageConversationalAgents,

    // Compra de créditos de IA (billing/comercial)
    canPurchaseAiCredits,

    // Governança global de IA
    canManageAiGovernance,

    // Notificações automáticas
    canManageNotifications,

    // Pacotes de consultoria
    canPurchaseConsulting,
    canManageConsultingCatalog,
    canLogConsultingHours,

    // Impersonação
    canImpersonate,

    // Usuários
    canViewUsers,
    canCreateUsers,
    canEditUsers,
    canDeleteUsers,

    // Permissões críticas
    canAccessCriticalPerms,

    // Landing pages
    canSeeLandingPageOwner,

    // Leads
    canViewLeads,
    canViewAllLeads,
    canEditAllLeads,

    // Funil de Vendas — seleção múltipla e atribuição em massa
    canSelectOpportunities,
    canBulkAssignLeads,

    // Leads — atribuição em massa de tags + visibilidade da barra
    canBulkTagLeads,
    canSeeBulkBar,

    // Histórico de importações via API
    canViewImportHistory,

    // Importação de leads por arquivo
    canImportLeads,

    // Instâncias WhatsApp — responsável automático
    canManageWhatsAppAssignedUser,

    // Instâncias WhatsApp — destino de funil (mesma matriz da RPC)
    canManageWhatsAppInstanceFunnel,

    // Instâncias WhatsApp — conectar, migrar, excluir, renomear e sincronizar
    canOperateWhatsAppInstance,

    // Integração Instagram
    canManageInstagramIntegration,
    canConnectInstagram,

    // Meta WhatsApp Cloud API — provisionamento administrativo
    canProvisionMetaWhatsApp,

    // Meta WhatsApp Cloud API — conectar / desconectar instância
    canConnectMetaWhatsApp,

    // Integração Nuvemshop
    canViewNuvemshopData,
    canManageNuvemshopIntegration,
    canViewNuvemshopSensitiveData,
    canConnectNuvemshop,

    // Dashboard — visibilidade de blocos por role
    canViewTeamDashboard,
    canViewPipelineDashboard,
    canViewFunnelExecutive,
    canViewFunnelFlow,
    canViewLeadOrigins,
    canViewDashboardSettings,
    canManageActivityTypes,

    // Abas de Configurações — acesso por role (seller/partner bloqueados)
    canAccessUsersTab,
    canAccessPlanUsageTab,
    canAccessAutomations,
    canAccessSystemSettings,
    canAccessTrackingSite,
    canAccessCompanyData,
    canWriteCatalog,

    // Motor de Ciclos de Contato
    canViewContactCycles,
    canOperateContactCycles,
    canManageContactCycles,

    // Relatório do Agente de IA (controle de UI)
    canViewAgentReport,
  }
}
