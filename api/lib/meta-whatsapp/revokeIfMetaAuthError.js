export function blockedInstanceBody(status) {
  const body = { error: 'instance_not_connected' };
  if (status === 'token_revoked') body.reconnect = 'embedded_signup';
  return body;
}

export async function revokeIfMetaAuthError(svc, { companyId, instanceId, accessTokenEnc, error }) {
  if (error?.metaErrorCode !== 190) return false;
  if (error?.code === 'send_timeout' || error?.code === 'send_network_error') return false;
  if (typeof accessTokenEnc !== 'string' || accessTokenEnc.length === 0) return false;
  if (!svc || typeof svc.rpc !== 'function') return false;
  try {
    const result = await svc.rpc('rpc_revoke_meta_credential_if_current', {
      p_instance_id: instanceId,
      p_company_id: companyId,
      p_access_token_enc: accessTokenEnc,
    });
    return result?.error == null && result?.data === true;
  } catch {
    return false;
  }
}

export function reauthBody() {
  return { error: 'credential_reauth_required', reconnect: 'embedded_signup' };
}
