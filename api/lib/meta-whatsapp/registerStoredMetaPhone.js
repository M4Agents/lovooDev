// Registro de um phone_number_id já persistido na Meta Cloud API.
// Única implementação usada por POST /instances/register e pelo onboarding.
//
// Ordem obrigatória:
//   1. Instância da empresa autorizada, não excluída
//   2. Credencial com access_token_enc
//   3. registration_pin_enc preenchido → already_registered, sem Graph
//   4. Decrypt do token e leitura do status
//   5. Número operacional → sucesso sem /register e sem novo PIN
//   6. PENDING ou UNVERIFIED → PIN CSPRNG, registerPhoneNumber, UPDATE do PIN
//
// PIN e token não vêm do chamador, não são logados e não voltam na resposta.
// phone_number_id vem somente da linha da instância.

import { decryptMetaToken } from './tokenCrypto.js';
import {
  generateMetaRegistrationPin,
  encryptMetaRegistrationPin,
} from './pinCrypto.js';
import { registerPhoneNumber, readPhoneNumberStatus } from './graphClient.js';

const OPERATIONAL_STATUSES = new Set([
  'CONNECTED',
  'FLAGGED',
  'RESTRICTED',
  'RATE_LIMITED',
]);

const REGISTRABLE_STATUSES = new Set(['PENDING', 'UNVERIFIED']);

function fail(status, error) {
  return { ok: false, status, error };
}

export async function registerStoredMetaPhone(svc, { companyId, instanceId }) {
  const { data: instance, error: instErr } = await svc
    .from('meta_whatsapp_instances')
    .select('id, phone_number_id')
    .eq('id', instanceId)
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .maybeSingle();

  if (instErr) return fail(500, 'internal_error');
  if (!instance) return fail(404, 'instance_not_found');

  const { data: credential, error: credErr } = await svc
    .from('meta_whatsapp_credentials')
    .select('access_token_enc, registration_pin_enc')
    .eq('instance_id', instance.id)
    .maybeSingle();

  if (credErr || !credential?.access_token_enc) {
    return fail(500, 'credential_unavailable');
  }

  if (credential.registration_pin_enc !== null) {
    return fail(409, 'already_registered');
  }

  let plainToken;
  try {
    plainToken = decryptMetaToken(credential.access_token_enc);
  } catch {
    return fail(500, 'credential_unavailable');
  }

  let phoneStatus;
  try {
    phoneStatus = await readPhoneNumberStatus(plainToken, instance.phone_number_id);
  } catch (err) {
    const code = err?.code;
    if (code === 'phone_status_timeout' || code === 'phone_status_network_error') {
      return fail(503, 'provider_unavailable');
    }
    return fail(502, 'registration_failed');
  }

  if (OPERATIONAL_STATUSES.has(phoneStatus.status)) {
    return { ok: true };
  }
  if (!REGISTRABLE_STATUSES.has(phoneStatus.status)) {
    return fail(409, 'registration_state_blocked');
  }

  const pin = generateMetaRegistrationPin();

  let pinEnc;
  try {
    pinEnc = encryptMetaRegistrationPin(pin);
  } catch {
    return fail(500, 'internal_error');
  }

  try {
    await registerPhoneNumber(plainToken, instance.phone_number_id, pin);
  } catch (err) {
    const code = err?.code;
    if (code === 'register_invalid_input') return fail(500, 'internal_error');
    if (code === 'register_timeout' || code === 'register_network_error') {
      return fail(503, 'provider_unavailable');
    }
    return fail(502, 'registration_failed');
  }

  const { data: updatedRows, error: updateErr } = await svc
    .from('meta_whatsapp_credentials')
    .update({ registration_pin_enc: pinEnc })
    .eq('instance_id', instance.id)
    .is('registration_pin_enc', null)
    .select('instance_id');

  if (updateErr) return fail(500, 'registration_persistence_failed');
  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    return fail(409, 'already_registered');
  }

  return { ok: true };
}
