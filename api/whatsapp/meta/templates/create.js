// =============================================================================
// POST /api/whatsapp/meta/templates/create
//
// Submete um template (HEADER ausente, TEXT ou mídia de exemplo + BODY + FOOTER).
// Sem botões ou AUTHENTICATION. O handle de exemplo não volta ao cliente.
//
// Fluxo:
//   1. Method guard (POST)
//   2. getSupabaseAdmin()
//   3. validateMetaCaller(META_CONNECT_ROLES)
//   4. Validar instance_id
//   5. Lookup instância por auth.companyId
//   6. Exigir status connected
//   7. Credential + decrypt
//   8. buildGraphCreatePayload (campos escalares; ignora waba_id/token do client)
//   9. createMessageTemplate(token do banco, waba_id do banco, payload)
//  10. Resposta { id, name, language, status, category }
// =============================================================================

import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_CONNECT_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import { decryptMetaToken } from '../../../lib/meta-whatsapp/tokenCrypto.js';
import { createMessageTemplate } from '../../../lib/meta-whatsapp/graphClient.js';
import { getMetaServerConfig } from '../../../lib/meta-whatsapp/config.js';
import { resolveTemplateSampleAsset } from '../../../lib/meta-whatsapp/templateSampleAsset.js';
import { uploadTemplateSample } from '../../../lib/meta-whatsapp/templateSampleUpload.js';
import { buildGraphCreatePayload, templateSampleFileError } from '../../../lib/meta-whatsapp/templateCreate.js';
import {
  bindSampleTrace,
  sampleValidationEvent,
  templateCreationEvent,
} from '../../../lib/meta-whatsapp/templateSampleDiagnostics.js';

const MEDIA_FORMATS = new Set(['IMAGE', 'VIDEO', 'DOCUMENT']);
const ASSET_STATUS = {
  media_asset_invalid: 400,
  media_asset_not_found: 404,
  media_asset_download_failed: 502,
  media_asset_too_large: 400,
  media_asset_type_unknown: 400,
  media_asset_type_unsupported: 400,
  media_asset_type_mismatch: 400,
};

function libraryAssetId(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.includes('://') || raw.includes('/') || raw.toLowerCase().startsWith('lmu:')) return null;
  if (UUID_RE.test(raw)) return raw.toLowerCase();
  const prefixed = /^cml:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(raw);
  return prefixed ? prefixed[1].toLowerCase() : null;
}

function clientSuppliedMedia(body) {
  return body.header_handle != null
    || body.header_sample_handle != null
    || body.sample_url != null
    || body.media_url != null
    || body.file_url != null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_MAX_CHARS = 32_768;

function submissionMessage(status) {
  return `Modelo enviado para análise da Meta. Status atual: ${status}. A aprovação não é imediata.`;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  try {
    const body = req.body ?? {};
    try {
      if (JSON.stringify(body).length > BODY_MAX_CHARS) {
        return res.status(400).json({ error: 'invalid_request' });
      }
    } catch {
      return res.status(400).json({ error: 'invalid_request' });
    }
    const companyId = body.company_id;
    const instanceId = body.instance_id;

    const auth = await validateMetaCaller(req, svc, companyId, { roles: META_CONNECT_ROLES });
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }

    if (!instanceId || !UUID_RE.test(instanceId)) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    const { data: instance, error: instErr } = await svc
      .from('meta_whatsapp_instances')
      .select('id, waba_id, status')
      .eq('id', instanceId)
      .eq('company_id', auth.companyId)
      .is('deleted_at', null)
      .maybeSingle();

    if (instErr) {
      return res.status(500).json({ error: 'internal_error' });
    }
    if (!instance) {
      return res.status(404).json({ error: 'instance_not_found' });
    }
    if (instance.status !== 'connected') {
      return res.status(409).json({ error: 'instance_not_connected' });
    }

    const { data: credential, error: credErr } = await svc
      .from('meta_whatsapp_credentials')
      .select('access_token_enc')
      .eq('instance_id', instance.id)
      .maybeSingle();

    if (credErr || !credential?.access_token_enc) {
      return res.status(500).json({ error: 'credentials_missing' });
    }

    let plainToken;
    try {
      plainToken = decryptMetaToken(credential.access_token_enc);
    } catch {
      return res.status(500).json({ error: 'credentials_missing' });
    }

    if (clientSuppliedMedia(body)) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    const draft = {
      name: body.name,
      language: body.language,
      category: body.category,
      header_text: body.header_text,
      body_text: body.body_text,
      footer_text: body.footer_text,
      examples: body.examples,
      buttons: body.buttons,
      components: body.components,
      header_format: body.header_format,
    };
    const precheck = buildGraphCreatePayload({ ...draft, deferSampleHandle: true });
    if (!precheck.ok) {
      return res.status(400).json({ error: precheck.error });
    }
    let sampleHandle = null;
    let sampleMime = null;
    let sampleBytes = null;
    const trace = bindSampleTrace(plainToken);

    if (MEDIA_FORMATS.has(precheck.header_format)) {
      const rawAsset = body.header_media_asset_id;
      if (typeof rawAsset === 'string' && (rawAsset.includes('://') || rawAsset.toLowerCase().startsWith('lmu:'))) {
        return res.status(400).json({ error: 'invalid_request' });
      }
      const assetId = libraryAssetId(rawAsset);
      if (!assetId) {
        return res.status(400).json({ error: 'media_sample_required' });
      }

      trace.open();
      let asset;
      try {
        asset = await resolveTemplateSampleAsset({
          supabase: svc,
          companyId: auth.companyId,
          assetId,
          expectedMediaType: precheck.header_format,
          createdBy: auth.userId ?? null,
        });
      } catch (err) {
        trace.fail(sampleValidationEvent(err?.code, { network_error_name: err?.name }));
        const status = ASSET_STATUS[err?.code];
        if (status) return trace.send(res, status, { error: err.code });
        return trace.send(res, 500, { error: 'internal_error' });
      }

      sampleMime = asset.mimeType;
      sampleBytes = typeof asset.size === 'number' ? asset.size : null;
      const fileError = templateSampleFileError(precheck.header_format, asset.mimeType, asset.size);
      if (fileError) {
        trace.fail(sampleValidationEvent(fileError, {
          mime_type: asset.mimeType,
          byte_length: sampleBytes ?? undefined,
        }));
        return trace.send(res, 400, { error: fileError });
      }

      let serverConfig;
      try {
        serverConfig = getMetaServerConfig();
        trace.seal([serverConfig.appSecret]);
      } catch {
        trace.fail(sampleValidationEvent('internal_error'));
        return trace.send(res, 500, { error: 'internal_error' });
      }

      try {
        const bytes = new Uint8Array(await asset.blob.arrayBuffer());
        sampleBytes = bytes.byteLength;
        const uploaded = await uploadTemplateSample({
          token: plainToken,
          appId: serverConfig.appId,
          graphVersion: serverConfig.graphVersion,
          mediaType: precheck.header_format,
          mimeType: asset.mimeType,
          bytes,
          diagnostic: trace.open(),
        });
        sampleHandle = uploaded.handle;
      } catch (err) {
        if (!err?.diagnosticId) {
          trace.fail(sampleValidationEvent(err?.code || 'sample_upload_failed', {
            mime_type: asset.mimeType,
            byte_length: sampleBytes ?? undefined,
            network_error_name: err?.name,
          }));
        }
        const code = err?.code;
        if (ASSET_STATUS[code]) return trace.send(res, ASSET_STATUS[code], { error: code });
        if (code === 'sample_upload_timeout') {
          return trace.send(res, 503, { error: 'sample_upload_timeout' });
        }
        if (code === 'sample_upload_session_failed' || code === 'sample_upload_failed') {
          const message = trace.message(err?.publicMessage);
          return trace.send(res, 502, {
            error: message ? 'provider_error' : code,
            ...(message ? { message } : {}),
          });
        }
        return trace.send(res, 502, { error: 'sample_upload_failed' });
      }
    }

    const built = sampleHandle
      ? buildGraphCreatePayload({ ...draft, header_sample_handle: sampleHandle })
      : precheck;
    if (!built.ok || !built.payload) {
      if (typeof sampleHandle === 'string') {
        trace.seal([sampleHandle]);
        trace.fail({
          stage: 'handle_validation',
          internal_code: built.ok ? 'media_sample_required' : built.error,
          failure_class: 'handle_rejected',
          mime_type: sampleMime,
          byte_length: sampleBytes ?? undefined,
          handle_present: true,
          handle_length: sampleHandle.length,
        });
      }
      return trace.send(res, 400, { error: built.ok ? 'media_sample_required' : built.error });
    }

    let created;
    try {
      created = await createMessageTemplate(plainToken, instance.waba_id, built.payload);
    } catch (err) {
      trace.open();
      if (typeof sampleHandle === 'string') trace.seal([sampleHandle]);
      trace.fail(templateCreationEvent(err, {
        mime_type: sampleMime,
        byte_length: sampleBytes ?? undefined,
        handle_present: typeof sampleHandle === 'string' && sampleHandle.length > 0,
        ...(typeof sampleHandle === 'string' ? { handle_length: sampleHandle.length } : {}),
      }));
      const code = err?.code;
      if (code === 'graph_timeout' || code === 'graph_network_error') {
        return trace.send(res, 503, { error: 'provider_unavailable' });
      }
      const message = trace.message(err?.publicMessage);
      return trace.send(res, 502, {
        error: 'provider_error',
        ...(message ? { message } : {}),
      });
    }

    return res.status(200).json({
      id: created.id,
      name: built.payload.name,
      language: built.payload.language,
      status: created.status,
      category: created.category,
      message: submissionMessage(created.status),
    });
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
