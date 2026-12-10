// Webhook Uazapi - BASEADO 100% NO WEBHOOK ANTIGO FUNCIONAL
// Endpoint: /api/webhook/uazapi/[company_id]
// CÓPIA EXATA DO uazapi-webhook-final.js + PROCESSAMENTO ROBUSTO DE MÍDIA

import { resolveInboundSenderName } from '../../lib/webhook/contactNameResolver.js';
import { dispatchLeadCreatedTrigger }    from '../../lib/automation/dispatchLeadCreatedTrigger.js';
import { scheduleAdvancedWebhooks }       from '../../lib/webhook/triggerAdvancedWebhooks.js';
import { dispatchMessageReceivedTrigger } from '../../lib/automation/dispatchMessageReceivedTrigger.js';
import { getSupabaseAdmin } from '../../lib/automation/supabaseAdmin.js';
import { gatePilotWebhook, observationLogFields, observeWebhookToken } from '../../lib/uazapi/webhookTokenAuth.js';
import { handleLeadReentry } from '../../lib/leads/handleLeadReentry.js';
import { brMobilePhoneLookupValues } from '../../lib/phone/canonicalizeBrMobile.js';
import {
  classifyKnownWebhookError,
  logWebhook,
  normalizeDirection,
  normalizeEventType,
  runWithWebhookContext,
  silenceWebhookLog,
  webhookElapsedMs,
} from '../../lib/webhook/safeLog.js';

function requireAdmin() {
  try {
    return getSupabaseAdmin();
  } catch (error) {
    logWebhook('error', {
      stage: 'rpc',
      result: 'error',
      errorCategory: 'admin_client_unavailable',
    });
    throw error;
  }
}

function categoryForHandlerResult(error) {
  if (typeof error === 'string' && error.startsWith('Instância não encontrada:')) {
    return 'instance_not_found';
  }
  if (typeof error === 'string' && error.startsWith('[supabaseAdmin] Variáveis ausentes:')) {
    return 'admin_client_unavailable';
  }
  return classifyKnownWebhookError(error);
}

export default function handler(req, res) {
  return runWithWebhookContext(() => handleWebhook(req, res));
}

async function handleWebhook(req, res) {
  logWebhook('info', {
    stage: 'request',
    eventType: normalizeEventType(req.body?.EventType),
  });

  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  
  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }
  
  if (req.method !== 'POST') {
    logWebhook('warn', {
      stage: 'request',
      result: 'error',
      errorCategory: 'invalid_request',
      httpStatus: 405,
      durationMs: webhookElapsedMs(),
    });
    res.status(405).json({ success: false, error: 'Use POST' });
    return;
  }
  
  try {
    const result = await processMessage(req.body, req.query?.company_id ?? null);
    
    if (result.success) {
      logWebhook('info', {
        stage: 'handler',
        result: 'success',
        httpStatus: 200,
        durationMs: webhookElapsedMs(),
        deduplicated: result.reason === 'duplicate_message',
      });
      res.status(200).json({ 
        success: true, 
        message_id: result.message_id,
        message: 'WEBHOOK ATUALIZADO - CACHE INVALIDADO!',
        timestamp: new Date().toISOString(),
        version: 'v2.0-cache-bust'
      });
    } else {
      const httpStatus = result.status === 401 ? 401 : 200;
      logWebhook('warn', {
        stage: 'handler',
        result: 'filtered',
        errorCategory: categoryForHandlerResult(result.error),
        httpStatus,
        durationMs: webhookElapsedMs(),
      });
      res.status(httpStatus).json({ success: false, error: result.error });
    }
    
  } catch (error) {
    logWebhook('error', {
      stage: 'handler',
      result: 'error',
      errorCategory: categoryForHandlerResult(error?.message),
      httpStatus: 200,
      durationMs: webhookElapsedMs(),
    });
    res.status(200).json({ success: false, error: error.message });
  }
}

// =====================================================
// EXTRAÇÃO DE REPLY ID DO PAYLOAD UAZAPI
// =====================================================
function extractReplyId(message) {
  try {
    if (!message || typeof message !== 'object') return null;

    const candidates = [
      message?.contextInfo?.quotedMessage?.key?.id,
      message?.contextInfo?.stanzaId,
      message?.quotedMsgId,
      message?.quoted?.id,
      message?.referencedMessageId,
    ];

    for (const candidate of candidates) {
      if (candidate && typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
    return null;
  } catch {
    return null;
  }
}

// =====================================================
// HELPERS — VALIDAÇÃO E RESOLUÇÃO DE NOME DE CONTATO
// =====================================================

/** true se a string contém ao menos uma letra Unicode */
function isValidName(str) {
  return /\p{L}/u.test((str || '').trim());
}

/**
 * true se o nome é um placeholder gerado pelo sistema.
 * Rejeita: ".", "", "Lead WhatsApp", "Contato 5582996..."
 */
function isPlaceholderName(name) {
  if (!name) return true;
  const t = name.trim();
  return (
    t === '.' ||
    t === 'Lead WhatsApp' ||
    /^Contato \d+$/.test(t) ||
    /^\d+$/.test(t) ||
    t.length === 0
  );
}

/**
 * Consulta a API uazapi para obter o nome do contato.
 * Chamada aguardada, timeout 2s — falha nunca impede o processamento.
 * Diagnóstico: apenas estrutura e booleanos, sem nome/telefone/token nos logs.
 */
async function fetchContactNameFromUazapi({ token, instanceName, phoneNumber }) {
  if (!token || !instanceName || !phoneNumber) return null;

  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 2000);

  try {
    const res = await fetch(
      `https://api.uazapi.com/chat/GetNameAndImageURL/${instanceName}`,
      {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', apikey: token },
        body:    JSON.stringify({ phone: phoneNumber }),
        signal:  controller.signal,
      }
    );

    if (!res.ok) {
      silenceWebhookLog('[fetchContactName] HTTP', res.status);
      return null;
    }

    const data = await res.json();

    // Diagnóstico de estrutura — remover após validação em dev com contato conhecido
    silenceWebhookLog('[fetchContactName] campos em data.data:', Object.keys(data?.data || {}));

    const candidate = data?.data?.name ?? data?.name ?? null;

    if (!isValidName(candidate) || isPlaceholderName(candidate)) return null;
    return candidate.trim();

  } catch (err) {
    const reason = err.name === 'AbortError' ? 'timeout_2s' : err.message;
    silenceWebhookLog('[fetchContactName] falhou:', reason);
    return null;
  } finally {
    clearTimeout(tid);
  }
}

async function processMessage(payload, routeCompanyId = null) {
  try {
    const { createClient } = await import('../../lib/supabaseClient.js');
    
    if (!process.env.VITE_SUPABASE_URL || !process.env.VITE_SUPABASE_ANON_KEY) {
      throw new Error('Missing Supabase environment variables');
    }
    const supabase = createClient(
      process.env.VITE_SUPABASE_URL,
      process.env.VITE_SUPABASE_ANON_KEY,
      {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { headers: { 'cache-control': 'no-cache' } }
      }
    );
    
    silenceWebhookLog('🔑 SUPABASE CONECTADO - WEBHOOK NOVO BASEADO NO ANTIGO');
    
    // Validações
    if (payload.EventType !== 'messages') {
      return { success: false, error: 'Event type inválido' };
    }
    
    if (!payload.message) {
      return { success: false, error: 'Mensagem não encontrada' };
    }

    const findInstance = async (instanceName) => {
      const { data, error } = await supabase.rpc('get_instance_for_webhook', {
        p_provider_instance_id: instanceName,
      });
      if (error || data?.found !== true) return null;
      return { id: data.instance_id, company_id: data.company_id };
    };
    const readToken = async (found) => {
      const { data, error } = await requireAdmin()
        .from('whatsapp_life_instances')
        .select('provider_token')
        .eq('id', found.id)
        .eq('company_id', found.company_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (error || typeof data?.provider_token !== 'string') return '';
      return data.provider_token;
    };
    const pilotGate = await gatePilotWebhook({
      payload,
      routeCompanyId,
      findInstance,
      readToken,
    });
    if (!pilotGate.proceed) {
      logWebhook('warn', {
        stage: 'request',
        result: 'error',
        errorCategory: 'invalid_request',
        httpStatus: 401,
      });
      return { success: false, error: 'unauthorized', status: 401 };
    }
    try {
      const observation = await observeWebhookToken({ payload, findInstance, readToken });
      const fields = observationLogFields(observation);
      if (fields) logWebhook('info', fields);
    } catch {
      // Falha da observação não altera a resposta nem interrompe o recebimento.
    }
    
    const message = payload.message;

    // =====================================================
    // Direção / origem da mensagem (espelho do WhatsApp)
    // =====================================================

    const isFromMe = !!message.fromMe;
    const isFromApi = !!message.wasSentByApi;
    const isDeviceSent = !!message.deviceSent;

    // Manter comportamento de ignorar grupos
    if (message.isGroup) {
      return { success: false, error: 'Mensagem de grupo filtrada' };
    }

    let direction = 'inbound';
    let source = 'device';

    // Cliente -> empresa (mensagem recebida)
    if (!isFromMe && !isFromApi) {
      direction = 'inbound';
      source = 'device';
    }
    // Empresa -> cliente (enviado pelo painel / API)
    else if (isFromMe && isFromApi && !isDeviceSent) {
      direction = 'outbound';
      source = 'panel';
    }
    // Empresa -> cliente (enviado do celular / WhatsApp Web)
    else if (isFromMe && isDeviceSent) {
      direction = 'outbound';
      source = 'device';
    }
    // Fallback seguro para outros casos fromMe
    else if (isFromMe) {
      direction = 'outbound';
      source = 'device';
    }

    const rawMessageType = (message.messageType || '').toLowerCase();
    const rawType = (message.type || '').toLowerCase();
    const rawMediaType = (message.mediaType || '').toLowerCase();

    // LOGS DETALHADOS DA DETECÇÃO DE MÍDIA
    silenceWebhookLog('🔍 ANÁLISE DETALHADA DA DETECÇÃO:');
    silenceWebhookLog('📊 VARIÁVEIS BÁSICAS:', {
      rawType: rawType,
      rawMediaType: rawMediaType,
      rawMessageType: rawMessageType
    });

    const isTextMessage =
      rawMessageType === 'conversation' ||
      rawMessageType === 'extendedtextmessage';

    // DETECÇÃO ROBUSTA DE MÍDIA - MÚLTIPLOS FORMATOS
    const condition1 = (rawType === 'media' && !!rawMediaType);
    const condition2 = (rawMessageType.includes('message') && rawMessageType !== 'conversation' && rawMessageType !== 'extendedtextmessage');
    const condition3 = (message.content && typeof message.content === 'object' && (message.content.URL || message.content.url));
    
    silenceWebhookLog('🎯 CONDIÇÕES DE DETECÇÃO:', {
      'condition1 (rawType === media && rawMediaType)': condition1,
      'condition2 (messageType includes message)': condition2,
      'condition3 (message.content object with URL)': condition3
    });
    
    const isMediaMessage = condition1 || condition2 || condition3;
    
    silenceWebhookLog('🎯 RESULTADO DETECÇÃO:', { isTextMessage, isMediaMessage });

    if (!isTextMessage && !isMediaMessage) {
      return { success: false, error: 'Tipo não suportado' };
    }
    
    // Extrair dados
    // Para inbound, priorizar sender_pn (número de quem está falando com a empresa)
    // Para outbound (painel/celular), priorizar chatid/wa_chatid/phone (número do lead)
    let rawPhone;

    if (direction === 'outbound') {
      // Outbound: usar sempre o número do chat/contato (lead), nunca o número do owner/sender
      rawPhone =
        message.chatid ||
        payload.chat?.wa_chatid ||
        payload.chat?.phone ||
        message.sender_pn ||
        message.sender;
    } else {
      // Inbound: manter comportamento atual, priorizando quem enviou a mensagem
      rawPhone =
        message.sender_pn ||
        message.chatid ||
        payload.chat?.wa_chatid ||
        payload.chat?.phone ||
        message.sender;
    }

    // Remover qualquer sufixo @... (ex: 5511992195126@s.whatsapp.net)
    // e caracteres não numéricos (ex: +55 11 99219-5126)
    const phoneNumber = rawPhone
      .replace(/@.*$/, '')
      .replace(/\D/g, '');

    // Nome temporário — valida cada fonte antes de aceitar
    const tempSenderName =
      (isValidName(message.senderName)   && !isPlaceholderName(message.senderName)   ? message.senderName   : null) ||
      (isValidName(payload.chat?.name)   && !isPlaceholderName(payload.chat?.name)   ? payload.chat?.name   : null) ||
      null;

    let messageText = message.text || '';
    let mediaUrl = null;

    if (!messageText && typeof message.content === 'string') {
      messageText = message.content;
    }

    // 🎬 PROCESSAMENTO DE MÍDIA ANTES DO RPC - CORREÇÃO CRÍTICA
    let finalMediaUrl = null;
    // Tamanho da mídia em bytes — populado durante o processamento S3 ou via payload
    let detectedMediaFileSizeBytes = null;
    
    if (isMediaMessage) {
      silenceWebhookLog('🎥 PROCESSAMENTO DE MÍDIA INICIADO:', { rawMessageType, rawType, rawMediaType });
      
      const originalUrl = (message.content && typeof message.content === 'object' && (message.content.URL || message.content.url)) || null;
      
      silenceWebhookLog('🔗 URL DE MÍDIA ENCONTRADA:', originalUrl ? originalUrl.substring(0, 100) + '...' : 'NENHUMA URL');
      
      if (originalUrl) {
        silenceWebhookLog('🎬 PROCESSANDO MÍDIA ANTES DO RPC:', { mediaUrl: originalUrl.substring(0, 80) + '...' });
        
        // MIGRAÇÃO PARA AWS S3 - MESMO PADRÃO DO ENVIO
        if (message && message.id && originalUrl.includes('whatsapp.net')) {
          try {
            silenceWebhookLog('🔓 DESCRIPTOGRAFANDO URL VIA UAZAPI:', message.id);
            const uazapiResponse = await fetch('https://lovoo.uazapi.com/message/download', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: message.id })
            });
            
            if (uazapiResponse.ok) {
              const uazapiData = await uazapiResponse.json();
              if (uazapiData.fileURL) {
                silenceWebhookLog('✅ URL DESCRIPTOGRAFADA OBTIDA VIA UAZAPI');
                
                // MIGRAÇÃO AWS S3: Download e upload para S3
                silenceWebhookLog('🚀 AWS S3: Fazendo download da mídia descriptografada...');
                const mediaResponse = await fetch(uazapiData.fileURL);
                if (mediaResponse.ok) {
                  const mediaBuffer = Buffer.from(await mediaResponse.arrayBuffer());
                  detectedMediaFileSizeBytes = mediaBuffer.length;
                  silenceWebhookLog('📦 AWS S3: Mídia baixada, tamanho:', mediaBuffer.length, 'bytes');
                  
                  // Detectar formato e gerar nome do arquivo
                  const { S3Storage } = await import('../../../src/services/aws/s3Storage');
                  const contentType = S3Storage.detectContentType(mediaBuffer, 'media');
                  const extension = contentType.split('/')[1] || 'bin';
                  const fileName = `whatsapp_${Date.now()}_${message.id.substring(0, 8)}.${extension}`;
                  
                  silenceWebhookLog('🔬 AWS S3: Formato detectado:', { contentType, extension, fileName });
                  
                  // Upload para AWS S3
                  silenceWebhookLog('☁️ AWS S3: Fazendo upload para S3...');
                  const s3Result = await S3Storage.uploadToS3({
                    companyId: company.id,
                    buffer: mediaBuffer,
                    originalFileName: fileName,
                    contentType: contentType,
                    source: 'whatsapp',
                    messageId: message.id
                  });
                  
                  if (s3Result.success) {
                    silenceWebhookLog('✅ AWS S3: Upload concluído com sucesso!');
                    
                    // Gerar signed URL permanente
                    silenceWebhookLog('🔗 AWS S3: Gerando signed URL...');
                    const signedUrlResult = await S3Storage.generateSignedUrl(
                      company.id, 
                      s3Result.data.s3Key,
                      { expiresIn: 86400 } // 24 horas
                    );
                    
                    if (signedUrlResult.success) {
                      finalMediaUrl = signedUrlResult.data;
                      silenceWebhookLog('🎯 AWS S3: URL permanente gerada:', finalMediaUrl.substring(0, 100) + '...');
                    } else {
                      silenceWebhookLog('❌ AWS S3: Erro ao gerar signed URL:', signedUrlResult.error);
                      finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
                    }
                  } else {
                    silenceWebhookLog('❌ AWS S3: Erro no upload:', s3Result.error);
                    finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
                  }
                } else {
                  silenceWebhookLog('❌ AWS S3: Erro ao baixar mídia descriptografada');
                  finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
                }
              } else {
                silenceWebhookLog('⚠️ UAZAPI NÃO RETORNOU fileURL - usando fallback Supabase');
                finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
              }
            } else {
              silenceWebhookLog('⚠️ ERRO NA DESCRIPTOGRAFIA UAZAPI - usando fallback Supabase');
              finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
            }
          } catch (decryptError) {
            silenceWebhookLog('❌ ERRO NA DESCRIPTOGRAFIA/AWS S3:', decryptError);
            silenceWebhookLog('🔄 FALLBACK: usando processamento Supabase');
            finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
          }
        } else {
          silenceWebhookLog('🚀 USANDO FALLBACK SUPABASE STORAGE...');
          finalMediaUrl = await processMediaMessageRobust(message, supabase, originalUrl, rawMediaType);
        }
        
        silenceWebhookLog('✅ MÍDIA PROCESSADA - URL FINAL:', finalMediaUrl ? 'SUCESSO' : 'FALHOU');
      } else {
        silenceWebhookLog('❌ NENHUMA URL DE MÍDIA ENCONTRADA');
        finalMediaUrl = null;
      }
    } else {
      silenceWebhookLog('⚠️ MENSAGEM NÃO É MÍDIA - PULANDO PROCESSAMENTO');
    }
    
    // Usar URL processada para o RPC
    mediaUrl = finalMediaUrl;
    const messageId = message.id;
    const replyToId = extractReplyId(message);
    // Log de diagnóstico de reply — sanitizado (sem conteúdo da mensagem)
    silenceWebhookLog('[WEBHOOK][REPLY-DIAG] campos candidatos presentes:', {
      quotedMsgId:           message.quotedMsgId             ? 'present' : 'absent',
      contextInfoStanzaId:   message.contextInfo?.stanzaId   ? 'present' : 'absent',
      contextInfoQuotedId:   message.contextInfo?.quotedMessage?.key?.id ? 'present' : 'absent',
      quotedId:              message.quoted?.id              ? 'present' : 'absent',
      referencedMessageId:   message.referencedMessageId     ? 'present' : 'absent',
      resolved:              replyToId ? 'yes' : 'none',
    });
    const timestamp = message.messageTimestamp;
    const instanceName = payload.instanceName;
    
    silenceWebhookLog('📞 DADOS:', { phoneNumber, tempSenderName, instanceName });
    
    // Buscar instância via RPC segura
    const { data: instanceData, error: instanceError } = await supabase.rpc(
      'get_instance_for_webhook',
      { p_provider_instance_id: instanceName }
    );

    if (instanceError || instanceData?.found !== true) {
      logWebhook('warn', {
        stage: 'instance_lookup',
        result: 'error',
        errorCategory: 'instance_not_found',
      });
      return { success: false, error: 'Instância não encontrada: ' + instanceName };
    }

    const instance = {
      id: instanceData.instance_id,
      company_id: instanceData.company_id,
      companies: {
        id: instanceData.company_id,
        name: instanceData.company_name
      }
    };

    const company = instance.companies;
    silenceWebhookLog('🏢 EMPRESA:', company.name);
    
    // [IDEMPOTÊNCIA] Early-exit antes de RPC, lead creation e automações
    // OBS: media processing já ocorreu antes deste ponto neste arquivo
    if (messageId && company?.id) {
      try {
        const supabaseAdmin = requireAdmin()

        const { data: existingMsg } = await supabaseAdmin
          .from('chat_messages')
          .select('id')
          .eq('company_id', company.id)
          .eq('uazapi_message_id', messageId)
          .maybeSingle()

        if (existingMsg) {
          logWebhook('info', {
            stage: 'rpc',
            result: 'success',
            direction: normalizeDirection(direction),
            deduplicated: true,
          });

          return { success: true, skipped: true, reason: 'duplicate_message' }
        }
      } catch (err) {
        silenceWebhookLog('[WEBHOOK][IDEMPOTENCY] Erro no check — seguindo fluxo normal:', err)
      }
    }

    // =====================================================
    // BUSCAR NOME DO LEAD NO CADASTRO (FONTE DA VERDADE)
    // =====================================================
    // Agora que temos company, buscar nome correto do lead
    const phoneLookup = brMobilePhoneLookupValues(phoneNumber);
    let existingLead = null;
    if (phoneLookup.length > 0) {
      const { data } = await supabase
        .from('leads')
        .select('name')
        .eq('company_id', company.id)
        .is('deleted_at', null)
        .in('phone_normalized', phoneLookup)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(1)
        .maybeSingle();
      existingLead = data;
    }

    // Resolução final: lead, contato, conversa, payload e, por último, o provedor.
    let storedContactName = null;
    let storedConversationName = null;
    if (phoneLookup.length > 0 && company?.id) {
      const { data: contactRow, error: contactNameError } = await supabase
        .from('chat_contacts')
        .select('name')
        .eq('company_id', company.id)
        .in('phone_number', phoneLookup)
        .limit(1)
        .maybeSingle();
      if (!contactNameError) storedContactName = contactRow?.name ?? null;

      if (instance?.id) {
        const { data: conversationRow, error: conversationNameError } = await supabase
          .from('chat_conversations')
          .select('contact_name')
          .eq('company_id', company.id)
          .eq('instance_id', instance.id)
          .in('contact_phone', phoneLookup)
          .limit(1)
          .maybeSingle();
        if (!conversationNameError) storedConversationName = conversationRow?.contact_name ?? null;
      }
    }

    let resolvedName = resolveInboundSenderName({
      leadName: existingLead?.name,
      contactName: storedContactName,
      conversationName: storedConversationName,
      payloadName: tempSenderName,
    });

    if (!resolvedName.name) {
      const apiName = await fetchContactNameFromUazapi({
        token:        payload.token,
        instanceName,
        phoneNumber,
      });
      resolvedName = resolveInboundSenderName({ providerName: apiName });
    }

    const senderName = resolvedName.name;

    silenceWebhookLog('[webhook] nome resolvido:', {
      origem:        resolvedName.origin,
      ehPlaceholder: isPlaceholderName(senderName),
    });
    
    // USAR FUNÇÃO SECURITY DEFINER PARA PROCESSAR MENSAGEM COMPLETA
    silenceWebhookLog('🔄 USANDO FUNÇÃO SECURITY DEFINER PARA PROCESSAMENTO SEGURO');
    silenceWebhookLog('📎 MÍDIA URL FINAL PARA RPC:', mediaUrl ? mediaUrl.substring(0, 100) + '...' : 'NULL');

    // #endregion
    
    const { data: webhookResult, error: webhookError } = await requireAdmin()
      .rpc('process_webhook_message_safe', {
        p_company_id:                 company.id,
        p_instance_id:                instance.id,
        p_phone_number:               phoneNumber,
        p_sender_name:                senderName,
        p_content:                    messageText,
        p_message_type:               isMediaMessage ? (rawMediaType || 'document') : 'text',
        p_media_url:                  mediaUrl,
        p_direction:                  direction,
        p_uazapi_message_id:          messageId,
        p_profile_picture_url:        payload.chat?.imagePreview || null,
        p_reply_to_uazapi_message_id: replyToId || null,
      });
    
    if (webhookError) {
      logWebhook('error', {
        stage: 'rpc',
        result: 'error',
        errorCategory: 'rpc_failure',
        direction: normalizeDirection(direction),
        hasMedia: Boolean(isMediaMessage),
        messageCategory: isMediaMessage ? 'media' : 'text',
      });
      return { success: false, error: webhookError.message };
    }
    
    if (!webhookResult || !webhookResult.success) {
      logWebhook('warn', {
        stage: 'rpc',
        result: 'error',
        errorCategory: webhookResult?.error === 'invalid_request' ? 'invalid_request' : 'rpc_failure',
        direction: normalizeDirection(direction),
        hasMedia: Boolean(isMediaMessage),
        messageCategory: isMediaMessage ? 'media' : 'text',
      });
      return { success: false, error: webhookResult?.error || 'Erro desconhecido na função segura' };
    }
    
    logWebhook('info', {
      stage: 'rpc',
      result: 'success',
      direction: normalizeDirection(direction),
      hasMedia: Boolean(isMediaMessage),
      messageCategory: isMediaMessage ? 'media' : 'text',
      deduplicated: false,
    });
    
    const contactId = webhookResult.contact_id;
    const conversationId = webhookResult.conversation_id;
    const savedMessageId = webhookResult.message_id;
    const isNewContact = webhookResult?.lead_created || false;

    // Contabilizar tamanho de mídia inbound para cálculo de storage da empresa.
    // Fire-and-forget: NUNCA bloqueia, NUNCA lança exceção, NUNCA impacta performance.
    // Prioridade: tamanho real do buffer S3 > fileLength do payload UAZAPI.
    if (savedMessageId && isMediaMessage) {
      const fileSizeBytes = detectedMediaFileSizeBytes
        ?? (message.content?.fileLength ? parseInt(message.content.fileLength, 10) : null)
        ?? (message.content?.fileLenght ? parseInt(message.content.fileLenght, 10) : null) // typo UAZAPI
      if (fileSizeBytes && !isNaN(fileSizeBytes) && fileSizeBytes > 0) {
        supabase
          .from('chat_messages')
          .update({ media_file_size: fileSizeBytes })
          .eq('id', savedMessageId)
          .then(({ error: updateErr }) => {
            if (updateErr) {
              silenceWebhookLog('[WEBHOOK] Falha ao registrar media_file_size (non-fatal):', updateErr.message)
            }
          })
          .catch(() => {}) // erros silenciados — contabilização é best-effort
      }
    }

    // =====================================================
    // SINCRONIZAÇÃO DE FOTO VIA imagePreview DO PAYLOAD
    // =====================================================
    // Usa a foto que já vem direto no webhook (sem chamada extra à API Uazapi).
    // Executado em fire-and-forget — não bloqueia a resposta 200.
    try {
      const imagePreview = payload.chat?.imagePreview;
      const hasWhatsAppCdnPreview = isWhatsAppCdnPhoto(imagePreview);

      if (hasWhatsAppCdnPreview) {
        silenceWebhookLog('📸 imagePreview detectado — verificando necessidade de sync:', phoneNumber);

        // Throttle: só prossegue se a foto precisar ser atualizada
        shouldSyncPhoto(supabase, company.id, phoneNumber, isNewContact)
          .then(async (needsSync) => {
            if (!needsSync) {
              silenceWebhookLog('📸 Sync ignorado pelo throttle:', phoneNumber);
              return;
            }

            const stableUrl = await downloadAndStoreContactAvatar({
              supabase,
              profileUrl: imagePreview,
              companyId: company.id,
              phoneNumber,
            });

            // Só atualiza banco se obteve URL estável do Storage
            if (!stableUrl) {
              silenceWebhookLog('📸 Download falhou — banco não atualizado:', phoneNumber);
              return;
            }

            const { error: photoUpdateError } = await supabase
              .from('chat_contacts')
              .update({
                profile_picture_url: stableUrl,
                photo_updated_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq('company_id', company.id)
              .eq('phone_number', phoneNumber);

            if (photoUpdateError) {
              silenceWebhookLog('❌ Erro ao atualizar foto do contato:', photoUpdateError.message);
            } else {
              silenceWebhookLog('📸 ✅ Foto salva no Storage permanente:', phoneNumber);
            }
          })
          .catch((syncError) => {
            silenceWebhookLog('❌ Erro no sync de foto (fire-and-forget):', syncError.message);
          });
      } else {
        // Sem imagePreview fresco no payload — verificar se URL atual no banco é CDN e migrar
        // (cobre mensagens de texto sem campo imagePreview no payload Uazapi)
        shouldSyncPhoto(supabase, company.id, phoneNumber, isNewContact)
          .then(async (needsSync) => {
            if (!needsSync) return;

            const { data: contactRow } = await supabase
              .from('chat_contacts')
              .select('profile_picture_url')
              .eq('company_id', company.id)
              .eq('phone_number', phoneNumber)
              .single();

            const existingCdnUrl = contactRow?.profile_picture_url;
            if (!existingCdnUrl || !isWhatsAppCdnPhoto(existingCdnUrl)) {
              silenceWebhookLog('📸 URL no banco não é CDN ou ausente — nada a migrar:', phoneNumber);
              return;
            }

            silenceWebhookLog('📸 URL CDN no banco detectada sem imagePreview — tentando migrar:', phoneNumber);

            const stableUrl = await downloadAndStoreContactAvatar({
              supabase,
              profileUrl: existingCdnUrl,
              companyId: company.id,
              phoneNumber,
            });

            if (!stableUrl) {
              silenceWebhookLog('📸 Download da URL do banco falhou (pode ter expirado):', phoneNumber);
              return;
            }

            const { error: photoUpdateError } = await supabase
              .from('chat_contacts')
              .update({
                profile_picture_url: stableUrl,
                photo_updated_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq('company_id', company.id)
              .eq('phone_number', phoneNumber);

            if (photoUpdateError) {
              silenceWebhookLog('❌ Erro ao atualizar foto (fallback sem imagePreview):', photoUpdateError.message);
            } else {
              silenceWebhookLog('📸 ✅ Foto migrada via URL do banco (sem imagePreview):', phoneNumber);
            }
          })
          .catch((syncError) => {
            silenceWebhookLog('❌ Erro no sync de foto (fallback sem imagePreview):', syncError.message);
          });
      }
    } catch (syncInitError) {
      silenceWebhookLog('❌ ERRO AO INICIAR SYNC DE FOTO:', syncInitError.message);
      // Não interrompe o fluxo principal
    }
    
    silenceWebhookLog('✅ MENSAGEM PROCESSADA VIA FUNÇÃO SEGURA:', savedMessageId);

    // Download automático da mídia inbound via Uazapi (message/download)
    if (isMediaMessage && mediaUrl) {
      try {
        await downloadAndStoreMedia({
          supabase,
          baseUrl: payload.BaseUrl,
          token: payload.token,
          chatMessageId: savedMessageId,
          messageId,
          mediaType: rawMediaType, // Passar tipo de mídia correto
        });
      } catch (mediaError) {
        silenceWebhookLog('⚠️ Erro ao processar mídia inbound (message/download):', mediaError);
        // Não falha o webhook
      }
    }
    
    // 🎯 CRIAR LEAD + OPORTUNIDADE AUTOMATICAMENTE (INBOUND + OUTBOUND DEVICE)
    let leadId = null;
    if (direction === 'inbound' || source === 'device') {
      try {
        silenceWebhookLog('🔍 CRIANDO/VERIFICANDO LEAD VIA create_lead_from_whatsapp_safe...');
        silenceWebhookLog('📍 Empresa:', company.id, '-', company.name, '| Direção:', direction, '| Source:', source);

        // Outbound device usa o nome do chat quando ele é real.
        // Sem nome real, o contrato do lead continua "Lead WhatsApp".
        const outboundName = resolveInboundSenderName({
          payloadName: payload.chat?.name,
        }).name;
        const contactName = source === 'device' && direction === 'outbound'
          ? (outboundName || 'Lead WhatsApp')
          : (senderName || 'Lead WhatsApp');

        // create_lead_from_whatsapp_safe: cria lead + oportunidade + posição no funil padrão
        // Se lead já existe, retorna o existente sem duplicar
        const { data: rpcResult, error: leadError } = await supabase
          .rpc('create_lead_from_whatsapp_safe', {
            p_company_id: company.id,
            p_phone: phoneNumber,
            p_name: contactName
          });

        if (leadError) {
          silenceWebhookLog('⚠️ ERRO AO CRIAR LEAD (create_lead_from_whatsapp_safe):', leadError.message);
          // NÃO FALHA - sistema continua funcionando
        } else if (rpcResult && rpcResult.success) {
          leadId = rpcResult.lead_id;
          const wasCreated = rpcResult.created;
          silenceWebhookLog(wasCreated ? '🆕 NOVO LEAD CRIADO:' : '👤 LEAD JÁ EXISTIA:', leadId);
          if (wasCreated && rpcResult.opportunity_id) {
            silenceWebhookLog('✅ OPORTUNIDADE CRIADA:', rpcResult.opportunity_id);
          }
          // Disparar automação apenas para leads recém-criados (fire-and-forget)
          if (wasCreated && leadId) {
            dispatchLeadCreatedTrigger({ companyId: company.id, leadId, source: 'whatsapp' })
              .catch(err => silenceWebhookLog('[webhook/uazapi] automation trigger failed:', err));
            scheduleAdvancedWebhooks({
              supabase: requireAdmin(),
              companyId: company.id,
              leadId,
              event: 'lead_created',
            });
          }
          // Registrar reentrada quando lead já existia — await garante execução completa
          if (!wasCreated && leadId) {
            const supabaseAdmin = requireAdmin();
            try {
              await handleLeadReentry({
                newLeadId: leadId,
                existingLeadId: leadId,
                companyId: company.id,
                source: 'whatsapp',
                externalEventId: payload?.data?.key?.id || payload?.data?.messageId || null,
                originChannel: 'whatsapp',
                metadata: { phone: phoneNumber, contact_name: contactName },
                supabase: supabaseAdmin,
              });
            } catch (err) {
              silenceWebhookLog('[webhook/uazapi] handleLeadReentry failed:', err);
            }

            // Corrigir nome do lead existente se ainda for placeholder
            // (a RPC create_lead_from_whatsapp_safe não atualiza leads existentes)
            const placeholderVisto = existingLead?.name;
            if (!isPlaceholderName(senderName) && isPlaceholderName(placeholderVisto)) {
              const { data: updated, error: nameUpdateError } = await supabase
                .from('leads')
                .update({ name: senderName, updated_at: new Date().toISOString() })
                .eq('id',         leadId)
                .eq('company_id', company.id)
                .eq('name',       placeholderVisto)   // trava de concorrência
                .select('id');

              if (nameUpdateError) {
                silenceWebhookLog('[webhook] falha ao corrigir nome do lead existente:', nameUpdateError.message);
              } else if (!updated || updated.length === 0) {
                silenceWebhookLog('[webhook] atualização condicional não aplicada');
              } else {
                silenceWebhookLog('[webhook] nome do lead existente corrigido');
              }
            }
          }

          // Vincular lead_id à conversa (apenas se ainda não vinculado)
          if (conversationId && leadId) {
            const { error: linkError } = await supabase
              .from('chat_conversations')
              .update({ lead_id: leadId })
              .eq('id', conversationId)
              .is('lead_id', null);
            if (linkError) {
              silenceWebhookLog('⚠️ ERRO AO VINCULAR LEAD NA CONVERSA:', linkError.message);
            } else {
              silenceWebhookLog('🔗 LEAD VINCULADO À CONVERSA:', conversationId);
            }
          }
        } else {
          silenceWebhookLog('⚠️ RPC RETORNOU ERRO:', rpcResult?.error || 'Erro desconhecido');
        }
      } catch (leadException) {
        silenceWebhookLog('⚠️ EXCEPTION AO PROCESSAR LEAD:', leadException.message);
        // NÃO FALHA - sistema continua funcionando
      }

      // 🔔 CANCELAMENTO AUTOMÁTICO DE MENSAGENS AGENDADAS
      // Quando lead responde, cancelar mensagens agendadas se configurado
      // 🔥 WEBHOOK VERSION: 2026-03-02-17:50 - AUTO-CANCEL ENABLED
      try {
        silenceWebhookLog('🔥 WEBHOOK AUTO-CANCEL VERSION: 2026-03-02-17:50 [company_id]');
        silenceWebhookLog('🔔 VERIFICANDO CANCELAMENTO AUTOMÁTICO DE MENSAGENS AGENDADAS...');
        
        const { data: cancelResult, error: cancelError } = await supabase
          .rpc('auto_cancel_scheduled_messages_on_reply', {
            p_conversation_id: conversationId,
            p_company_id: company.id
          });
        
        if (cancelError) {
          silenceWebhookLog('❌ ERRO NO CANCELAMENTO AUTOMÁTICO:', cancelError);
        } else if (cancelResult && cancelResult.cancelled_count > 0) {
          silenceWebhookLog(`✅ CANCELAMENTO AUTOMÁTICO: ${cancelResult.cancelled_count} mensagem(ns) cancelada(s)`);
          silenceWebhookLog('📋 IDs cancelados:', cancelResult.cancelled_ids);
        } else {
          silenceWebhookLog('ℹ️ CANCELAMENTO AUTOMÁTICO: Nenhuma mensagem para cancelar');
        }
      } catch (cancelError) {
        silenceWebhookLog('❌ EXCEPTION no cancelamento automático:', cancelError);
        // Não falhar o webhook por causa disso - apenas log
      }

      // 🎯 DISPATCH message.received — aciona automações de mensagem recebida
      // Aguardado (await) para garantir que o processFlowAsync complete antes
      // da função Vercel ser encerrada. fail-safe: nunca lança exceção.
      if (conversationId) {
        // #region agent log
        silenceWebhookLog(`[DEBUG-275bca][webhook] dispatch instanceId=${instance.id} leadId=${leadId} conversationId=${conversationId} direction=${direction}`)
        // #endregion
        await dispatchMessageReceivedTrigger({
          companyId:      company.id,
          leadId:         leadId || null,
          conversationId,
          instanceId:     instance.id,
          messageId:      savedMessageId,
          text:           messageText,
        }).catch(err => silenceWebhookLog('[webhook/uazapi/company_id] message.received trigger failed:', err));
      }

      // 🤖 AGENTE DE IA — pipeline de processamento (apenas inbound)
      // Chamado APÓS a automação para que attach_agent já tenha atualizado
      // ai_state antes do ConversationRouter verificar. Isso garante que o agente
      // responda à mesma mensagem que ativou a automação (sem precisar de nova mensagem).
      // fail-safe: nunca quebra o webhook.
      if (direction === 'inbound' && conversationId && savedMessageId) {
        try {
          const appBase      = process.env.APP_URL || 'https://app.lovoocrm.com';
          const agentEventUrl = `${appBase}/api/agents/process-conversation-event`;

          await fetch(agentEventUrl, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({
              event_type:        'conversation.message_received',
              channel:           'whatsapp',
              company_id:        company.id,
              instance_id:       instance.id,
              conversation_id:   conversationId,
              uazapi_message_id: messageId,
              source_type:       'whatsapp_message',
              source_identifier: instanceName,
              message_text:      messageText,
              saved_message_id:  savedMessageId,
              timestamp:         new Date().toISOString(),
            }),
            signal: AbortSignal.timeout(8000),
          }).catch(err => silenceWebhookLog('🤖 [webhook] falha ao emitir evento de conversação:', err.message));

          silenceWebhookLog('🤖 [webhook] evento de conversação emitido:', {
            conversation_id:   conversationId,
            uazapi_message_id: messageId,
            company_id:        company.id,
          });
        } catch (agentEmitError) {
          silenceWebhookLog('🤖 [webhook] EXCEPTION no emitter de conversação:', agentEmitError.message);
        }
      }
    }
    
    return { 
      success: true, 
      message_id: savedMessageId,
      contact_id: contactId,
      conversation_id: conversationId,
      lead_id: leadId
    };
    
  } catch (error) {
    silenceWebhookLog('❌ EXCEPTION:', error);
    return { success: false, error: error.message };
  }
}

// ... (rest of the code remains the same)

async function downloadAndStoreMedia({
  supabase,
  baseUrl,
  token,
  chatMessageId,
  messageId,
}) {
  try {
    silenceWebhookLog(' Solicitando download de mídia via Uazapi /message/download...', { baseUrl, messageId });

    const url = `${baseUrl.replace(/\/$/, '')}/message/download`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        token,
      },
      body: JSON.stringify({
        id: messageId,
        return_base64: false,
        generate_mp3: false,
        return_link: true,
        transcribe: false,
        download_quoted: false,
      }),
    });

    if (!response.ok) {
      logWebhook('error', {
        stage: 'provider',
        result: 'error',
        errorCategory: 'provider_request_failed',
        httpStatus: response.status,
      });
      return;
    }

    const data = await response.json();
    const publicUrl = data.fileURL || data.fileUrl || data.url;
    if (!publicUrl) {
      silenceWebhookLog(' Resposta de /message/download sem fileURL:', data);
      return;
    }

    silenceWebhookLog(' URL de mídia retornada pela Uazapi:', publicUrl);

    const { error: updateError } = await supabase
      .from('chat_messages')
      .update({ media_url: publicUrl })
  } catch (error) {
    silenceWebhookLog('[downloadAndStoreContactAvatar] EXCEPTION:', error);
    return null;
  }
}

// =====================================================
// UTILITÁRIO: NORMALIZAÇÃO DE TELEFONE
// =====================================================
function normalizePhone(phoneNumber) {
  return String(phoneNumber || '').replace(/\D/g, '');
}

// =====================================================
// FUNÇÃO PARA VERIFICAÇÃO INTELIGENTE DE SINCRONIZAÇÃO
// =====================================================
function isWhatsAppCdnPhoto(url) {
  return url && (
    url.includes('pps.whatsapp.net') ||
    url.includes('mmg.whatsapp.net')
  );
}

async function shouldSyncPhoto(supabase, companyId, phoneNumber, isNewContact = false) {
  try {
    silenceWebhookLog('[shouldSyncPhoto] Verificando necessidade de sincronização:', {
      companyId,
      phoneNumber,
      isNewContact
    });

    // 1. CONTATO NOVO: sempre sincronizar
    if (isNewContact) {
      silenceWebhookLog('[shouldSyncPhoto] Contato novo - sincronizar');
      return true;
    }

    // 2. BUSCAR DADOS ATUAIS DO CONTATO (query otimizada)
    const { data: contact, error } = await supabase
      .from('chat_contacts')
      .select('profile_picture_url, updated_at, photo_updated_at')
      .eq('company_id', companyId)
      .eq('phone_number', phoneNumber)
      .single();

    if (error || !contact) {
      silenceWebhookLog('[shouldSyncPhoto] Contato não encontrado ou erro na query - sincronizar por segurança');
      return true;
    }

    const currentUrl = contact.profile_picture_url;

    // 3. SEM FOTO: sincronizar para tentar obter
    if (!currentUrl) {
      silenceWebhookLog('[shouldSyncPhoto] Sem foto - sincronizar');
      return true;
    }

    // 4. URL TEMPORÁRIA DO CDN WHATSAPP: migrar para Storage
    if (isWhatsAppCdnPhoto(currentUrl)) {
      silenceWebhookLog('[shouldSyncPhoto] URL temporária do WhatsApp CDN - migrar para Storage');
      return true;
    }

    // A partir daqui a URL já é estável (Storage). Aplicar throttle de 24h.
    const lastUpdate = new Date(contact.photo_updated_at || contact.updated_at);
    const today = new Date().toDateString();
    const lastUpdateDate = lastUpdate.toDateString();

    if (today === lastUpdateDate) {
      silenceWebhookLog('[shouldSyncPhoto] URL estável e já sincronizado hoje (' + lastUpdateDate + ') - pular');
      return false;
    }

    // 5. PRIMEIRA INTERAÇÃO DO DIA COM URL ESTÁVEL: atualizar
    silenceWebhookLog('[shouldSyncPhoto] Primeira interação do dia (última: ' + lastUpdateDate + ') - sincronizar');
    return true;

  } catch (error) {
    silenceWebhookLog('[shouldSyncPhoto] EXCEPTION na verificação:', error);
    return true;
  }
}

// =====================================================
// FUNÇÃO PARA DOWNLOAD E ARMAZENAMENTO NO SUPABASE STORAGE
// =====================================================
// Implementada em: 2025-11-27 - Corrigir sistema de fotos
// Backup criado: uazapi-webhook-final.js.backup-YYYYMMDD-HHMMSS
async function downloadAndStoreContactAvatar({
  supabase,
  profileUrl,
  companyId,
  phoneNumber,
}) {
  try {
    silenceWebhookLog('[downloadAndStoreContactAvatar] Iniciando download da foto:', {
      profileUrl: profileUrl?.substring(0, 80) + '...',
      companyId,
      phoneNumber
    });

    // Validar parâmetros obrigatórios
    if (!profileUrl || !companyId || !phoneNumber) {
      silenceWebhookLog('[downloadAndStoreContactAvatar] Parâmetros insuficientes, abortando');
      return null;
    }

    // 1. Fazer download da imagem da URL temporária
    const response = await fetch(profileUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; LovooCRM/1.0)',
      },
    });

    if (!response.ok) {
      logWebhook('error', {
        stage: 'provider',
        result: 'error',
        errorCategory: 'provider_request_failed',
        httpStatus: response.status,
      });
      return null;
    }

    // 2. Converter para buffer
    const arrayBuffer = await response.arrayBuffer();
    const buffer = new Uint8Array(arrayBuffer);

    silenceWebhookLog('[downloadAndStoreContactAvatar] Download concluído, tamanho:', buffer.length, 'bytes');

    // 3. Definir nome estável do arquivo no Storage
    // Formato: avatars/{companyId}/{phone_normalizado}.jpg
    // upsert:true garante que só existe um arquivo por contato (sem acumulação)
    const cleanPhone = normalizePhone(phoneNumber);
    const fileName = `avatars/${companyId}/${cleanPhone}.jpg`;

    silenceWebhookLog('[downloadAndStoreContactAvatar] Fazendo upload para Storage:', fileName);

    // 4. Upload para Supabase Storage
    const { data: uploadData, error: uploadError } = await supabase.storage
      .from('contact-avatars')
      .upload(fileName, buffer, {
        contentType: 'image/jpeg',
        upsert: true,
      });

    if (uploadError) {
      silenceWebhookLog('[downloadAndStoreContactAvatar] Erro no upload:', uploadError);
      return null;
    }

    silenceWebhookLog('[downloadAndStoreContactAvatar] Upload concluído:', uploadData?.path);

    // 5. Obter URL pública estável
    const { data: { publicUrl } } = supabase.storage
      .from('contact-avatars')
      .getPublicUrl(fileName);

    silenceWebhookLog('[downloadAndStoreContactAvatar] URL estável gerada:', publicUrl?.substring(0, 80) + '...');

    return publicUrl;

  } catch (error) {
    silenceWebhookLog('❌ [downloadAndStoreContactAvatar] EXCEPTION COMPLETA:', {
      message: error.message,
      stack: error.stack,
      profileUrl: profileUrl?.substring(0, 80) + '...',
      companyId,
      phoneNumber
    });
    return null;
  }
}

// Sincronizar foto de perfil do contato usando Uazapi v2
async function syncContactProfilePictureFromUazapi({
  supabase,
  baseUrl,
  token,
  instanceName,
  companyId,
  phoneNumber,
}) {
  try {
    silenceWebhookLog('🔍 [syncContactProfilePictureFromUazapi] INICIANDO SINCRONIZAÇÃO');
    silenceWebhookLog('🔍 [syncContactProfilePictureFromUazapi] Parâmetros recebidos:', {
      hasSupabase: !!supabase,
      baseUrl,
      hasToken: !!token,
      tokenLength: token?.length,
      instanceName,
      companyId,
      phoneNumber
    });
    
    if (!token || !instanceName || !companyId || !phoneNumber) {
      silenceWebhookLog('❌ [syncContactProfilePictureFromUazapi] DADOS INSUFICIENTES:', {
        hasToken: !!token,
        hasInstanceName: !!instanceName,
        hasCompanyId: !!companyId,
        hasPhoneNumber: !!phoneNumber
      });
      return;
    }

    // Usar endpoint oficial da Uazapi para buscar nome e imagem do contato
    const url = `https://api.uazapi.com/chat/GetNameAndImageURL/${instanceName}`;

    silenceWebhookLog('📡 [syncContactProfilePictureFromUazapi] Chamando API Uazapi:', {
      url,
      phoneNumber,
      method: 'POST',
      hasApiKey: !!token
    });

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Conforme documentação: usar header apikey
        apikey: token,
      },
      body: JSON.stringify({ phone: phoneNumber }),
    });

    silenceWebhookLog('📡 [syncContactProfilePictureFromUazapi] Resposta HTTP:', {
      status: response.status,
      statusText: response.statusText,
      ok: response.ok
    });

    if (!response.ok) {
      await response.text();
      logWebhook('error', {
        stage: 'provider',
        result: 'error',
        errorCategory: 'provider_request_failed',
        httpStatus: response.status,
      });
      return;
    }

    const data = await response.json();
    silenceWebhookLog('📦 [syncContactProfilePictureFromUazapi] Dados recebidos da API:', {
      success: data?.success,
      hasData: !!data?.data,
      hasProfilePictureUrl: !!data?.data?.profilePictureUrl,
      profilePictureUrl: data?.data?.profilePictureUrl?.substring(0, 100) + '...',
      fullResponse: JSON.stringify(data)
    });
    
    const profileUrl = data?.data?.profilePictureUrl;

    if (!data?.success || !profileUrl) {
      silenceWebhookLog('⚠️ [syncContactProfilePictureFromUazapi] Resposta sem profilePictureUrl:', {
        success: data?.success,
        hasProfileUrl: !!profileUrl,
        dataKeys: Object.keys(data || {}),
        fullData: JSON.stringify(data)
      });
      return;
    }

    silenceWebhookLog('✅ [syncContactProfilePictureFromUazapi] URL de foto obtida da Uazapi:', profileUrl.substring(0, 80) + '...');

    // Baixar avatar da Uazapi e armazenar em Storage proprio para obter URL estavel
    silenceWebhookLog('📥 [syncContactProfilePictureFromUazapi] Iniciando download e armazenamento no Storage...');
    const stableAvatarUrl = await downloadAndStoreContactAvatar({
      supabase,
      profileUrl,
      companyId,
      phoneNumber,
    });

    silenceWebhookLog('📥 [syncContactProfilePictureFromUazapi] Resultado do download/upload:', {
      hasStableUrl: !!stableAvatarUrl,
      stableUrl: stableAvatarUrl?.substring(0, 100) + '...',
      willUseFallback: !stableAvatarUrl
    });

    const finalUrl = stableAvatarUrl || profileUrl;

    silenceWebhookLog('💾 [syncContactProfilePictureFromUazapi] Atualizando banco de dados:', {
      finalUrl: finalUrl.substring(0, 100) + '...',
      isStorageUrl: finalUrl.includes('supabase.co/storage'),
      isWhatsAppUrl: finalUrl.includes('pps.whatsapp.net'),
      companyId,
      phoneNumber
    });

    const { error: updateError } = await supabase
      .from('chat_contacts')
      .update({ profile_picture_url: finalUrl, photo_updated_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('company_id', companyId)
      .eq('phone_number', phoneNumber);

    if (updateError) {
      silenceWebhookLog('❌ [syncContactProfilePictureFromUazapi] ERRO ao atualizar chat_contacts:', {
        error: updateError.message,
        code: updateError.code,
        details: updateError.details,
        hint: updateError.hint
      });
      return;
    }

    silenceWebhookLog('🎉 [syncContactProfilePictureFromUazapi] SUCESSO - Foto sincronizada:', {
      phoneNumber,
      finalUrl: finalUrl.substring(0, 100) + '...',
      isStorageUrl: finalUrl.includes('supabase.co/storage')
    });
  } catch (error) {
    silenceWebhookLog('❌ [syncContactProfilePictureFromUazapi] EXCEPTION COMPLETA:', {
      message: error.message,
      stack: error.stack,
      phoneNumber,
      companyId
    });
  }
}

// =====================================================
// FUNÇÃO ROBUSTA PARA PROCESSAMENTO DE MÍDIA
// =====================================================
// Implementada em: 2025-12-05 - Correção definitiva de vídeos recebidos
// Download automático de URLs externas + Upload para Supabase Storage
async function processMediaMessageRobust(message, supabase, originalUrl, rawMediaType) {
  try {
    silenceWebhookLog('🎥 PROCESSAMENTO ROBUSTO DE MÍDIA:', rawMediaType, originalUrl.substring(0, 80) + '...');
    
    // Download da mídia externa (WhatsApp CDN)
    const response = await fetch(originalUrl);
    if (!response.ok) {
      logWebhook('error', {
        stage: 'provider',
        result: 'error',
        errorCategory: 'provider_request_failed',
        httpStatus: response.status,
      });
      return originalUrl; // Fallback para URL original
    }
    
    const mediaBuffer = await response.arrayBuffer();
    silenceWebhookLog('📦 Mídia baixada, tamanho:', mediaBuffer.byteLength, 'bytes');
    
    // Determinar extensão baseada no tipo de mídia
    const extension = getFileExtensionRobust(rawMediaType);
    const fileName = `${rawMediaType}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}.${extension}`;
    
    silenceWebhookLog('📁 Fazendo upload para Supabase Storage:', fileName);
    
    // Upload para Supabase Storage
    const { data, error } = await supabase.storage
      .from('chat-media')
      .upload(fileName, mediaBuffer, {
        contentType: getContentTypeRobust(rawMediaType)
      });
    
    if (error) {
      silenceWebhookLog('❌ Erro no upload para Supabase:', error);
      return originalUrl; // Fallback para URL original
    }
    
    // Retornar URL pública estável
    const { data: publicUrl } = supabase.storage
      .from('chat-media')
      .getPublicUrl(fileName);
    
    silenceWebhookLog('✅ PROCESSAMENTO CONCLUÍDO - URL INTERNA:', publicUrl.publicUrl.substring(0, 80) + '...');
    return publicUrl.publicUrl;
    
  } catch (error) {
    silenceWebhookLog('❌ EXCEPTION no processamento de mídia:', error);
    return originalUrl; // Fallback para URL original
  }
}

// Função para determinar extensão do arquivo baseada no tipo de mídia
function getFileExtensionRobust(mediaType) {
  const typeMap = {
    'video': 'mp4',
    'image': 'jpg', 
    'audio': 'ogg',
    'ptt': 'ogg',
    'document': 'pdf'
  };
  
  return typeMap[mediaType] || 'bin';
}

// Função para determinar content type baseado no tipo de mídia
function getContentTypeRobust(mediaType) {
  const typeMap = {
    'video': 'video/mp4',
    'image': 'image/jpeg',
    'audio': 'audio/ogg', 
    'ptt': 'audio/ogg',
    'document': 'application/pdf'
  };
  
  return typeMap[mediaType] || 'application/octet-stream';
}
