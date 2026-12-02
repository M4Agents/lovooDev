// Registro de um phone_number_id já persistido na Meta Cloud API.
// Única implementação usada por POST /instances/register e pelo onboarding/complete.
//
// Ordem obrigatória:
//   1. Instância da empresa autorizada, não excluída
//   2. Credencial com access_token_enc
//   3. registration_pin_enc preenchido → already_registered, sem Graph
//   4. Decrypt do token, PIN CSPRNG, cifra do PIN
//   5. registerPhoneNumber
//   6. UPDATE do PIN somente onde registration_pin_enc IS NULL
//
// PIN e token não vêm do chamador, não são logados e não voltam na resposta.
// phone_number_id vem somente da linha da instância.

import { decryptMetaToken } from './tokenCrypto.js';
import {
  generateMetaRegistrationPin,
  encryptMetaRegistrationPin,
} from './pinCrypto.js';
import { registerPhoneNumber } from './graphClient.js';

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

  // Número já registrado: não chamar a Graph de novo.
  if (credential.registration_pin_enc !== null) {
    return fail(409, 'already_registered');
  }

  let plainToken;
  try {
    plainToken = decryptMetaToken(credential.access_token_enc);
  } catch {
    return fail(500, 'credential_unavailable');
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
