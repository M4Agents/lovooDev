import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useLeadPermissions } from '../hooks/useLeadPermissions';
import { api } from '../services/api';
import { supabase } from '../lib/supabase';
import type { Lead } from '../lib/supabase';
import { UserSelector } from './WhatsAppChat/UserSelector';
import { validateCNPJ, validateEmail, validateURL, validateCEP, validatePhone } from '../utils/validators';
import { maskCNPJ, maskCEP, maskPhone, BRAZILIAN_STATES } from '../utils/masks';
import { canonicalizeBrMobilePhone } from '../lib/phone/canonicalizeBrMobile';

/**
 * Formata o telefone para exibição no formulário.
 * Remove o prefixo de país '55' do formato canônico (ex: '5511999198369' → '(11) 99919-8369')
 * antes de aplicar a máscara, para que o usuário veja e edite apenas DDD + número local.
 */
const formatPhoneForDisplay = (phone: string): string => {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  // Strip prefixo de país BR '55' se presente (12 ou 13 dígitos)
  const localDigits =
    (digits.length === 13 || digits.length === 12) && digits.startsWith('55')
      ? digits.slice(2)
      : digits;
  return maskPhone(localDigits);
};
import { fetchCEPData, isValidCEPForSearch, formatAddress } from '../utils/cep';
import { formatInstagram, formatLinkedIn, formatTikTok, extractInstagramUsername, extractLinkedInUsername, extractTikTokUsername, isValidSocialUsername } from '../utils/socialMedia';
import { LeadTagsField } from './LeadTagsField';
import { Tag as TagType } from '../types/tags';
import { tagsApi } from '../services/tagsApi';
import { scheduleLeadWebhookDispatch } from '../services/leadWebhookDispatch';
import { LeadEntriesSection }    from './LeadEntriesSection';
import { LeadMetaConsentSection } from './LeadMetaConsentSection';
import { NuvemshopLeadTab }      from './Nuvemshop/NuvemshopLeadTab';
import { useAccessControl }      from '../hooks/useAccessControl';
import { funnelApi }             from '../services/funnelApi';
import type { SalesFunnel }      from '../types/sales-funnel';
import {
  X,
  Save,
  User,
  Mail,
  Phone,
  Building,
  Tag,
  FileText,
  Type,
  List,
  MapPin,
  Globe,
  Share2,
  AlertTriangle,
  AlertCircle,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';

interface CustomField {
  id: string;
  field_name: string;
  field_label: string;
  field_type: 'text' | 'number' | 'date' | 'boolean' | 'select';
  options?: any[];
  is_required: boolean;
}


interface LeadModalProps {
  isOpen: boolean;
  onClose: () => void;
  lead?: Lead | null;
  onSave: () => void;
}

function buildLeadModalSnapshot(
  formData: Record<string, unknown>,
  socialData: Record<string, unknown>,
  addressData: Record<string, unknown>,
  adData: Record<string, unknown>,
  companyData: Record<string, unknown>,
  customFieldValues: Record<string, unknown>,
  tags: TagType[]
) {
  return JSON.stringify({
    formData,
    socialData,
    addressData,
    adData,
    companyData,
    customFieldValues,
    tagIds: tags.map((tag) => tag.id).sort(),
  });
}

export const LeadModal: React.FC<LeadModalProps> = ({
  isOpen,
  onClose,
  lead,
  onSave
}) => {
  const { company, user } = useAuth();
  const { canAssignLead, canReassignOwnLeads, canEditLead, currentUserId } = useLeadPermissions();
  const allowAnyAssign = canAssignLead();
  const allowOwnReassign = canReassignOwnLeads();
  const { canViewNuvemshopData } = useAccessControl();
  const [loading, setLoading] = useState(false);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [selectedTags, setSelectedTags] = useState<TagType[]>([]);
  const [activeTab, setActiveTab] = useState<'lead' | 'company' | 'entries' | 'nuvemshop' | 'meta'>('lead');
  const [showMoreInfo, setShowMoreInfo] = useState(false);
  const [companyUsers, setCompanyUsers] = useState<any[]>([]);
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    origin: 'manual',
    status: 'novo',
    interest: '',
    responsible_user_id: '',
    visitor_id: '',
    record_type: 'Lead'  // NOVO: Valor padrão para tipo de registro
  });
  
  // NOVO: Estado para redes sociais e dados profissionais
  const [socialData, setSocialData] = useState({
    instagram: '',
    linkedin: '',
    tiktok: '',
    cargo: '',
    poder_investimento: '',
    data_nascimento: ''
  });
  
  // NOVO: Estado para dados de endereço
  const [addressData, setAddressData] = useState({
    cep: '',
    estado: '',
    cidade: '',
    endereco: '',
    numero: '',
    bairro: '',
    complemento: ''
  });
  
  // NOVO: Estado para dados de anúncios
  const [adData, setAdData] = useState({
    campanha: '',
    conjunto_anuncio: '',
    anuncio: ''
  });
  const [companyData, setCompanyData] = useState({
    company_name: '',
    company_cnpj: '',
    company_razao_social: '',
    company_nome_fantasia: '',
    company_cep: '',
    company_cidade: '',
    company_estado: '',
    company_endereco: '',
    company_telefone: '',
    company_email: '',
    company_site: ''
  });
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, any>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [cepLoading, setCepLoading] = useState(false);
  const [formBaseline, setFormBaseline] = useState<string | null>(null);

  // ── Seleção de Funil (apenas em criação) ───────────────────────────────
  const [funnels, setFunnels] = useState<SalesFunnel[]>([]);
  const [selectedFunnelId, setSelectedFunnelId] = useState<string>('');
  const [defaultFunnelId, setDefaultFunnelId] = useState<string | null>(null);
  const [funnelsLoading, setFunnelsLoading] = useState(false);

  // ── Detecção de duplicatas ──────────────────────────────────────────────
  type DuplicateAlertState = {
    type: 'restricted' | 'unrestricted';
    existingLead: { id: number; name: string; phone?: string; email?: string; responsible_user_id?: string | null };
    responsibleName: string;
    matchedBy: 'phone' | 'email';
  };
  const [duplicateAlert, setDuplicateAlert] = useState<DuplicateAlertState | null>(null);
  // Lead existente carregado quando o usuário confirma "editar duplicata"
  const [internalEditLead, setInternalEditLead] = useState<Lead | null>(null);

  // Lead ativo: prioriza modo edição interno (duplicata confirmada) sobre prop externa
  const activeLead = internalEditLead ?? lead;

  const currentSnapshot = useMemo(
    () => buildLeadModalSnapshot(
      formData,
      socialData,
      addressData,
      adData,
      companyData,
      customFieldValues,
      selectedTags
    ),
    [formData, socialData, addressData, adData, companyData, customFieldValues, selectedTags]
  );
  const isDirty = formBaseline !== null && currentSnapshot !== formBaseline;
  const showSaveButton = !activeLead?.id || isDirty || loading;

  // Função para carregar usuários da empresa
  const loadCompanyUsers = async () => {
    if (!company?.id) return;

    const ownOnly = canReassignOwnLeads() && !canAssignLead();

    try {
      const { data, error } = ownOnly
        ? await supabase.rpc('get_reassign_own_lead_targets', {
            p_company_id: company.id
          })
        : await supabase.rpc('get_company_users_with_details', {
            p_company_id: company.id
          });

      if (error) throw error;
      setCompanyUsers(data || []);
    } catch (error) {
      console.error('Error loading company users:', error);
      setCompanyUsers([]);
    }
  };

  useEffect(() => {
    if (!isOpen || !company?.id) return;

    let cancelled = false;

    const hydrate = async () => {
      loadCustomFields();
      setFormBaseline(null);

      if (lead) {
        const nextForm = {
          name: lead.name || '',
          email: lead.email || '',
          phone: formatPhoneForDisplay(lead.phone || ''),
          origin: lead.origin || 'manual',
          status: lead.status || 'novo',
          interest: lead.interest || '',
          responsible_user_id: lead.responsible_user_id || '',
          visitor_id: lead.visitor_id || '',
          record_type: lead.record_type || 'Lead'
        };
        const nextSocial = {
          instagram: extractInstagramUsername(lead.instagram || ''),
          linkedin: extractLinkedInUsername(lead.linkedin || ''),
          tiktok: extractTikTokUsername(lead.tiktok || ''),
          cargo: lead.cargo || '',
          poder_investimento: lead.poder_investimento || '',
          data_nascimento: lead.data_nascimento || ''
        };
        const nextAddress = {
          cep: lead.cep || '',
          estado: lead.estado || '',
          cidade: lead.cidade || '',
          endereco: lead.endereco || '',
          numero: lead.numero || '',
          bairro: lead.bairro || '',
          complemento: lead.complemento || ''
        };
        const nextAd = {
          campanha: lead.campanha || '',
          conjunto_anuncio: lead.conjunto_anuncio || '',
          anuncio: lead.anuncio || ''
        };
        const nextCompany = {
          company_name: lead.company_name || '',
          company_cnpj: lead.company_cnpj || '',
          company_razao_social: lead.company_razao_social || '',
          company_nome_fantasia: lead.company_nome_fantasia || '',
          company_cep: lead.company_cep || '',
          company_cidade: lead.company_cidade || '',
          company_estado: lead.company_estado || '',
          company_endereco: lead.company_endereco || '',
          company_telefone: lead.company_telefone || '',
          company_email: lead.company_email || '',
          company_site: lead.company_site || ''
        };
        const customValues: Record<string, any> = {};
        lead.lead_custom_values?.forEach(value => {
          customValues[value.field_id] = value.value;
        });

        let tags: TagType[] = [];
        if (lead.id) {
          try {
            tags = await tagsApi.getLeadTags(lead.id);
          } catch {
            tags = [];
          }
        }

        if (cancelled) return;

        setFormData(nextForm);
        setSocialData(nextSocial);
        setAddressData(nextAddress);
        setAdData(nextAd);
        setCompanyData(nextCompany);
        setCustomFieldValues(customValues);
        setSelectedTags(tags);
        setFormBaseline(buildLeadModalSnapshot(
          nextForm,
          nextSocial,
          nextAddress,
          nextAd,
          nextCompany,
          customValues,
          tags
        ));
      } else {
        const nextForm = {
          name: '',
          email: '',
          phone: '',
          origin: 'manual',
          status: 'novo',
          interest: '',
          responsible_user_id: '',
          visitor_id: '',
          record_type: 'Lead'
        };
        const nextSocial = {
          instagram: '',
          linkedin: '',
          tiktok: '',
          cargo: '',
          poder_investimento: '',
          data_nascimento: ''
        };
        const nextAddress = {
          cep: '',
          estado: '',
          cidade: '',
          endereco: '',
          numero: '',
          bairro: '',
          complemento: ''
        };
        const nextAd = {
          campanha: '',
          conjunto_anuncio: '',
          anuncio: ''
        };
        const nextCompany = {
          company_name: '',
          company_cnpj: '',
          company_razao_social: '',
          company_nome_fantasia: '',
          company_cep: '',
          company_cidade: '',
          company_estado: '',
          company_endereco: '',
          company_telefone: '',
          company_email: '',
          company_site: ''
        };

        if (cancelled) return;

        setFormData(nextForm);
        setSocialData(nextSocial);
        setAddressData(nextAddress);
        setAdData(nextAd);
        setCompanyData(nextCompany);
        setCustomFieldValues({});
        setSelectedTags([]);
        setFormBaseline(buildLeadModalSnapshot(
          nextForm,
          nextSocial,
          nextAddress,
          nextAd,
          nextCompany,
          {},
          []
        ));
      }
      setValidationErrors({});
    };

    hydrate();
    return () => {
      cancelled = true;
    };
  }, [isOpen, lead, company?.id]);

  useEffect(() => {
    if (!isOpen || !company?.id) return;
    loadCompanyUsers();
  }, [isOpen, company?.id, allowAnyAssign, allowOwnReassign]);

  // Auto-assignment: preenche responsible_user_id com currentUserId para novos leads.
  // Roda em efeito separado para lidar com carregamento assíncrono de userRoles:
  // o efeito principal pode disparar antes de currentUserId estar disponível.
  // O guard `prev.responsible_user_id || currentUserId` preserva qualquer valor
  // já definido no estado antes do currentUserId carregar.
  useEffect(() => {
    if (!isOpen || activeLead || !currentUserId) return;
    setFormData(prev => {
      if (prev.responsible_user_id) return prev;
      return { ...prev, responsible_user_id: currentUserId };
    });
    setFormBaseline(prev => {
      if (!prev) return prev;
      try {
        const parsed = JSON.parse(prev);
        if (parsed.formData?.responsible_user_id) return prev;
        parsed.formData = { ...parsed.formData, responsible_user_id: currentUserId };
        return JSON.stringify(parsed);
      } catch {
        return prev;
      }
    });
  }, [isOpen, activeLead, currentUserId]);

  // Limpar estados de duplicata ao fechar o modal
  useEffect(() => {
    if (!isOpen) {
      setDuplicateAlert(null);
      setInternalEditLead(null);
      // Resetar funil ao fechar
      setFunnels([]);
      setSelectedFunnelId('');
      setDefaultFunnelId(null);
      setFormBaseline(null);
      setShowMoreInfo(false);
      setActiveTab('lead');
    }
  }, [isOpen]);

  useEffect(() => {
    setActiveTab('lead');
  }, [lead?.id]);

  // Carregar funis disponíveis (apenas em modo criação)
  useEffect(() => {
    if (!isOpen || !!lead?.id || !company?.id) return;

    const loadFunnels = async () => {
      setFunnelsLoading(true);
      try {
        const data = await funnelApi.getFunnels(company.id, {
          company_id: company.id,
          is_active: true,
        });
        setFunnels(data);
        // Pré-selecionar o funil padrão
        const defaultFunnel = data.find(f => f.is_default) || data[0];
        if (defaultFunnel) {
          setSelectedFunnelId(defaultFunnel.id);
          setDefaultFunnelId(defaultFunnel.id);
        }
      } catch (error) {
        console.error('Error loading funnels:', error);
      } finally {
        setFunnelsLoading(false);
      }
    };

    loadFunnels();
  }, [isOpen, lead?.id, company?.id]);


  // NOVO: Função para buscar CEP
  const handleCEPSearch = async (cep: string) => {
    if (!isValidCEPForSearch(cep)) return;

    setCepLoading(true);
    try {
      const result = await fetchCEPData(cep);
      if (result.success && result.data) {
        setAddressData(prev => ({
          ...prev,
          cep: maskCEP(cep),
          estado: result.data!.uf,
          cidade: result.data!.localidade,
          endereco: result.data!.logradouro,
          bairro: result.data!.bairro
        }));
      }
    } catch (error) {
      console.error('Error fetching CEP:', error);
    } finally {
      setCepLoading(false);
    }
  };

  const loadCustomFields = async () => {
    if (!company?.id) return;
    
    try {
      const fields = await api.getCustomFields(company.id);
      setCustomFields(fields);
    } catch (error) {
      console.error('Error loading custom fields:', error);
    }
  };

  // ── Verifica se já existe lead com mesmo telefone ou e-mail na empresa ──
  // Usa backend (service_role) para ignorar RLS — cobre restrict_leads_to_owner.
  // Garante que usuários restritos ao próprio acervo não criem duplicatas invisíveis.
  const checkDuplicateLead = async (): Promise<boolean> => {
    if (!company?.id) return false;

    const phoneNorm = canonicalizeBrMobilePhone(formData.phone) || '';
    const emailNorm = formData.email.trim().toLowerCase();

    // Sem dados para buscar
    if (!phoneNorm && !emailNorm.includes('@')) return false;

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      throw new Error('sessao_ausente');
    }

    const response = await fetch('/api/leads/check-duplicate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        company_id: company.id,
        phone: phoneNorm || undefined,
        email: emailNorm.includes('@') ? emailNorm : undefined,
      }),
    });

    if (!response.ok) {
      throw new Error('check_duplicate_falhou');
    }

    const data = await response.json();
    if (!data.isDuplicate) return false;

    const { existingLead } = data;

    setDuplicateAlert({
      type: canEditLead(existingLead) ? 'unrestricted' : 'restricted',
      existingLead,
      responsibleName: existingLead.responsibleName ?? '',
      matchedBy: existingLead.matchedBy,
    });
    return true;
  };

  // ── Confirma edição de lead duplicado (usuário sem restrição) ───────────
  const handleEditDuplicate = async () => {
    if (!duplicateAlert) return;
    setLoading(true);
    try {
      const { data: fullLead } = await supabase
        .from('leads')
        .select('*, lead_custom_values(*)')
        .eq('id', duplicateAlert.existingLead.id)
        .single();
      if (!fullLead) return;

      // Popula o formulário com os dados do lead existente
      setFormData({
        name: fullLead.name || '',
        email: fullLead.email || '',
        phone: formatPhoneForDisplay(fullLead.phone || ''),
        origin: fullLead.origin || 'manual',
        status: fullLead.status || 'novo',
        interest: fullLead.interest || '',
        responsible_user_id: fullLead.responsible_user_id || '',
        visitor_id: fullLead.visitor_id || '',
        record_type: fullLead.record_type || 'Lead',
      });
      setSocialData({
        instagram: extractInstagramUsername(fullLead.instagram || ''),
        linkedin: extractLinkedInUsername(fullLead.linkedin || ''),
        tiktok: extractTikTokUsername(fullLead.tiktok || ''),
        cargo: fullLead.cargo || '',
        poder_investimento: fullLead.poder_investimento || '',
        data_nascimento: fullLead.data_nascimento || '',
      });
      setAddressData({
        cep: fullLead.cep || '',
        estado: fullLead.estado || '',
        cidade: fullLead.cidade || '',
        endereco: fullLead.endereco || '',
        numero: fullLead.numero || '',
        bairro: fullLead.bairro || '',
        complemento: fullLead.complemento || '',
      });
      setAdData({
        campanha: fullLead.campanha || '',
        conjunto_anuncio: fullLead.conjunto_anuncio || '',
        anuncio: fullLead.anuncio || '',
      });
      setCompanyData({
        company_name: fullLead.company_name || '',
        company_cnpj: fullLead.company_cnpj || '',
        company_razao_social: fullLead.company_razao_social || '',
        company_nome_fantasia: fullLead.company_nome_fantasia || '',
        company_cep: fullLead.company_cep || '',
        company_cidade: fullLead.company_cidade || '',
        company_estado: fullLead.company_estado || '',
        company_endereco: fullLead.company_endereco || '',
        company_telefone: fullLead.company_telefone || '',
        company_email: fullLead.company_email || '',
        company_site: fullLead.company_site || '',
      });
      const customValues: Record<string, any> = {};
      fullLead.lead_custom_values?.forEach((v: any) => {
        customValues[v.field_id] = v.value;
      });
      setCustomFieldValues(customValues);

      let tags: TagType[] = [];
      if (fullLead.id) {
        try {
          tags = await tagsApi.getLeadTags(fullLead.id);
        } catch {
          tags = [];
        }
      }
      setSelectedTags(tags);
      setFormBaseline(buildLeadModalSnapshot(
        {
          name: fullLead.name || '',
          email: fullLead.email || '',
          phone: formatPhoneForDisplay(fullLead.phone || ''),
          origin: fullLead.origin || 'manual',
          status: fullLead.status || 'novo',
          interest: fullLead.interest || '',
          responsible_user_id: fullLead.responsible_user_id || '',
          visitor_id: fullLead.visitor_id || '',
          record_type: fullLead.record_type || 'Lead',
        },
        {
          instagram: extractInstagramUsername(fullLead.instagram || ''),
          linkedin: extractLinkedInUsername(fullLead.linkedin || ''),
          tiktok: extractTikTokUsername(fullLead.tiktok || ''),
          cargo: fullLead.cargo || '',
          poder_investimento: fullLead.poder_investimento || '',
          data_nascimento: fullLead.data_nascimento || '',
        },
        {
          cep: fullLead.cep || '',
          estado: fullLead.estado || '',
          cidade: fullLead.cidade || '',
          endereco: fullLead.endereco || '',
          numero: fullLead.numero || '',
          bairro: fullLead.bairro || '',
          complemento: fullLead.complemento || '',
        },
        {
          campanha: fullLead.campanha || '',
          conjunto_anuncio: fullLead.conjunto_anuncio || '',
          anuncio: fullLead.anuncio || '',
        },
        {
          company_name: fullLead.company_name || '',
          company_cnpj: fullLead.company_cnpj || '',
          company_razao_social: fullLead.company_razao_social || '',
          company_nome_fantasia: fullLead.company_nome_fantasia || '',
          company_cep: fullLead.company_cep || '',
          company_cidade: fullLead.company_cidade || '',
          company_estado: fullLead.company_estado || '',
          company_endereco: fullLead.company_endereco || '',
          company_telefone: fullLead.company_telefone || '',
          company_email: fullLead.company_email || '',
          company_site: fullLead.company_site || '',
        },
        customValues,
        tags
      ));

      setInternalEditLead(fullLead as Lead);
      setDuplicateAlert(null);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company?.id) return;
    // Guard: currentUserId é undefined quando userRoles ainda não carregou.
    // Nesse estado canAssignLead() pode retornar false mesmo para admin/manager.
    // Aguardar carregamento completo antes de permitir submit.
    if (!currentUserId) return;

    // Validar dados da empresa
    const errors: Record<string, string> = {};
    
    if (companyData.company_cnpj && !validateCNPJ(companyData.company_cnpj)) {
      errors.company_cnpj = 'CNPJ inválido';
    }
    if (companyData.company_email && !validateEmail(companyData.company_email)) {
      errors.company_email = 'Email inválido';
    }
    if (companyData.company_site && !validateURL(companyData.company_site)) {
      errors.company_site = 'URL inválida';
    }
    if (companyData.company_cep && !validateCEP(companyData.company_cep)) {
      errors.company_cep = 'CEP inválido';
    }
    if (companyData.company_telefone && !validatePhone(companyData.company_telefone)) {
      errors.company_telefone = 'Telefone inválido';
    }
    if (formData.phone && !validatePhone(formData.phone)) {
      errors.phone = 'Telefone inválido. Informe DDD + número (10 ou 11 dígitos).';
    }

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      return;
    }

    // Verificar se company está disponível
    if (!company?.id) {
      alert('Erro: Empresa não identificada. Recarregue a página e tente novamente.');
      return;
    }

    // ── Validar funil selecionado (somente em criação) ───────────────────
    if (!activeLead?.id && !selectedFunnelId) {
      alert('Por favor, selecione um funil para a oportunidade.');
      return;
    }

    // ── Verificação de duplicata (somente em criação) ────────────────────
    if (!activeLead?.id) {
      setLoading(true);
      try {
        const isDuplicate = await checkDuplicateLead();
        if (isDuplicate) {
          setLoading(false);
          return;
        }
      } catch {
        // Se a verificação falhar, bloquear criação para evitar duplicatas silenciosas.
        // É mais seguro pedir que o usuário tente novamente do que criar duplicata.
        setLoading(false);
        alert('Não foi possível verificar duplicatas. Verifique sua conexão e tente novamente.');
        return;
      }
    }

    setLoading(true);
    try {
      const leadData = {
        ...formData,
        ...companyData,
        company_id: company?.id,
        // Determina o responsável final:
        // - Edição com canAssignLead: escolha do formulário.
        // - Edição de lead próprio com reassign_own_leads: escolha do formulário, sem limpar o responsável.
        // - Demais edições: mantém o responsável gravado no lead.
        // - Criação com canAssignLead: escolha do formulário.
        // - Criação sem canAssignLead: força o próprio usuário.
        responsible_user_id: (() => {
          if (activeLead?.id) {
            if (allowAnyAssign) return formData.responsible_user_id || null;
            if (
              allowOwnReassign &&
              activeLead.responsible_user_id &&
              activeLead.responsible_user_id === currentUserId
            ) {
              return formData.responsible_user_id || currentUserId;
            }
            return activeLead.responsible_user_id || null;
          }
          if (allowAnyAssign) return formData.responsible_user_id || null;
          return currentUserId || null;
        })(),
        visitor_id: formData.visitor_id || null,
        custom_fields: customFieldValues,
        
        // NOVOS CAMPOS - Redes Sociais (formatadas)
        instagram: socialData.instagram ? formatInstagram(socialData.instagram) : undefined,
        linkedin: socialData.linkedin ? formatLinkedIn(socialData.linkedin) : undefined,
        tiktok: socialData.tiktok ? formatTikTok(socialData.tiktok) : undefined,
        
        // NOVOS CAMPOS - Informações Profissionais
        cargo: socialData.cargo || undefined,
        poder_investimento: socialData.poder_investimento || undefined,
        data_nascimento: socialData.data_nascimento || undefined,
        
        // NOVOS CAMPOS - Dados de Endereço
        cep: addressData.cep || undefined,
        estado: addressData.estado || undefined,
        cidade: addressData.cidade || undefined,
        endereco: addressData.endereco || undefined,
        numero: addressData.numero || undefined,
        bairro: addressData.bairro || undefined,
        complemento: addressData.complemento || undefined,
        
        // NOVOS CAMPOS - Dados de Anúncios
        campanha: adData.campanha || undefined,
        conjunto_anuncio: adData.conjunto_anuncio || undefined,
        anuncio: adData.anuncio || undefined
      };
      
      let savedLeadId: number;
      const previousStatus = activeLead?.status ?? null;
      const isEdit = Boolean(activeLead?.id);
      
      if (activeLead?.id) {
        // Edição
        await api.updateLead(activeLead.id, leadData, { deferWebhook: true });
        savedLeadId = activeLead.id;

        // [chat-sync] Fire-and-forget: propagar responsável para conversas do lead.
        // Não bloqueia UX, nunca lança erro, nunca chega ao catch principal.
        const normalizedResponsibleId =
          leadData.responsible_user_id && String(leadData.responsible_user_id).trim() !== ''
            ? leadData.responsible_user_id
            : null

        if (activeLead.id) {
          supabase.auth.getSession().then(({ data: sessionData }) => {
            const syncToken = sessionData.session?.access_token
            if (!syncToken) return
            fetch('/api/leads/sync-chat-assignment', {
              method:  'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
              body:    JSON.stringify({ leadId: activeLead.id, responsibleUserId: normalizedResponsibleId ?? null }),
            }).catch(() => {})
          }).catch(() => {})
        }
      } else {
        // Criação
        const newLead = await api.createLead(leadData, { deferWebhook: true });
        savedLeadId = newLead.id;

        // ── Reposicionar no funil selecionado (se diferente do padrão) ──
        // O trigger z_add_lead_to_funnel insere o lead no funil padrão.
        // Se o usuário escolheu outro funil, atualizamos o registro criado.
        if (selectedFunnelId && defaultFunnelId && selectedFunnelId !== defaultFunnelId) {
          try {
            // Buscar a primeira etapa do funil selecionado
            const { data: firstStage } = await supabase
              .from('funnel_stages')
              .select('id')
              .eq('funnel_id', selectedFunnelId)
              .order('position', { ascending: true })
              .limit(1)
              .single();

            if (firstStage) {
              await supabase
                .from('opportunity_funnel_positions')
                .update({
                  funnel_id: selectedFunnelId,
                  stage_id: firstStage.id,
                  entered_stage_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                })
                .eq('lead_id', newLead.id);
            }
          } catch (funnelErr) {
            // Não bloqueia — lead foi criado com sucesso, posição pode ser corrigida manualmente
            console.error('[LeadModal] Erro ao reposicionar funil:', funnelErr);
          }
        }
      }

      // Salvar tags do lead
      if (savedLeadId) {
        const tagIds = selectedTags.map(tag => tag.id);
        try {
          await tagsApi.updateLeadTags(savedLeadId, tagIds, { deferWebhook: true });
        } finally {
          scheduleLeadWebhookDispatch({
            leadId: savedLeadId,
            reason: isEdit ? 'updated' : 'created',
            previousStatus: isEdit ? previousStatus : null,
          })
        }
      }

      onSave();
      onClose();
    } catch (error) {
      alert('Erro ao salvar lead. Tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  const handleInputChange = (field: string, value: string) => {
    let processedValue = value;

    if (field === 'phone') {
      // Strip prefixo de país '55' se o usuário colar um número canônico (12-13 dígitos)
      const digits = value.replace(/\D/g, '');
      const localDigits =
        (digits.length === 13 || digits.length === 12) && digits.startsWith('55')
          ? digits.slice(2)
          : digits;
      processedValue = maskPhone(localDigits);
    }

    setFormData(prev => ({
      ...prev,
      [field]: processedValue
    }));

    if (validationErrors[field]) {
      setValidationErrors(prev => ({ ...prev, [field]: '' }));
    }
  };

  const handleCompanyInputChange = (field: string, value: string) => {
    let processedValue = value;
    
    // Aplicar máscaras
    if (field === 'company_cnpj') {
      processedValue = maskCNPJ(value);
    } else if (field === 'company_cep') {
      processedValue = maskCEP(value);
    } else if (field === 'company_telefone') {
      processedValue = maskPhone(value);
    }
    
    setCompanyData(prev => ({
      ...prev,
      [field]: processedValue
    }));

    // Limpar erro de validação quando o usuário digitar
    if (validationErrors[field]) {
      setValidationErrors(prev => ({
        ...prev,
        [field]: ''
      }));
    }
  };

  const handleCustomFieldChange = (fieldId: string, value: any) => {
    setCustomFieldValues(prev => ({
      ...prev,
      [fieldId]: value
    }));
  };

  const handleCEPBlur = async (cep: string) => {
    // Só buscar se CEP estiver válido para busca
    if (!isValidCEPForSearch(cep)) {
      return;
    }

    setCepLoading(true);
    try {
      const result = await fetchCEPData(cep);
      
      if (result.success && result.data) {
        // Preencher campos automaticamente
        setCompanyData(prev => ({
          ...prev,
          company_cidade: result.data!.localidade,
          company_estado: result.data!.uf,
          company_endereco: formatAddress(result.data!)
        }));

        // Limpar erro de CEP se existir
        if (validationErrors.company_cep) {
          setValidationErrors(prev => ({
            ...prev,
            company_cep: ''
          }));
        }
      } else {
        // Mostrar erro se CEP não encontrado
        setValidationErrors(prev => ({
          ...prev,
          company_cep: result.error || 'CEP não encontrado'
        }));
      }
    } catch (error) {
      console.error('Error fetching CEP:', error);
      setValidationErrors(prev => ({
        ...prev,
        company_cep: 'Erro ao buscar CEP'
      }));
    } finally {
      setCepLoading(false);
    }
  };

  const renderCustomField = (field: CustomField) => {
    const value = customFieldValues[field.id] || '';

    switch (field.field_type) {
      case 'text':
        return (
          <div key={field.id} className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">
              <Type className="w-4 h-4 inline mr-1" />
              {field.field_label || field.field_name}
              {field.is_required && <span className="text-red-500 ml-1">*</span>}
            </label>
            <input
              type="text"
              value={value}
              onChange={(e) => handleCustomFieldChange(field.id, e.target.value)}
              required={field.is_required}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder={`Digite ${(field.field_label || field.field_name).toLowerCase()}`}
            />
          </div>
        );

      case 'number':
        return (
          <div key={field.id} className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">
              <Type className="w-4 h-4 inline mr-1" />
              {field.field_label || field.field_name}
              {field.is_required && <span className="text-red-500 ml-1">*</span>}
            </label>
            <input
              type="number"
              value={value}
              onChange={(e) => handleCustomFieldChange(field.id, e.target.value)}
              required={field.is_required}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder={`Digite ${(field.field_label || field.field_name).toLowerCase()}`}
            />
          </div>
        );

      case 'date':
        return (
          <div key={field.id} className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">
              <Type className="w-4 h-4 inline mr-1" />
              {field.field_label || field.field_name}
              {field.is_required && <span className="text-red-500 ml-1">*</span>}
            </label>
            <input
              type="date"
              value={value}
              onChange={(e) => handleCustomFieldChange(field.id, e.target.value)}
              required={field.is_required}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
        );

      case 'boolean':
        return (
          <div key={field.id} className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">
              <List className="w-4 h-4 inline mr-1" />
              {field.field_label || field.field_name}
              {field.is_required && <span className="text-red-500 ml-1">*</span>}
            </label>
            <select
              value={value}
              onChange={(e) => handleCustomFieldChange(field.id, e.target.value)}
              required={field.is_required}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="">Selecione</option>
              <option value="true">Sim</option>
              <option value="false">Não</option>
            </select>
          </div>
        );

      case 'select':
        return (
          <div key={field.id} className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">
              <List className="w-4 h-4 inline mr-1" />
              {field.field_label || field.field_name}
              {field.is_required && <span className="text-red-500 ml-1">*</span>}
            </label>
            <select
              value={value}
              onChange={(e) => handleCustomFieldChange(field.id, e.target.value)}
              required={field.is_required}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="">Selecione uma opção</option>
              {field.options?.map((option, index) => (
                <option key={index} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        );

      default:
        return null;
    }
  };

  const isCreateMode = !activeLead?.id;
  const showExtendedFields = !isCreateMode || showMoreInfo;
  const requiredCustomFields = isCreateMode
    ? customFields.filter(field => field.is_required)
    : [];
  const extraCustomFields = isCreateMode
    ? customFields.filter(field => !field.is_required)
    : customFields;

  const renderLeadClassificationFields = () => (
    <>
      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          <Building className="w-4 h-4 inline mr-1" />
          Origem
        </label>
        <select
          value={formData.origin}
          onChange={(e) => handleInputChange('origin', e.target.value)}
          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
        >
          <option value="manual">Manual</option>
          <option value="landing_page">Landing Page</option>
          <option value="whatsapp">WhatsApp</option>
          <option value="import">Importação</option>
          <option value="api">API Externa</option>
        </select>
      </div>

      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          <Tag className="w-4 h-4 inline mr-1" />
          Status
        </label>
        <select
          value={formData.status}
          onChange={(e) => handleInputChange('status', e.target.value)}
          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
        >
          <option value="novo">Novo</option>
          <option value="em_qualificacao">Em Qualificação</option>
          <option value="convertido">Convertido</option>
          <option value="perdido">Perdido</option>
        </select>
      </div>

      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          <Type className="w-4 h-4 inline mr-1" />
          Tipo de Registro
        </label>
        <select
          value={formData.record_type}
          onChange={(e) => handleInputChange('record_type', e.target.value)}
          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
        >
          <option value="Lead">Lead</option>
          <option value="Oportunidade">Oportunidade</option>
          <option value="Cliente Ativo">Cliente Ativo</option>
          <option value="Cliente Inativo">Cliente Inativo</option>
          <option value="Ex-cliente">Ex-cliente</option>
          <option value="Parceiro">Parceiro</option>
          <option value="Fornecedor">Fornecedor</option>
        </select>
      </div>

      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700">
          <User className="w-4 h-4 inline mr-1" />
          Responsável
        </label>
        {!activeLead?.id && !allowAnyAssign ? (
          <div className="flex items-center gap-2 px-3 py-2 bg-green-50 border border-green-200 rounded-lg">
            <div className="w-7 h-7 rounded-full bg-green-200 flex items-center justify-center flex-shrink-0">
              <User className="w-4 h-4 text-green-700" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-green-800 truncate">
                {user?.user_metadata?.name || user?.user_metadata?.display_name || user?.email?.split('@')[0] || 'Você'}
              </p>
              <p className="text-xs text-green-600">Atribuído automaticamente a você</p>
            </div>
          </div>
        ) : (
          <>
            <UserSelector
              users={companyUsers}
              selectedUser={formData.responsible_user_id}
              onSelectUser={(userId) => handleInputChange('responsible_user_id', userId)}
              showNoneOption={false}
              disabled={
                loading ||
                (!allowAnyAssign &&
                  !(
                    allowOwnReassign &&
                    activeLead?.responsible_user_id &&
                    activeLead.responsible_user_id === currentUserId
                  ))
              }
            />
            {allowOwnReassign && activeLead?.responsible_user_id === currentUserId && (
              <p className="text-xs text-gray-500">
                Você pode transferir este lead para outro vendedor ou gerente.
              </p>
            )}
          </>
        )}
      </div>
    </>
  );

  if (!isOpen) return null;

  return (
    <>
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-lg w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 flex-shrink-0">
          <h2 className="text-xl font-semibold text-gray-900">
            {activeLead?.id ? 'Editar Lead' : 'Novo Lead'}
          </h2>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Sistema de Abas — na criação, só depois de Mais Informações */}
          {showExtendedFields && (
          <div className="border-b border-gray-200">
            <nav className="-mb-px flex space-x-8 overflow-x-auto">
              <button
                type="button"
                onClick={() => setActiveTab('lead')}
                className={`py-2 px-1 border-b-2 font-medium text-sm whitespace-nowrap shrink-0 ${
                  activeTab === 'lead'
                    ? 'border-blue-500 text-blue-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                <User className="w-4 h-4 inline mr-2" />
                Dados do Lead
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('company')}
                className={`py-2 px-1 border-b-2 font-medium text-sm whitespace-nowrap shrink-0 ${
                  activeTab === 'company'
                    ? 'border-blue-500 text-blue-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                <Building className="w-4 h-4 inline mr-2" />
                Empresa
              </button>
              {activeLead?.id && (
                <button
                  type="button"
                  onClick={() => setActiveTab('entries')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm whitespace-nowrap shrink-0 ${
                    activeTab === 'entries'
                      ? 'border-amber-500 text-amber-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                  }`}
                >
                  Histórico de Entradas
                </button>
              )}
              {activeLead?.id && activeLead?.nuvemshop_customer_id && canViewNuvemshopData && (
                <button
                  type="button"
                  onClick={() => setActiveTab('nuvemshop')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                    activeTab === 'nuvemshop'
                      ? 'border-indigo-500 text-indigo-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                  }`}
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  Nuvemshop
                </button>
              )}
              {activeLead?.id && company?.id && (
                <button
                  type="button"
                  onClick={() => setActiveTab('meta')}
                  className={`py-2 px-1 border-b-2 font-medium text-sm whitespace-nowrap shrink-0 ${
                    activeTab === 'meta'
                      ? 'border-blue-500 text-blue-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                  }`}
                >
                  API Oficial Meta
                </button>
              )}
            </nav>
          </div>
          )}

          {/* Conteúdo da Aba - Dados do Lead */}
          {activeTab === 'lead' && (
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                Informações do Lead
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    <User className="w-4 h-4 inline mr-1" />
                    Nome *
                  </label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) => handleInputChange('name', e.target.value)}
                    required
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome completo do lead"
                  />
                  
                  {/* NOVO: Exibição da Empresa (apenas visualização, sutil e delicado) */}
                  {lead?.company_name && lead.company_name.trim() !== '' && (
                    <div className="mt-2">
                      <label className="block text-xs font-medium text-gray-400">
                        <Building className="w-3 h-3 inline mr-1" />
                        Empresa
                      </label>
                      <p className="text-xs text-gray-500 bg-gray-50 px-3 py-2 rounded-md border">
                        {lead.company_name}
                      </p>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    <Mail className="w-4 h-4 inline mr-1" />
                    Email
                  </label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => handleInputChange('email', e.target.value)}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="email@exemplo.com"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    <Phone className="w-4 h-4 inline mr-1" />
                    Telefone
                  </label>
                  <input
                    type="tel"
                    value={formData.phone}
                    onChange={(e) => handleInputChange('phone', e.target.value)}
                    className={`w-full px-4 py-3 border ${
                      validationErrors.phone ? 'border-red-300' : 'border-gray-300'
                    } rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400`}
                    placeholder="(11) 99999-9999"
                  />
                  {validationErrors.phone && (
                    <p className="text-sm text-red-600">{validationErrors.phone}</p>
                  )}
                </div>

                {!isCreateMode && renderLeadClassificationFields()}

              </div>

              {isCreateMode && (
                <LeadTagsField
                  selectedTags={selectedTags}
                  onTagsChange={setSelectedTags}
                  disabled={loading}
                />
              )}

              {/* ── Seletor de Funil (apenas em criação) ──────────────────── */}
              {!activeLead?.id && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-blue-600 flex-shrink-0" />
                    <span className="text-sm font-semibold text-blue-900">
                      Funil de Vendas <span className="text-red-500">*</span>
                    </span>
                  </div>

                  {funnelsLoading ? (
                    <div className="flex items-center gap-2 text-sm text-blue-600">
                      <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      Carregando funis...
                    </div>
                  ) : funnels.length === 0 ? (
                    <p className="text-sm text-amber-700">
                      Nenhum funil ativo encontrado. Configure um funil em Configurações.
                    </p>
                  ) : (
                    <>
                      <select
                        value={selectedFunnelId}
                        onChange={(e) => setSelectedFunnelId(e.target.value)}
                        required
                        disabled={loading}
                        className="w-full px-4 py-3 border border-blue-300 bg-white rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900"
                      >
                        <option value="">Selecionar funil...</option>
                        {funnels.map(funnel => (
                          <option key={funnel.id} value={funnel.id}>
                            {funnel.name}{funnel.is_default ? ' (Padrão)' : ''}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-blue-700">
                        A oportunidade entrará na etapa inicial do funil selecionado.
                      </p>
                    </>
                  )}
                </div>
              )}

              {isCreateMode && requiredCustomFields.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {requiredCustomFields.map(renderCustomField)}
                </div>
              )}

              {isCreateMode && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreInfo(prev => {
                      if (prev) setActiveTab('lead')
                      return !prev
                    })
                  }}
                  className="w-full px-4 py-2.5 text-sm font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors"
                >
                  {showMoreInfo ? 'Ocultar informações' : 'Mais Informações'}
                </button>
              )}

              {isCreateMode && showMoreInfo && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {renderLeadClassificationFields()}
                </div>
              )}

              {showExtendedFields && (
              <>
              {/* NOVOS CAMPOS - Informações Profissionais */}
              <div className="space-y-4">
                <h4 className="text-md font-medium text-gray-800 border-b border-gray-100 pb-1">
                  Informações Profissionais
                </h4>
                
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Cargo
                    </label>
                    <input
                      type="text"
                      value={socialData.cargo}
                      onChange={(e) => setSocialData(prev => ({ ...prev, cargo: e.target.value }))}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      placeholder="Ex: Diretor de Marketing"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="block text-sm font-medium text-gray-700">
                        Poder de Investimento
                      </label>
                      <select
                        value={socialData.poder_investimento}
                        onChange={(e) => setSocialData(prev => ({ ...prev, poder_investimento: e.target.value }))}
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      >
                        <option value="">Selecionar...</option>
                        <option value="Baixo">Baixo</option>
                        <option value="Médio">Médio</option>
                        <option value="Alto">Alto</option>
                        <option value="Premium">Premium</option>
                      </select>
                    </div>

                    <div className="space-y-2">
                      <label className="block text-sm font-medium text-gray-700">
                        <FileText className="w-4 h-4 inline mr-1" />
                        Interesse
                      </label>
                      <input
                        type="text"
                        value={formData.interest}
                        onChange={(e) => handleInputChange('interest', e.target.value)}
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                        placeholder="Produto ou serviço de interesse"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* NOVOS CAMPOS - Dados Pessoais */}
              <div className="space-y-4">
                <h4 className="text-md font-medium text-gray-800 border-b border-gray-100 pb-1">
                  Dados Pessoais
                </h4>
                
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Data de Nascimento
                  </label>
                  <input
                    type="date"
                    value={socialData.data_nascimento}
                    onChange={(e) => setSocialData(prev => ({ ...prev, data_nascimento: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                  />
                </div>
              </div>

              {!isCreateMode && (
                <LeadTagsField
                  selectedTags={selectedTags}
                  onTagsChange={setSelectedTags}
                  disabled={loading}
                />
              )}

              {/* Campos Personalizados opcionais na criação; todos na edição */}
              {showExtendedFields && extraCustomFields.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                    Campos Personalizados
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {extraCustomFields.map(renderCustomField)}
                  </div>
                </div>
              )}
              </>
              )}
            </div>
          )}

          {/* Conteúdo da Aba - Dados da Empresa */}
          {activeTab === 'company' && showExtendedFields && (
            <div className="space-y-6">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                Informações da Empresa
              </h3>

              {/* Informações Básicas */}
              <div className="space-y-4">
                <h4 className="text-md font-medium text-gray-800 flex items-center gap-2">
                  <Building className="w-4 h-4" />
                  Informações Básicas
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Nome da Empresa
                    </label>
                    <input
                      type="text"
                      value={companyData.company_name}
                      onChange={(e) => handleCompanyInputChange('company_name', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      placeholder="Nome da empresa"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      CNPJ
                    </label>
                    <input
                      type="text"
                      value={companyData.company_cnpj}
                      onChange={(e) => handleCompanyInputChange('company_cnpj', e.target.value)}
                      className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                        validationErrors.company_cnpj ? 'border-red-300' : 'border-gray-300'
                      }`}
                      placeholder="00.000.000/0000-00"
                    />
                    {validationErrors.company_cnpj && (
                      <p className="text-sm text-red-600">{validationErrors.company_cnpj}</p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Razão Social
                    </label>
                    <input
                      type="text"
                      value={companyData.company_razao_social}
                      onChange={(e) => handleCompanyInputChange('company_razao_social', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      placeholder="Razão social da empresa"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Nome Fantasia
                    </label>
                    <input
                      type="text"
                      value={companyData.company_nome_fantasia}
                      onChange={(e) => handleCompanyInputChange('company_nome_fantasia', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      placeholder="Nome fantasia"
                    />
                  </div>
                </div>
              </div>

              {/* Localização */}
              <div className="space-y-4">
                <h4 className="text-md font-medium text-gray-800 flex items-center gap-2">
                  <MapPin className="w-4 h-4" />
                  Localização
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      CEP
                      {cepLoading && (
                        <span className="ml-2 text-xs text-blue-600">Buscando...</span>
                      )}
                    </label>
                    <input
                      type="text"
                      value={companyData.company_cep}
                      onChange={(e) => handleCompanyInputChange('company_cep', e.target.value)}
                      onBlur={(e) => handleCEPBlur(e.target.value)}
                      disabled={cepLoading}
                      className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                        validationErrors.company_cep ? 'border-red-300' : 'border-gray-300'
                      } ${cepLoading ? 'bg-gray-50' : ''}`}
                      placeholder="00000-000"
                    />
                    {validationErrors.company_cep && (
                      <p className="text-sm text-red-600">{validationErrors.company_cep}</p>
                    )}
                    {!validationErrors.company_cep && companyData.company_cep && isValidCEPForSearch(companyData.company_cep) && (
                      <p className="text-xs text-gray-500">
                        Cidade e estado serão preenchidos automaticamente
                      </p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Estado
                    </label>
                    <select
                      value={companyData.company_estado}
                      onChange={(e) => handleCompanyInputChange('company_estado', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    >
                      <option value="">Selecione o estado</option>
                      {BRAZILIAN_STATES.map((state) => (
                        <option key={state.value} value={state.value}>
                          {state.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Cidade
                    </label>
                    <input
                      type="text"
                      value={companyData.company_cidade}
                      onChange={(e) => handleCompanyInputChange('company_cidade', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      placeholder="Nome da cidade"
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Endereço
                    </label>
                    <input
                      type="text"
                      value={companyData.company_endereco}
                      onChange={(e) => handleCompanyInputChange('company_endereco', e.target.value)}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                      placeholder="Rua, número, bairro"
                    />
                  </div>
                </div>
              </div>

              {/* Contato Empresarial */}
              <div className="space-y-4">
                <h4 className="text-md font-medium text-gray-800 flex items-center gap-2">
                  <Phone className="w-4 h-4" />
                  Contato Empresarial
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Telefone da Empresa
                    </label>
                    <input
                      type="tel"
                      value={companyData.company_telefone}
                      onChange={(e) => handleCompanyInputChange('company_telefone', e.target.value)}
                      className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                        validationErrors.company_telefone ? 'border-red-300' : 'border-gray-300'
                      }`}
                      placeholder="(00) 00000-0000"
                    />
                    {validationErrors.company_telefone && (
                      <p className="text-sm text-red-600">{validationErrors.company_telefone}</p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700">
                      Email Corporativo
                    </label>
                    <input
                      type="email"
                      value={companyData.company_email}
                      onChange={(e) => handleCompanyInputChange('company_email', e.target.value)}
                      className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                        validationErrors.company_email ? 'border-red-300' : 'border-gray-300'
                      }`}
                      placeholder="contato@empresa.com"
                    />
                    {validationErrors.company_email && (
                      <p className="text-sm text-red-600">{validationErrors.company_email}</p>
                    )}
                  </div>

                  <div className="space-y-2 md:col-span-2">
                    <label className="block text-sm font-medium text-gray-700">
                      <Globe className="w-4 h-4 inline mr-1" />
                      Site
                    </label>
                    <input
                      type="url"
                      value={companyData.company_site}
                      onChange={(e) => handleCompanyInputChange('company_site', e.target.value)}
                      className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                        validationErrors.company_site ? 'border-red-300' : 'border-gray-300'
                      }`}
                      placeholder="https://www.empresa.com"
                    />
                    {validationErrors.company_site && (
                      <p className="text-sm text-red-600">{validationErrors.company_site}</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Conteúdo da Aba - Endereço */}
          {activeTab === 'lead' && showExtendedFields && (
            <div className="space-y-6">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                Dados de Endereço
              </h3>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    CEP
                    {cepLoading && (
                      <span className="ml-2 text-xs text-blue-600">Buscando...</span>
                    )}
                  </label>
                  <input
                    type="text"
                    value={addressData.cep}
                    onChange={(e) => {
                      const maskedValue = maskCEP(e.target.value);
                      setAddressData(prev => ({ ...prev, cep: maskedValue }));
                    }}
                    onBlur={(e) => handleCEPSearch(e.target.value)}
                    disabled={cepLoading}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                      cepLoading ? 'bg-gray-50' : 'border-gray-300'
                    }`}
                    placeholder="00000-000"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Estado
                  </label>
                  <select
                    value={addressData.estado}
                    onChange={(e) => setAddressData(prev => ({ ...prev, estado: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                  >
                    <option value="">Selecionar estado...</option>
                    {BRAZILIAN_STATES.map(state => (
                      <option key={state.value} value={state.value}>
                        {state.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Cidade
                  </label>
                  <input
                    type="text"
                    value={addressData.cidade}
                    onChange={(e) => setAddressData(prev => ({ ...prev, cidade: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome da cidade"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Bairro
                  </label>
                  <input
                    type="text"
                    value={addressData.bairro}
                    onChange={(e) => setAddressData(prev => ({ ...prev, bairro: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome do bairro"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Endereço
                  </label>
                  <input
                    type="text"
                    value={addressData.endereco}
                    onChange={(e) => setAddressData(prev => ({ ...prev, endereco: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome da rua, avenida, etc."
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Número
                  </label>
                  <input
                    type="text"
                    value={addressData.numero}
                    onChange={(e) => setAddressData(prev => ({ ...prev, numero: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="123"
                  />
                </div>

                <div className="space-y-2 md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Complemento
                  </label>
                  <input
                    type="text"
                    value={addressData.complemento}
                    onChange={(e) => setAddressData(prev => ({ ...prev, complemento: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Apartamento, bloco, etc. (opcional)"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Conteúdo da Aba - Redes Sociais */}
          {activeTab === 'lead' && showExtendedFields && (
            <div className="space-y-6">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                Redes Sociais
              </h3>

              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Instagram
                  </label>
                  <input
                    type="text"
                    value={socialData.instagram}
                    onChange={(e) => setSocialData(prev => ({ ...prev, instagram: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="usuario (sem @)"
                  />
                  {socialData.instagram && (
                    <p className="text-xs text-gray-500">
                      Link: {formatInstagram(socialData.instagram)}
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    LinkedIn
                  </label>
                  <input
                    type="text"
                    value={socialData.linkedin}
                    onChange={(e) => setSocialData(prev => ({ ...prev, linkedin: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="usuario"
                  />
                  {socialData.linkedin && (
                    <p className="text-xs text-gray-500">
                      Link: {formatLinkedIn(socialData.linkedin)}
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    TikTok
                  </label>
                  <input
                    type="text"
                    value={socialData.tiktok}
                    onChange={(e) => setSocialData(prev => ({ ...prev, tiktok: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="usuario (sem @)"
                  />
                  {socialData.tiktok && (
                    <p className="text-xs text-gray-500">
                      Usuário: {formatTikTok(socialData.tiktok)}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Conteúdo da Aba - Anúncios */}
          {activeTab === 'lead' && showExtendedFields && (
            <div className="space-y-6">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                Dados de Anúncios
              </h3>

              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Campanha
                  </label>
                  <input
                    type="text"
                    value={adData.campanha}
                    onChange={(e) => setAdData(prev => ({ ...prev, campanha: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome da campanha publicitária"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Conjunto de Anúncio
                  </label>
                  <input
                    type="text"
                    value={adData.conjunto_anuncio}
                    onChange={(e) => setAdData(prev => ({ ...prev, conjunto_anuncio: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome do conjunto de anúncio"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-medium text-gray-700">
                    Anúncio
                  </label>
                  <input
                    type="text"
                    value={adData.anuncio}
                    onChange={(e) => setAdData(prev => ({ ...prev, anuncio: e.target.value }))}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all duration-200 text-gray-900 placeholder-gray-400 hover:border-gray-400"
                    placeholder="Nome específico do anúncio"
                  />
                </div>
              </div>

              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                <h4 className="text-sm font-medium text-blue-900 mb-2">
                  💡 Informação sobre Anúncios
                </h4>
                <p className="text-sm text-blue-700">
                  Estes campos ajudam a rastrear a origem do lead através de campanhas publicitárias. 
                  Útil para análise de ROI e otimização de investimentos em marketing digital.
                </p>
              </div>
            </div>
          )}

          {/* Conteúdo da Aba - Histórico de Entradas */}
          {activeTab === 'entries' && activeLead?.id && company?.id && (
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2">
                Histórico de Entradas
              </h3>
              <p className="text-sm text-gray-500">
                Linha do tempo de visitas na LP e entradas no CRM (mais recente primeiro).
              </p>
              <LeadEntriesSection leadId={activeLead.id} companyId={company.id} />
            </div>
          )}

          {/* Conteúdo da Aba - Nuvemshop */}
          {activeTab === 'nuvemshop' && activeLead?.id && company?.id && canViewNuvemshopData && (
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-900 border-b border-gray-200 pb-2 flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-indigo-500" />
                Nuvemshop
              </h3>
              <NuvemshopLeadTab
                leadId={String(activeLead.id)}
                companyId={company.id}
              />
            </div>
          )}

          {activeTab === 'meta' && activeLead?.id && company?.id && (
            <LeadMetaConsentSection
              companyId={company.id}
              leadId={activeLead.id}
              phone={activeLead.phone || null}
            />
          )}


          </div>

          <div className="flex items-center justify-end space-x-3 px-6 py-4 border-t border-gray-200 bg-white flex-shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
            >
              Cancelar
            </button>
            {showSaveButton && (
              <button
                type="submit"
                disabled={loading}
                className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {loading ? 'Salvando...' : 'Salvar Lead'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>

    {/* ── Popup de Lead Duplicado ──────────────────────────────────────── */}
    {duplicateAlert && (
      <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[60] p-4">
        <div className="bg-white rounded-xl shadow-2xl w-full max-w-md">

          {/* Cabeçalho */}
          <div className={`px-6 py-5 rounded-t-xl border-b ${
            duplicateAlert.type === 'restricted'
              ? 'bg-red-50 border-red-200'
              : 'bg-amber-50 border-amber-200'
          }`}>
            <div className="flex items-center gap-3">
              {duplicateAlert.type === 'restricted'
                ? <AlertCircle className="w-6 h-6 text-red-500 flex-shrink-0" />
                : <AlertTriangle className="w-6 h-6 text-amber-500 flex-shrink-0" />
              }
              <h3 className={`text-base font-semibold ${
                duplicateAlert.type === 'restricted' ? 'text-red-800' : 'text-amber-800'
              }`}>
                Lead já cadastrado
              </h3>
            </div>
          </div>

          {/* Corpo */}
          <div className="px-6 py-5 space-y-4">
            <p className="text-sm text-gray-700">
              Já existe um lead com este{' '}
              <strong>{duplicateAlert.matchedBy === 'phone' ? 'telefone' : 'e-mail'}</strong>{' '}
              na sua base:
            </p>

            <div className="bg-gray-50 rounded-lg border border-gray-200 px-4 py-3 space-y-1.5">
              <p className="text-sm font-semibold text-gray-900">{duplicateAlert.existingLead.name}</p>
              {duplicateAlert.existingLead.phone && (
                <p className="text-xs text-gray-500 flex items-center gap-1.5">
                  <Phone className="w-3 h-3 flex-shrink-0" />
                  {duplicateAlert.existingLead.phone}
                </p>
              )}
              {duplicateAlert.existingLead.email && (
                <p className="text-xs text-gray-500 flex items-center gap-1.5">
                  <Mail className="w-3 h-3 flex-shrink-0" />
                  {duplicateAlert.existingLead.email}
                </p>
              )}
              <p className="text-xs text-gray-500 flex items-center gap-1.5 pt-0.5">
                <User className="w-3 h-3 flex-shrink-0" />
                {duplicateAlert.responsibleName
                  ? <><strong>Responsável:</strong>&nbsp;{duplicateAlert.responsibleName}</>
                  : 'Sem responsável definido'
                }
              </p>
            </div>

            {duplicateAlert.type === 'restricted' ? (
              <p className="text-sm text-red-600">
                Você não tem acesso a este lead. Entre em contato com o administrador para solicitar a atribuição.
              </p>
            ) : (
              <p className="text-sm text-gray-600">
                Deseja abrir o cadastro existente para edição?
              </p>
            )}
          </div>

          {/* Rodapé */}
          <div className={`px-6 py-4 rounded-b-xl border-t flex justify-end gap-2 ${
            duplicateAlert.type === 'restricted'
              ? 'border-red-100 bg-red-50'
              : 'border-amber-100 bg-amber-50'
          }`}>
            {duplicateAlert.type === 'unrestricted' && (
              <button
                type="button"
                onClick={handleEditDuplicate}
                disabled={loading}
                className="px-4 py-2 text-sm font-medium bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition-colors disabled:opacity-50"
              >
                {loading ? 'Carregando...' : 'Sim, abrir para edição'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setDuplicateAlert(null)}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${
                duplicateAlert.type === 'restricted'
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-white text-gray-700 border border-gray-300 hover:bg-gray-50'
              }`}
            >
              {duplicateAlert.type === 'restricted' ? 'Entendi' : 'Não, cancelar'}
            </button>
          </div>

        </div>
      </div>
    )}
    </>
  );
};
