// =============================================================================
// GET /api/whatsapp/meta/conversations/:conversationId/messages
//
// Retorna as N mensagens mais recentes de uma conversa Meta WhatsApp,
// em ordem cronológica (mais antiga → mais recente).
//
// Query params:
//   company_id      (string, obrigatório)
//   limit           (integer, opcional) — padrão 50, máximo 100
//
// Fluxo de segurança (ordem obrigatória — não alterar):
//   1. Method guard (GET only)
//   2. Extrair e validar company_id, conversationId e limit — sem DB
//   3. getSupabaseAdmin()
//   4. validateMetaCaller() — auth + RBAC + feature flag
//   5. [somente após auth.ok] Lookup de meta_conversations com auth.companyId
//   6. [somente após conversa válida] Query de meta_messages com auth.companyId
//   7. [somente após messages] Resolução batched de assets de mídia (MVP4B.6C)
//      AUDIO AWS inbound/outbound: signed GetObject (TTL 300)
//      IMAGE/VIDEO/DOCUMENT de conversa: signed URL do bucket privado (TTL 300)
//        clientes/{companyId}/meta-outbound/{operationId}/audio.m4a
//      s3_key nunca no DTO
//   8. [somente outbound com wamid] Tracking batched em meta_whatsapp_messages
//      (MVP5.B1.1 — delivery_status; wamid nunca no DTO)
//
// Segurança:
//   - company_id da query identifica o tenant — nunca autoriza acesso diretamente
//   - PROIBIDO consultar meta_conversations antes de auth.ok
//   - Toda query usa auth.companyId (nunca req.query.company_id como filtro DB)
//   - conversation_id e instance_id na query de messages vêm do objeto DB,
//     nunca do caller — impede travessia cross-tenant via IDs injetados
//   - 404 idêntico para: inexistente, outro tenant, archived — sem oracle
//   - SELECT explícito: sem company_id, updated_at, SELECT *
//   - media_asset_id e meta_message_id: selecionados internamente; não expostos no DTO
//   - delivery_status: enriquecido via tracking outbound; inbound e ausência → null
//   - failure_code: inteiro não negativo só quando delivery_status=failed; nunca error_code, texto ou wamid
//   - asset lookup: filtra company_id = auth.companyId (tenant-safe); s3_key nunca exposto
//   - Respostas 500 nunca expõem stack, erro bruto Supabase, PII ou credentials
//   - Zero logging de Authorization, token ou segredos
//
// RBAC:
//   - META_VIEW_ROLES (todos os roles, incluindo seller)
//   - Partner: exige assignment ativo (validado pelo guard)
//   - Parent → child: somente super_admin/system_admin do parent correto
//
// Ordenação:
//   Busca as N mensagens mais recentes (DESC) e inverte antes de retornar
//   → frontend recebe ordem cronológica (mais antiga → mais recente).
//   Tiebreaker: created_at DESC para desempate determinístico.
//
// Lista vazia:
//   Conversa ativa sem mensagens ainda → 200 { messages: [] }
// =============================================================================

import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getSupabaseAdmin }                   from '../../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_VIEW_ROLES } from '../../../../lib/meta-whatsapp/validateMetaCaller.js';
import { publicFailureCode } from '../../../../lib/meta-whatsapp/metaOfficialSendFailure.js';
import {
  applyMetaConversationFilters,
  resolveMetaConversationVisibility,
} from '../../../../lib/meta-whatsapp/metaConversationAccess.js';
import {
  loadLastInboundTimestamp,
  resolveCustomerServiceWindow,
} from '../../../../lib/meta-whatsapp/customerServiceWindow.js';
import { sanitizeTemplateButtonsSnapshot }    from '../../../../lib/meta-whatsapp/templateButtonsSnapshot.js';
import { presentMetaThread }                   from '../../../../lib/meta-whatsapp/metaReplyReaction.js';
import {
  SIGNED_URL_TTL_SECONDS,
  signMetaInboundAudioGetUrl,
} from '../../../../lib/meta-whatsapp/awsUpload.js';
import { parseOperationId } from '../../../../lib/meta-whatsapp/outboundAudioOperation.js';
import {
  buildMetaOutboundAudioS3Key,
  META_OUTBOUND_AUDIO_S3_FILENAME,
  META_OUTBOUND_AUDIO_S3_KEY_INFIX,
} from '../../../../lib/meta-whatsapp/awsOutboundAudio.js';
import {
  canSignMetaChatAsset,
  conversationPreviewUrl,
  signMetaChatObject,
} from '../../../../lib/meta-whatsapp/metaChatMediaStore.js';

// UUID v4 básico — rejeita inputs obviamente inválidos antes de qualquer query.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Limite máximo de mensagens por request.
const LIMIT_MAX     = 100;
const LIMIT_DEFAULT = 50;

// Campos públicos de meta_conversations necessários para o lookup.
// SELECT mínimo: apenas o que é usado nas queries subsequentes.
const CONV_FIELDS = 'id, instance_id, company_id, assigned_to';

// Campos de meta_messages para o SELECT interno.
// media_asset_id: usado apenas para resolução de mídia (Step 7); não exposto no DTO final.
// meta_message_id: usado apenas para correlacionar tracking (Step 8); não exposto no DTO.
// Nunca incluir: company_id, updated_at.
// template_name e template_language: presentes nas colunas desde MVP4A.4.
// Retornados como null em mensagens de texto — nunca ausentes do shape.
const MSG_FIELDS = [
  'id',
  'conversation_id',
  'instance_id',
  'direction',
  'message_type',
  'body',
  'provider_timestamp',
  'created_at',
  'template_name',
  'template_language',
  'media_asset_id',       // MVP4B.6C — interno; removido do DTO antes de retornar
  'template_buttons',     // MVP4C.4B — sanitizado no DTO; nunca JSONB cru
  'meta_message_id',      // MVP5.B1.1 — interno; correlaciona tracking; nunca no DTO
  'reply_to_wamid',       // interno; o DTO só recebe a citação da mesma conversa
].join(', ');

// Statuses públicos de entrega. Qualquer outro valor do tracking → null.
const ALLOWED_DELIVERY_STATUS = new Set([
  'accepted',
  'sent',
  'delivered',
  'read',
  'failed',
]);

// Campos internos de company_media_library para enriquecimento do DTO de mídia.
// s3_key e company_id: somente para assinatura AWS AUDIO e boundary de tenant.
// Nunca expostos no DTO.
const ASSET_FIELDS = 'id, company_id, preview_url, original_filename, mime_type, file_type, file_size, s3_key, source_ref';

const AWS_AUDIO_KEY_INFIX = 'meta-inbound';
const AWS_CREDS_ERR = 'aws_credentials_unavailable';
const AWS_SIGN_ERR = 'aws_sign_failed';

// Tipos de file_type aceitos no DTO de mídia — fail-closed.
// Outros, null, desconhecido → media:null.
// AUDIO só é anexado quando message_type === 'audio' (não altera template/image/video/document).
const ALLOWED_MEDIA_TYPES = new Set(['image', 'video', 'document', 'audio']);

/**
 * AUDIO exige correspondência estrita message_type ↔ file_type.
 * IMAGE/VIDEO/DOCUMENT preservam o contrato atual (template HEADER usa
 * message_type='template' com file_type image/video/document).
 */
function isCompatibleMediaType(messageType, fileType) {
  if (!ALLOWED_MEDIA_TYPES.has(fileType)) return false;
  if (fileType === 'audio' || messageType === 'audio') {
    return messageType === 'audio' && fileType === 'audio';
  }
  return true;
}

function isAwsMetaInboundAudioKey(companyId, s3Key) {
  if (typeof companyId !== 'string' || typeof s3Key !== 'string') return false;
  const key = s3Key.trim();
  if (key.length === 0) return false;
  return key.startsWith(`clientes/${companyId}/${AWS_AUDIO_KEY_INFIX}/`);
}

function shouldSignAwsInboundAudio(messageType, asset, companyId) {
  if (messageType !== 'audio') return false;
  if (!asset || asset.file_type !== 'audio') return false;
  if (asset.company_id !== companyId) return false;
  return isAwsMetaInboundAudioKey(companyId, asset.s3_key);
}

function isUnsafeS3Key(key) {
  return (
    key.startsWith('http://')
    || key.startsWith('https://')
    || key.includes('\\')
    || key.includes('\0')
    || key.includes('..')
    || key.includes('//')
    || /%2e%2e/i.test(key)
  );
}

/**
 * Chave outbound autorizada: clientes/{companyId}/meta-outbound/{operationId}/audio.m4a
 * operationId UUID v4. Compara com a chave determinística do helper B.1.
 */
function isAwsMetaOutboundAudioKey(companyId, s3Key) {
  if (typeof companyId !== 'string' || typeof s3Key !== 'string') return false;
  const key = s3Key.trim();
  if (key.length === 0 || isUnsafeS3Key(key)) return false;
  const parts = key.split('/');
  if (parts.length !== 5) return false;
  if (parts[0] !== 'clientes') return false;
  if (parts[1].toLowerCase() !== companyId.toLowerCase()) return false;
  if (parts[2] !== META_OUTBOUND_AUDIO_S3_KEY_INFIX) return false;
  if (parts[4] !== META_OUTBOUND_AUDIO_S3_FILENAME) return false;
  const parsed = parseOperationId(parts[3]);
  if (!parsed.ok) return false;
  const built = buildMetaOutboundAudioS3Key({
    companyId,
    operationId: parsed.operationId,
  });
  return built.ok === true && built.objectKey === key;
}

function shouldSignAwsOutboundAudio(message, asset, companyId) {
  if (message?.direction !== 'outbound') return false;
  if (message.message_type !== 'audio') return false;
  if (!message.media_asset_id) return false;
  if (!asset || asset.file_type !== 'audio') return false;
  if (asset.company_id !== companyId) return false;
  return isAwsMetaOutboundAudioKey(companyId, asset.s3_key);
}

function readAwsCredentialsRow(data) {
  const row = Array.isArray(data) ? data[0] : data;
  if (
    row == null
    || typeof row.access_key_id !== 'string'
    || row.access_key_id.length === 0
    || typeof row.secret_access_key !== 'string'
    || row.secret_access_key.length === 0
    || typeof row.region !== 'string'
    || row.region.length === 0
    || typeof row.bucket !== 'string'
    || row.bucket.length === 0
  ) {
    return null;
  }
  return row;
}

function makeAwsError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Signed GetObject para chave outbound já validada no caller.
 * Credenciais por tenant via a mesma RPC inbound. Sem process.env. Sem URL pública.
 */
async function signMetaOutboundAudioGetUrl({ svc, companyId, objectKey, creds: providedCreds }) {
  const creds = providedCreds ?? await (async () => {
    const { data, error } = await svc.rpc('webhook_resolve_aws_credentials', {
      p_company_id: companyId,
    });
    const row = readAwsCredentialsRow(data);
    if (error || !row) {
      throw makeAwsError(AWS_CREDS_ERR, 'AWS credentials unavailable for tenant');
    }
    return row;
  })();
  const client = new S3Client({
    region: creds.region,
    credentials: {
      accessKeyId: creds.access_key_id,
      secretAccessKey: creds.secret_access_key,
    },
    maxAttempts: 1,
  });
  const url = await getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: creds.bucket, Key: objectKey }),
    { expiresIn: SIGNED_URL_TTL_SECONDS },
  );
  if (typeof url !== 'string' || url.length === 0) {
    throw makeAwsError(AWS_SIGN_ERR, 'AWS request failed');
  }
  return { url, expiresIn: SIGNED_URL_TTL_SECONDS };
}

const AUDIO_SIGN_CONCURRENCY = 4;

async function signAudioBatch(svc, companyId, inboundToSign, outboundToSign) {
  const signed = new Map();
  const jobs = [
    ...[...inboundToSign].map(([assetId, objectKey]) => ({ assetId, objectKey, inbound: true })),
    ...[...outboundToSign].map(([assetId, objectKey]) => ({ assetId, objectKey, inbound: false })),
  ];
  if (jobs.length === 0) return signed;
  const { data, error } = await svc.rpc('webhook_resolve_aws_credentials', {
    p_company_id: companyId,
  });
  const creds = readAwsCredentialsRow(data);
  if (error || !creds) return signed;
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor];
      cursor += 1;
      try {
        const signedUrl = job.inbound
          ? await signMetaInboundAudioGetUrl({ svc, companyId, objectKey: job.objectKey, creds })
          : await signMetaOutboundAudioGetUrl({ svc, companyId, objectKey: job.objectKey, creds });
        if (typeof signedUrl?.url === 'string' && signedUrl.url.length > 0) {
          signed.set(job.assetId, signedUrl.url);
        }
      } catch {
        console.error('[meta/messages] aws_audio_sign_failed');
      }
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(AUDIO_SIGN_CONCURRENCY, jobs.length) },
    () => worker(),
  ));
  return signed;
}

async function signChatStorageBatch(svc, jobs) {
  const signed = new Map();
  if (jobs.length === 0) return signed;
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor];
      cursor += 1;
      try {
        const url = await signMetaChatObject({
          svc,
          companyId: job.companyId,
          objectKey: job.objectKey,
        });
        signed.set(job.assetId, url);
      } catch {
        console.error('[meta/messages] chat_media_sign_failed');
      }
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(AUDIO_SIGN_CONCURRENCY, jobs.length) },
    () => worker(),
  ));
  return signed;
}

export async function signedAudioUrlsForRows(svc, companyId, rawMessages, assetMap, conversationId) {
  const inboundToSign = new Map();
  const outboundToSign = new Map();
  const storageJobs = [];
  for (const msg of rawMessages) {
    if (!msg.media_asset_id) continue;
    if (conversationId && msg.conversation_id !== conversationId) continue;
    const asset = assetMap.get(msg.media_asset_id);
    if (shouldSignAwsInboundAudio(msg.message_type, asset, companyId)) {
      inboundToSign.set(asset.id, asset.s3_key);
      continue;
    }
    if (shouldSignAwsOutboundAudio(msg, asset, companyId)) {
      outboundToSign.set(asset.id, asset.s3_key);
      continue;
    }
    if (canSignMetaChatAsset({ companyId, conversationId, message: msg, asset })) {
      storageJobs.push({ assetId: asset.id, companyId, objectKey: asset.s3_key });
    }
  }
  const [audio, storage] = await Promise.all([
    signAudioBatch(svc, companyId, inboundToSign, outboundToSign),
    signChatStorageBatch(svc, storageJobs),
  ]);
  return new Map([...audio, ...storage]);
}

const UNKNOWN_WINDOW = Object.freeze({ state: 'unknown', expiresAt: null });

async function readCustomerServiceWindow(svc, ids) {
  try {
    const loaded = await loadLastInboundTimestamp(svc, ids);
    if (!loaded.ok) return UNKNOWN_WINDOW;
    const window = resolveCustomerServiceWindow({ lastInboundAt: loaded.lastInboundAt });
    if (window.state === 'open' && typeof window.expiresAt === 'string') {
      return { state: 'open', expiresAt: window.expiresAt };
    }
    if (window.state === 'closed') return { state: 'closed', expiresAt: null };
    return UNKNOWN_WINDOW;
  } catch {
    return UNKNOWN_WINDOW;
  }
}

export default async function handler(req, res) {
  // ── 1. Method guard ────────────────────────────────────────────────────────
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── 2. Extrair e validar parâmetros (sem DB) ───────────────────────────────
  const companyId      = req.query?.company_id;
  const conversationId = req.query?.conversationId;
  const limitParam     = req.query?.limit;
  const beforeParam    = req.query?.before;
  const beforeIdParam  = req.query?.before_id;
  const scopeParam     = req.query?.scope;

  // 2a. company_id obrigatório
  if (!companyId) {
    return res.status(400).json({ error: 'company_id é obrigatório' });
  }

  // 2b. conversationId formato UUID
  if (!conversationId || !UUID_RE.test(conversationId)) {
    return res.status(400).json({ error: 'conversationId inválido' });
  }

  // 2c. limit: inteiro >= 1; clamp no máximo
  let safeLimit = LIMIT_DEFAULT;
  if (limitParam !== undefined) {
    const parsed = parseInt(limitParam, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || String(parsed) !== limitParam) {
      return res.status(400).json({ error: 'limit inválido — deve ser inteiro positivo' });
    }
    safeLimit = Math.min(parsed, LIMIT_MAX);
  }

  if (scopeParam !== undefined && scopeParam !== 'window') {
    return res.status(400).json({ error: 'scope inválido' });
  }
  const windowOnly = scopeParam === 'window';
  if (req.query?.media !== undefined && req.query.media !== 'defer') {
    return res.status(400).json({ error: 'media inválido' });
  }
  const deferMedia = req.query?.media === 'defer';

  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
  let beforeIso = null;
  let beforeId = null;
  if (beforeParam !== undefined || beforeIdParam !== undefined) {
    if (typeof beforeParam !== 'string' || !ISO_RE.test(beforeParam)) {
      return res.status(400).json({ error: 'before inválido' });
    }
    if (typeof beforeIdParam !== 'string' || !UUID_RE.test(beforeIdParam)) {
      return res.status(400).json({ error: 'before_id inválido' });
    }
    beforeIso = beforeParam;
    beforeId = beforeIdParam;
  }

  // ── 3. Supabase admin client ───────────────────────────────────────────────
  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  // Proteção defensiva externa — captura throws inesperados.
  // Nunca logar: Authorization, token, stack.
  try {

  // ── 4. Auth + RBAC + feature flag ─────────────────────────────────────────
  // validateMetaCaller valida (nesta ordem):
  //   Bearer → JWT → UUID format → membership → role → partner → parent → flag
  const auth = await validateMetaCaller(req, svc, companyId, { roles: META_VIEW_ROLES });
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  const scope = await resolveMetaConversationVisibility(svc, auth);
  if (!scope.ok) {
    const status = scope.status === 503 ? 503 : scope.status;
    return res.status(status).json({
      error: status === 503 ? 'internal_error' : scope.error,
    });
  }

  // ── 5. Conversation lookup — somente após auth e escopo ───────────────────
  // Empresa, conversa e assigned_to (quando restrito) entram na mesma consulta.
  // status=active preserva o 404 de arquivada. A instância usada nas mensagens
  // é a da linha autorizada, nunca um valor do cliente.
  // meta_messages não tem assigned_to: a restrição da atribuição fica nesta
  // consulta. RLS continua sendo a proteção futura dessa janela.
  const filtered = applyMetaConversationFilters(
    svc.from('meta_conversations').select(CONV_FIELDS),
    scope,
    { conversationId },
  );
  if (!filtered.ok) {
    return res.status(403).json({ error: 'Acesso negado' });
  }

  const { data: conversation, error: convErr } = await filtered.query
    .eq('status', 'active')
    .maybeSingle();

  if (convErr) {
    return res.status(500).json({ error: 'internal_error' });
  }

  const conversationAllowed = conversation
    && conversation.id === conversationId
    && conversation.company_id === auth.companyId
    && (scope.visibility !== 'assigned' || conversation.assigned_to === auth.userId);

  if (!conversationAllowed) {
    return res.status(404).json({ error: 'Conversa não encontrada' });
  }

  if (windowOnly) {
    const customerServiceWindow = await readCustomerServiceWindow(svc, {
      companyId: auth.companyId,
      instanceId: conversation.instance_id,
      conversationId: conversation.id,
    });
    return res.status(200).json({ messages: [], customerServiceWindow });
  }

  // ── 6. Messages query — somente após conversa validada ────────────────────
  // conversation_id e instance_id vêm do objeto DB (nunca do caller).
  // Isso garante que qualquer UUID injetado pelo caller seja substituído
  // pelo valor real pertencente ao tenant autorizado.
  //
  // Estratégia de ordenação:
  //   Busca as N mais recentes (DESC) e inverte antes de retornar.
  //   → O frontend recebe ordem cronológica (mais antiga → mais recente).
  //   Tiebreaker created_at DESC: desempate determinístico quando
  //   provider_timestamp é igual ou NULL.
  //   NULLS LAST em DESC: mensagens sem timestamp Meta ficam ao final
  //   da seleção DESC (portanto ao início após reverse — comportamento
  //   aceitável; em MVP3A todos os inbounds têm provider_timestamp).
  let msgQuery = svc
    .from('meta_messages')
    .select(MSG_FIELDS)
    .eq('company_id', auth.companyId)
    .eq('conversation_id', conversation.id)
    .eq('instance_id', conversation.instance_id);

  if (beforeIso && beforeId) {
    msgQuery = msgQuery.or(
      `created_at.lt.${beforeIso},and(created_at.eq.${beforeIso},id.lt.${beforeId})`,
    );
  }

  const { data, error: msgErr } = await msgQuery
    .order('provider_timestamp', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(safeLimit);

  if (msgErr) {
    return res.status(500).json({ error: 'internal_error' });
  }

  // Inverter para ordem cronológica (mais antiga → mais recente).
  // Spread para evitar mutação do array original retornado pelo Supabase.
  const rawMessages = [...(data ?? [])].reverse();

  // ── 7. Media resolution — batched, tenant-safe ─────────────────────────────
  // Sem N+1: uma única query de assets, independente do número de mensagens.
  // Fail-closed:
  //   - asset inexistente   → media:null (nunca fallback global)
  //   - asset outro tenant  → media:null (boundary: company_id = auth.companyId)
  //   - file_type inválido  → media:null (fora da allowlist)
  //   - audio com file_type divergente → media:null (fail-closed)
  //   - asset query error   → 500 (consistente com padrão do endpoint)
  // media_asset_id nunca aparece no DTO final.
  const mediaIds = [...new Set(
    rawMessages.flatMap(m => (m.media_asset_id ? [m.media_asset_id] : []))
  )];

  let assetMap = new Map();
  if (mediaIds.length > 0) {
    const { data: assets, error: assetErr } = await svc
      .from('company_media_library')
      .select(ASSET_FIELDS)
      .eq('company_id', auth.companyId)   // boundary tenant-safe obrigatório
      .in('id', mediaIds);

    if (assetErr) {
      return res.status(500).json({ error: 'internal_error' });
    }

    for (const asset of (assets ?? [])) {
      assetMap.set(asset.id, asset);
    }
  }

  // AUDIO AWS: URL assinada por asset, após tenant boundary.
  // Inbound: helper meta-inbound. Outbound: chave determinística meta-outbound.
  // Falha de signer → media.url null nesta mensagem; demais mensagens intactas.
  // Nunca logar object key, signed URL ou credenciais.
  const signedUrlByAssetId = deferMedia
    ? new Map()
    : await signedAudioUrlsForRows(svc, auth.companyId, rawMessages, assetMap, conversation.id);

  // ── 8. Delivery status — batched, tenant-safe ─────────────────────────────
  // Somente outbound com wamid. Uma query para o lote; nunca N+1.
  // Filtros: auth.companyId + instance_id da conversa validada + wamids do lote.
  // Falha de consulta → 500 (não inventar status nem tratar erro como ausência).
  // Wamid ausente no tracking → delivery_status null (mensagem ainda visível).
  const outboundWamids = [...new Set(
    rawMessages.flatMap((m) => (
      m.direction === 'outbound' && typeof m.meta_message_id === 'string' && m.meta_message_id.length > 0
        ? [m.meta_message_id]
        : []
    ))
  )];

  const statusByWamid = new Map();
  if (outboundWamids.length > 0) {
    const { data: trackingRows, error: trackingErr } = await svc
      .from('meta_whatsapp_messages')
      .select('meta_message_id, status, error_code')
      .eq('company_id', auth.companyId)
      .eq('instance_id', conversation.instance_id)
      .in('meta_message_id', outboundWamids);

    if (trackingErr) {
      console.error('[meta/messages] tracking_lookup_failed db_error=true');
      return res.status(500).json({ error: 'internal_error' });
    }

    for (const row of (trackingRows ?? [])) {
      if (
        typeof row?.meta_message_id === 'string'
        && ALLOWED_DELIVERY_STATUS.has(row.status)
      ) {
        statusByWamid.set(row.meta_message_id, {
          status: row.status,
          errorCode: row.error_code,
        });
      }
    }
  }

  const pageWamids = [...new Set(rawMessages.flatMap((row) => (
    typeof row.meta_message_id === 'string' && row.meta_message_id.length > 0
      ? [row.meta_message_id]
      : []
  )))];
  const replyWamids = [...new Set(rawMessages.flatMap((row) => (
    typeof row.reply_to_wamid === 'string' && row.reply_to_wamid.length > 0
      ? [row.reply_to_wamid]
      : []
  )))];

  let quoteRows = [];
  if (replyWamids.length > 0) {
    const { data: quotes, error: quoteErr } = await svc
      .from('meta_messages')
      .select('id, meta_message_id, body, direction, message_type, company_id, instance_id, conversation_id')
      .eq('company_id', auth.companyId)
      .eq('instance_id', conversation.instance_id)
      .eq('conversation_id', conversation.id)
      .in('meta_message_id', replyWamids);
    if (quoteErr) return res.status(500).json({ error: 'internal_error' });
    quoteRows = quotes ?? [];
  }

  let reactionRows = [];
  if (pageWamids.length > 0) {
    const { data: reactions, error: reactionErr } = await svc
      .from('meta_message_reactions')
      .select('target_wamid, actor, emoji, company_id, instance_id, conversation_id')
      .eq('company_id', auth.companyId)
      .eq('instance_id', conversation.instance_id)
      .eq('conversation_id', conversation.id)
      .in('target_wamid', pageWamids)
      .not('emoji', 'is', null);
    if (reactionErr) return res.status(500).json({ error: 'internal_error' });
    reactionRows = reactions ?? [];
  }

  const presented = presentMetaThread(rawMessages, quoteRows, reactionRows, {
    companyId: auth.companyId,
    instanceId: conversation.instance_id,
    conversationId: conversation.id,
  });

  // Enriquecer DTO: media + delivery_status; remover campos internos.
  const messages = rawMessages.map(({ media_asset_id, template_buttons, meta_message_id, reply_to_wamid: _replyToWamid, ...msg }, index) => {
    let media = null;
    if (media_asset_id) {
      const asset = assetMap.get(media_asset_id);
      if (asset && isCompatibleMediaType(msg.message_type, asset.file_type)) {
        const signed = signedUrlByAssetId.get(asset.id);
        const url = typeof signed === 'string' && signed.length > 0
          ? signed
          : conversationPreviewUrl(asset, auth.companyId);
        media = {
          type:      asset.file_type,
          url,
          filename:  asset.original_filename  ?? null,
          mime_type: asset.mime_type          ?? null,
          file_size: asset.file_size          ?? null,
        };
      }
    }

    const tracked = msg.direction === 'outbound'
      ? statusByWamid.get(meta_message_id)
      : null;
    const deliveryStatus = tracked?.status ?? null;
    const failureCode = publicFailureCode(deliveryStatus, tracked?.errorCode);

    return {
      ...msg,
      media,
      template_buttons: sanitizeTemplateButtonsSnapshot(template_buttons),
      delivery_status:  deliveryStatus,
      ...(failureCode !== null ? { failure_code: failureCode } : {}),
      ...presented[index],
    };
  });

  // Janela calculada por consulta própria do último inbound.
  // Falha dessa consulta não esconde o histórico: o estado fica unknown.
  const customerServiceWindow = await readCustomerServiceWindow(svc, {
    companyId: auth.companyId,
    instanceId: conversation.instance_id,
    conversationId: conversation.id,
  });

  return res.status(200).json({ messages, customerServiceWindow });

  } catch {
    // Catch defensivo externo — throws inesperados não cobertos acima.
    // Nunca retornar err.message, err.code, stack ou detalhes de infra.
    return res.status(500).json({ error: 'internal_error' });
  }
}
