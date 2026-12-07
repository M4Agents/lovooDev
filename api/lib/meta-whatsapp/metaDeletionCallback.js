import { parseSignedRequest } from '../meta/parseSignedRequest.js';
import { hashMetaUserId } from './metaUserHash.js';

const MAX_AGE_MS = 60 * 60 * 1000;
const CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const ALLOWED_HOSTS = new Set([
  'app.lovoocrm.com',
  'loovocrm.vercel.app',
  'lovoo-dev.vercel.app',
]);

export function readMetaSignedUser(req) {
  const secret = process.env.META_APP_SECRET ?? '';
  const signedRequest = req.body?.signed_request ?? '';
  const payload = parseSignedRequest(signedRequest, secret, { enforceMaxAge: false });
  if (!payload || !/^[0-9]{1,32}$/.test(String(payload.user_id))) {
    return { ok: false, status: 400, error: 'invalid_signed_request' };
  }
  if (typeof payload.issued_at !== 'number' || !Number.isFinite(payload.issued_at)) {
    return { ok: false, status: 400, error: 'invalid_signed_request' };
  }
  const hash = hashMetaUserId(String(payload.user_id));
  if (!hash) return { ok: false, status: 500, error: 'internal_error' };
  const issuedAt = new Date(payload.issued_at * 1000);
  if (Number.isNaN(issuedAt.getTime())) {
    return { ok: false, status: 400, error: 'invalid_signed_request' };
  }
  const ageMs = Date.now() - issuedAt.getTime();
  return {
    ok: true,
    hash,
    issuedAt: issuedAt.toISOString(),
    fresh: ageMs <= MAX_AGE_MS && ageMs >= -5 * 60 * 1000,
  };
}

export function deletionStatusUrl(req, code) {
  const forwarded = req.headers?.['x-forwarded-host'] || req.headers?.host || '';
  const host = String(forwarded).split(',')[0].trim().split(':')[0];
  const base = ALLOWED_HOSTS.has(host) ? `https://${host}` : 'https://app.lovoocrm.com';
  return `${base}/api/whatsapp/meta/data-deletion/status?code=${encodeURIComponent(code)}`;
}

export function isConfirmationCode(code) {
  return typeof code === 'string' && CODE_RE.test(code);
}

export function deletionStatusHtml(record) {
  const code = escapeHtml(record.confirmation_code);
  const when = escapeHtml(record.created_at ?? '');
  const title = record.status === 'completed'
    ? 'Autorização encerrada'
    : 'Nenhuma autorização correspondente';
  const body = record.status === 'completed'
    ? 'O token, o PIN e o vínculo desta autorização com o aplicativo foram removidos. Leads, conversas e histórico do CRM permanecem com a empresa, na base legal própria dela. Este protocolo não declara exclusão integral de dados pessoais. Pedidos adicionais devem ser feitos ao operador da conta.'
    : 'Não há autorização deste aplicativo correspondente a este protocolo. A exclusão não foi concluída. Se a autorização foi feita depois deste pedido, ela continua válida.';
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>${title}</title><body><h1>${title}</h1><p>${body}</p><p>Protocolo: ${code}</p><p>Registrado em: ${when}</p></body></html>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
