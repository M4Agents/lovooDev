import { randomBytes } from 'node:crypto';
import { isHandleRejectReason } from './templateSampleHandle.js';

export const DIAGNOSTIC_LOG_PREFIX = 'meta_template_sample_diagnostic';

export const DIAGNOSTIC_FIELDS = Object.freeze([
  'correlation_id',
  'stage',
  'internal_code',
  'failure_class',
  'graph_status',
  'graph_error_code',
  'graph_error_subcode',
  'graph_error_type',
  'fbtrace_id',
  'safe_message',
  'network_error_name',
  'mime_type',
  'byte_length',
  'session_id_present',
  'handle_present',
  'handle_length',
  'handle_reject_reason',
]);

const STAGES = new Set([
  'sample_validation',
  'session_creation',
  'session_response',
  'binary_upload',
  'binary_response',
  'handle_validation',
  'template_creation',
]);

const FAILURE_CLASSES = new Set([
  'internal_validation',
  'transport',
  'timeout',
  'http_refusal',
  'non_json',
  'unexpected_response',
  'handle_missing',
  'handle_rejected',
]);

const CODE_RE = /^[a-z0-9_]{1,64}$/;
const TYPE_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const TRACE_RE = /^[A-Za-z0-9_-]{4,80}$/;
const ID_RE = /^mtd_[a-f0-9]{24}$/;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,40}\/[a-z0-9][a-z0-9.+-]{0,40}$/;

function integerBetween(value, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < min || value > max) return undefined;
  return value;
}

function rememberedSecrets(values) {
  const secrets = [];
  for (const value of values) {
    if (typeof value !== 'string' || value.length < 8 || secrets.includes(value)) continue;
    secrets.push(value);
  }
  return secrets;
}

function mentionsSecret(text, secrets) {
  if (typeof text !== 'string') return false;
  return rememberedSecrets(secrets).some((secret) => {
    if (text.includes(secret)) return true;
    const window = 12;
    if (secret.length < window) return false;
    for (let index = 0; index <= secret.length - window; index += 4) {
      if (text.includes(secret.slice(index, index + window))) return true;
    }
    return false;
  });
}

export function createCorrelationId() {
  return `mtd_${randomBytes(12).toString('hex')}`;
}

export function sanitizeDiagnosticMessage(value, secrets = []) {
  if (typeof value !== 'string') return undefined;
  const hidden = rememberedSecrets(secrets);
  if (mentionsSecret(value, hidden)) return undefined;
  const text = value
    .replace(/Bearer\s+\S+/gi, '[auth]')
    .replace(/OAuth\s+(?!access\b|2\.0\b)\S+/gi, '[auth]')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/access_token|app_secret|authorization/gi, '[redacted]')
    .replace(/EAA[A-Za-z0-9]+/g, '[token]')
    .replace(/upload:[^\s]+/gi, '[session]')
    .replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, '[blob]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  if (!text || mentionsSecret(text, hidden)) return undefined;
  if (/access_token|app_secret|\bauthorization\b|https?:\/\/|bearer\s+(?!\[auth\])/i.test(text)) return undefined;
  return text;
}

export function graphErrorFields(body) {
  const error = body && typeof body === 'object' ? body.error : null;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return {};
  const fields = {};
  const code = integerBetween(error.code, 0, 1_000_000);
  const subcode = integerBetween(error.error_subcode, -1_000_000_000, 1_000_000_000);
  if (code !== undefined) fields.graph_error_code = code;
  if (subcode !== undefined) fields.graph_error_subcode = subcode;
  if (typeof error.type === 'string' && TYPE_RE.test(error.type)) fields.graph_error_type = error.type;
  if (typeof error.fbtrace_id === 'string' && TRACE_RE.test(error.fbtrace_id)) {
    fields.fbtrace_id = error.fbtrace_id;
  }
  return fields;
}

function pickDiagnostic(input, secrets) {
  if (!input || typeof input !== 'object') return null;
  const correlationId = input.correlation_id;
  if (typeof correlationId !== 'string' || !ID_RE.test(correlationId)) return null;
  if (!STAGES.has(input.stage) || !FAILURE_CLASSES.has(input.failure_class)) return null;
  if (typeof input.internal_code !== 'string' || !CODE_RE.test(input.internal_code)) return null;

  const record = {
    correlation_id: correlationId,
    stage: input.stage,
    internal_code: input.internal_code,
    failure_class: input.failure_class,
  };
  const graphStatus = integerBetween(input.graph_status, 100, 599);
  const graphCode = integerBetween(input.graph_error_code, 0, 1_000_000);
  const graphSubcode = integerBetween(input.graph_error_subcode, -1_000_000_000, 1_000_000_000);
  const byteLength = integerBetween(input.byte_length, 0, 500_000_000);
  const handleLength = integerBetween(input.handle_length, 0, 200_000);
  if (graphStatus !== undefined) record.graph_status = graphStatus;
  if (graphCode !== undefined) record.graph_error_code = graphCode;
  if (graphSubcode !== undefined) record.graph_error_subcode = graphSubcode;
  if (typeof input.graph_error_type === 'string' && TYPE_RE.test(input.graph_error_type)) {
    record.graph_error_type = input.graph_error_type;
  }
  if (typeof input.fbtrace_id === 'string' && TRACE_RE.test(input.fbtrace_id)) {
    record.fbtrace_id = input.fbtrace_id;
  }
  const message = sanitizeDiagnosticMessage(input.safe_message, secrets);
  if (message) record.safe_message = message;
  if (typeof input.network_error_name === 'string' && NAME_RE.test(input.network_error_name)) {
    record.network_error_name = input.network_error_name;
  }
  if (typeof input.mime_type === 'string' && MIME_RE.test(input.mime_type)) record.mime_type = input.mime_type;
  if (byteLength !== undefined) record.byte_length = byteLength;
  if (typeof input.session_id_present === 'boolean') record.session_id_present = input.session_id_present;
  if (typeof input.handle_present === 'boolean') record.handle_present = input.handle_present;
  if (handleLength !== undefined) record.handle_length = handleLength;
  if (isHandleRejectReason(input.handle_reject_reason)) {
    record.handle_reject_reason = input.handle_reject_reason;
  }
  return scrubSecrets(record, secrets);
}

function scrubSecrets(record, secrets) {
  const hidden = rememberedSecrets(secrets);
  let current = record;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const serialized = JSON.stringify(current);
    if (!mentionsSecret(serialized, hidden)) return current;
    const next = { ...current };
    delete next.safe_message;
    delete next.fbtrace_id;
    delete next.graph_error_type;
    delete next.network_error_name;
    if (JSON.stringify(next) === serialized) return null;
    current = next;
  }
  return null;
}

export function formatSampleDiagnostic(input, secrets = []) {
  const record = pickDiagnostic(input, secrets);
  if (!record) return null;
  const keys = Object.keys(record);
  if (keys.some((key) => !DIAGNOSTIC_FIELDS.includes(key))) return null;
  return `${DIAGNOSTIC_LOG_PREFIX} ${JSON.stringify(record)}`;
}

function writeDiagnostic(line) {
  console.info(line);
}

export function openSampleDiagnostic(initialSecrets = [], write = writeDiagnostic) {
  const secrets = rememberedSecrets(initialSecrets);
  let correlationId = null;
  try {
    correlationId = createCorrelationId();
  } catch {
    correlationId = null;
  }
  return {
    correlationId,
    sealSecrets(values) {
      try {
        for (const secret of rememberedSecrets(values)) {
          if (!secrets.includes(secret)) secrets.push(secret);
        }
      } catch {
        // Segredo ilegível não pode interromper o upload.
      }
    },
    fail(event) {
      try {
        if (!correlationId) return;
        const line = formatSampleDiagnostic({ ...event, correlation_id: correlationId }, secrets);
        if (line) write(line);
      } catch {
        // Falha de log não altera a resposta funcional.
      }
    },
  };
}

export function responseMessage(value, secrets = []) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text) return '';
  if (mentionsSecret(text, secrets)) return '';
  return text;
}

export function bindSampleTrace(token) {
  let diagnostic = null;
  const secrets = rememberedSecrets([token]);
  const open = () => {
    if (!diagnostic) {
      try { diagnostic = openSampleDiagnostic(secrets); } catch { diagnostic = null; }
    }
    return diagnostic;
  };
  return {
    open,
    seal(values) {
      try {
        for (const secret of rememberedSecrets(values)) {
          if (!secrets.includes(secret)) secrets.push(secret);
        }
        open()?.sealSecrets(secrets);
      } catch { /* segredo ilegível não interrompe o fluxo */ }
    },
    fail(event) { try { diagnostic?.fail(event); } catch { /* log não altera a resposta */ } },
    message(value) { return responseMessage(value, secrets); },
    send(res, status, body) { return res.status(status).json(diagnosticBody(body, diagnostic)); },
  };
}

export function diagnosticBody(body, diagnostic) {
  const id = diagnostic?.correlationId;
  if (typeof id !== 'string' || !ID_RE.test(id)) return body;
  return { ...body, diagnostic_id: id };
}

export function reportSampleFailure(diagnostic, event) {
  try {
    if (diagnostic && typeof diagnostic.fail === 'function') diagnostic.fail(event);
  } catch { /* log não altera a resposta */ }
}

export function sampleValidationEvent(code, extra = {}) {
  const internalCode = typeof code === 'string' && CODE_RE.test(code) ? code : 'internal_error';
  return {
    stage: 'sample_validation',
    internal_code: internalCode,
    failure_class: 'internal_validation',
    session_id_present: false,
    handle_present: false,
    ...extra,
  };
}

export function templateCreationEvent(err, extra = {}) {
  const code = typeof err?.code === 'string' && CODE_RE.test(err.code) ? err.code : 'unlisted';
  let failureClass = 'http_refusal';
  if (code === 'graph_timeout') failureClass = 'timeout';
  else if (code === 'graph_network_error') failureClass = 'transport';
  else if (code === 'graph_templates_invalid_input') failureClass = 'internal_validation';
  else if (err?.responseNotJson === true) failureClass = 'non_json';
  else if (code === 'graph_invalid_response') failureClass = 'unexpected_response';
  return {
    stage: 'template_creation',
    internal_code: code,
    failure_class: failureClass,
    graph_status: err?.graphStatus,
    graph_error_code: err?.metaErrorCode,
    graph_error_subcode: err?.metaSubcode,
    graph_error_type: err?.metaErrorType,
    fbtrace_id: err?.fbtraceId,
    safe_message: typeof err?.publicMessage === 'string' ? err.publicMessage : undefined,
    network_error_name: err?.networkErrorName,
    ...extra,
  };
}
