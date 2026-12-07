// Conclusão do onboarding depois que a credencial já foi persistida.
// Falha de uma etapa não apaga a instância nem o histórico.
// Uma nova conexão reutiliza a mesma instância e retoma da etapa pendente.

import { registerStoredMetaPhone } from './registerStoredMetaPhone.js';
import { ensureWabaSubscribed } from './ensureWabaSubscribed.js';
import { syncInitialCatalog } from './syncInitialCatalog.js';

export async function provisionMetaConnection(svc, input) {
  const registration = await registerStoredMetaPhone(svc, {
    companyId: input.companyId,
    instanceId: input.instanceId,
  });
  const registrationOk = registration.ok === true
    || registration.error === 'already_registered';
  if (!registrationOk) return registration;

  const subscribed = await ensureWabaSubscribed(input.accessToken, input.wabaId);
  if (!subscribed.ok) return subscribed;

  return syncInitialCatalog(
    input.accessToken,
    input.wabaId,
    input.phoneNumberId,
    input.knownPhoneIds,
  );
}
