import { getSupabaseAdmin } from '../../../../lib/automation/supabaseAdmin.js';
import { parseMediaRequest } from '../../../../lib/meta-whatsapp/outboundMediaContract.js';
import { sendOutboundMedia } from '../../../../lib/meta-whatsapp/outboundMediaOrchestrator.js';
import { META_CHAT_MEDIA_BUCKET } from '../../../../lib/meta-whatsapp/metaChatMediaStore.js';
import { uploadMedia, sendSessionMediaMessage } from '../../../../lib/meta-whatsapp/graphClient.js';

function storagePort(svc) {
  const bucket = svc.storage.from(META_CHAT_MEDIA_BUCKET);
  return {
    async info(key) {
      const result = await bucket.info(key);
      if (result?.error || !result?.data) return null;
      const size = Number(result.data.size ?? result.data.contentLength);
      const contentType = result.data.contentType ?? result.data.mimetype;
      if (!Number.isInteger(size) || typeof contentType !== 'string') return null;
      return { size, contentType };
    },
    async readPrefix(key) {
      const signed = await bucket.createSignedUrl(key, 60);
      if (signed?.error || typeof signed?.data?.signedUrl !== 'string' || signed.data.signedUrl.includes('/object/public/')) {
        return new Uint8Array();
      }
      const response = await fetch(signed.data.signedUrl, { headers: { Range: 'bytes=0-63' } });
      if (!response.ok) return new Uint8Array();
      return new Uint8Array(await response.arrayBuffer());
    },
    async readObject(key) {
      const result = await bucket.download(key);
      if (result?.error || !result?.data?.arrayBuffer) return null;
      return Buffer.from(await result.data.arrayBuffer());
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const request = parseMediaRequest(req.body);
  if (!request) return res.status(400).json({ error: 'unsupported_media' });
  try {
    const svc = getSupabaseAdmin();
    const result = await sendOutboundMedia({
      req,
      svc,
      request,
      storage: storagePort(svc),
      graph: { uploadMedia, sendSessionMediaMessage },
    });
    return res.status(result.status).json(result.body);
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
