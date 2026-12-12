// Handle opaco devolvido pela Graph. O valor aceito segue sem trim, encode ou decode.
// Credenciais só entram se o chamador já as possui. Este módulo não busca segredo.

export const GRAPH_SAMPLE_HANDLE_MAX = 16384;

const HANDLE_REJECT_REASONS = new Set([
  'invalid_type',
  'empty',
  'exceeds_max_length',
  'credential_detected',
]);

export function graphSampleHandleError(value, secrets) {
  if (typeof value !== 'string') return 'invalid_type';
  if (value.length === 0 || value.trim().length === 0) return 'empty';
  if (value.length > GRAPH_SAMPLE_HANDLE_MAX) return 'exceeds_max_length';
  if (containsCredential(value, secrets)) return 'credential_detected';
  return null;
}

export function isHandleRejectReason(value) {
  return HANDLE_REJECT_REASONS.has(value);
}

function containsCredential(value, secrets) {
  if (!Array.isArray(secrets)) return false;
  return secrets.some((secret) => (
    typeof secret === 'string' && secret.length >= 8 && value.includes(secret)
  ));
}
