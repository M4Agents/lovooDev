import { isPlaceholderName, isValidContactName } from '../webhook/contactNameResolver.js';

export const REPLACEABLE_LEAD_PLACEHOLDER = 'Lead WhatsApp';

/**
 * Nome que pode ser gravado como nome real na captação.
 * A exclusão de "Lead sem nome" é local: o classificador global continua
 * tratando esse rótulo como texto com letra.
 */
export function isCapturableLeadName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed || trimmed === 'Lead sem nome') return false;
  if (isPlaceholderName(trimmed)) return false;
  return isValidContactName(trimmed);
}

export function captureLeadName(name) {
  if (!isCapturableLeadName(name)) return REPLACEABLE_LEAD_PLACEHOLDER;
  return name.trim().replace(/\s+/g, ' ');
}
