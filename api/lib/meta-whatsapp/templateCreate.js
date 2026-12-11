// =============================================================================
// templateCreate.js — Validação e payload de criação de templates Meta (Fase B)
//
// Módulo puro: sem IO, Graph, auth, logs ou tokens.
// Aceita somente campos escalares do formulário Lovoo — nunca components Graph
// crus, waba_id, token ou handles. O handle de exemplo só entra depois do
// upload feito no servidor. Botões viram um único componente BUTTONS.
// =============================================================================

import { isSafeHttpUrl, isSafePhoneNumber, isUnsafeDynamicUrlSuffix } from './templateButtonsSnapshot.js';

export const TEMPLATE_CREATE_LIMITS = {
  nameMax:     512,
  headerMax:   60,
  bodyMax:     1024,
  footerMax:   60,
  exampleMax:  1024,
  headerVars:  1,
  bodyVars:    10,
};

export const TEMPLATE_CREATE_LANGUAGES = [
  { code: 'pt_BR', label: 'Português (Brasil)' },
  { code: 'pt_PT', label: 'Português (Portugal)' },
  { code: 'en_US', label: 'English (US)' },
  { code: 'en',    label: 'English' },
  { code: 'es',    label: 'Español' },
  { code: 'es_AR', label: 'Español (Argentina)' },
  { code: 'es_MX', label: 'Español (México)' },
  { code: 'es_ES', label: 'Español (España)' },
  { code: 'fr',    label: 'Français' },
  { code: 'it',    label: 'Italiano' },
  { code: 'de',    label: 'Deutsch' },
];

const LANGUAGE_CODES = new Set(TEMPLATE_CREATE_LANGUAGES.map((item) => item.code));
const CATEGORIES = new Set(['UTILITY', 'MARKETING']);
const MEDIA_HEADER_FORMATS = new Set(['IMAGE', 'VIDEO', 'DOCUMENT']);
const SAMPLE_MIME = {
  IMAGE: new Set(['image/jpeg', 'image/png']),
  VIDEO: new Set(['video/mp4']),
  DOCUMENT: new Set(['application/pdf']),
};
const SAMPLE_SIZE = {
  IMAGE: 5 * 1024 * 1024,
  VIDEO: 16 * 1024 * 1024,
  DOCUMENT: 30 * 1024 * 1024,
};
const NAME_RE = /^[a-z][a-z0-9_]*$/;
const POSITIONAL_RE = /^\d+$/;
const NAMED_RE = /^[a-z][a-z0-9_]*$/;
const PLACEHOLDER_RE = /\{\{([^}]*)\}\}/g;

function asTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function listTemplateCreateVariables(headerText, bodyText) {
  return {
    header: collectPlaceholders(typeof headerText === 'string' ? headerText : ''),
    body: collectPlaceholders(typeof bodyText === 'string' ? bodyText : ''),
  };
}

function collectPlaceholders(text) {
  const keys = [];
  const seen = new Set();
  PLACEHOLDER_RE.lastIndex = 0;
  let match = PLACEHOLDER_RE.exec(text);
  while (match) {
    const inner = match[1];
    if (!seen.has(inner)) {
      seen.add(inner);
      keys.push(inner);
    }
    match = PLACEHOLDER_RE.exec(text);
  }
  return keys;
}

function classifyKeys(keys) {
  if (keys.length === 0) return { format: null, keys: [] };

  const allPositional = keys.every((key) => POSITIONAL_RE.test(key));
  const allNamed = keys.every((key) => NAMED_RE.test(key));

  if (allPositional) {
    const nums = keys.map(Number);
    const sorted = [...nums].sort((a, b) => a - b);
    if (sorted[0] !== 1) return { error: 'invalid_template_variables' };
    for (let i = 0; i < sorted.length; i += 1) {
      if (sorted[i] !== i + 1) return { error: 'invalid_template_variables' };
    }
    return { format: 'POSITIONAL', keys: sorted.map(String) };
  }

  if (allNamed) {
    return { format: 'NAMED', keys };
  }

  return { error: 'invalid_template_variables' };
}

function exampleMap(raw) {
  if (raw == null) return {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const next = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') return null;
    next[key] = value.trim();
  }
  return next;
}

function examplesForKeys(keys, map, prefix) {
  if (keys.length === 0) return { ok: true, values: [] };
  if (!map) return { ok: false, error: 'invalid_template_examples' };
  const values = [];
  for (const key of keys) {
    const value = map[key];
    if (typeof value !== 'string' || value.length === 0 || value.length > TEMPLATE_CREATE_LIMITS.exampleMax) {
      return { ok: false, error: 'invalid_template_examples' };
    }
    values.push({ key, value, component: prefix });
  }
  for (const extra of Object.keys(map)) {
    if (!keys.includes(extra)) return { ok: false, error: 'invalid_template_examples' };
  }
  return { ok: true, values };
}

function namedExample(params) {
  return params.map((item) => ({ param_name: item.key, example: item.value }));
}

function headerFormatOf(input, headerText) {
  const raw = input.header_format == null ? '' : asTrimmedString(input.header_format).toUpperCase();
  if (raw === '') return headerText.length > 0 ? 'TEXT' : 'NONE';
  if (raw === 'NONE' || raw === 'TEXT' || MEDIA_HEADER_FORMATS.has(raw)) return raw;
  return 'INVALID';
}

export function templateSampleFileError(mediaType, mimeType, size) {
  const allowed = SAMPLE_MIME[mediaType];
  if (!allowed || !allowed.has(mimeType)) return 'media_asset_type_unsupported';
  if (typeof size === 'number' && size > SAMPLE_SIZE[mediaType]) return 'media_asset_too_large';
  return null;
}

function sampleHandleError(handle) {
  if (typeof handle !== 'string') return 'media_sample_required';
  const value = handle.trim();
  if (!value || value.length > 2048 || /\s/.test(value) || value.includes('://')) {
    return 'media_sample_required';
  }
  return null;
}

/**
 * Valida o input do formulário e monta o body Graph de criação.
 *
 * @param {object} input
 * @returns {{ ok: true, payload: object, parameter_format: string } | { ok: false, error: string }}
 */
const BUTTON_TYPES = new Set(['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE']);

function buttonLabel(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 25 || /[\r\n]/.test(text) || text.includes('{{')) return null;
  return text;
}

function quickRepliesGrouped(types) {
  const indexes = [];
  types.forEach((type, index) => {
    if (type === 'QUICK_REPLY') indexes.push(index);
  });
  if (indexes.length === 0) return true;
  for (let i = 1; i < indexes.length; i += 1) {
    if (indexes[i] !== indexes[i - 1] + 1) return false;
  }
  const first = indexes[0];
  const last = indexes[indexes.length - 1];
  return first === 0 || last === types.length - 1;
}

function buildButtonsComponent(raw, category, parameterFormat) {
  if (raw == null) return { ok: true, component: null };
  if (!Array.isArray(raw) || raw.length > 10) {
    return { ok: false, error: 'invalid_template_buttons' };
  }
  if (raw.length === 0) return { ok: true, component: null };

  let urls = 0;
  let phones = 0;
  let copies = 0;
  const buttons = [];
  const types = [];

  for (const item of raw) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'invalid_template_buttons' };
    }
    const type = typeof item.type === 'string' ? item.type.trim().toUpperCase() : '';
    if (!BUTTON_TYPES.has(type)) return { ok: false, error: 'invalid_template_buttons' };
    types.push(type);

    if (type === 'QUICK_REPLY') {
      const text = buttonLabel(item.text);
      if (!text) return { ok: false, error: 'invalid_template_buttons' };
      buttons.push({ type: 'QUICK_REPLY', text });
      continue;
    }

    if (type === 'URL') {
      urls += 1;
      if (urls > 2) return { ok: false, error: 'invalid_template_buttons' };
      const text = buttonLabel(item.text);
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      if (!text || !url || url.length > 2000) {
        return { ok: false, error: 'invalid_template_buttons' };
      }
      const placeholders = url.match(/\{\{[^}]*\}\}/g) || [];
      if (url.endsWith('{{1}}')) {
        if (parameterFormat !== 'POSITIONAL' || placeholders.length !== 1) {
          return { ok: false, error: 'invalid_template_buttons' };
        }
        const example = typeof item.example === 'string' ? item.example.trim() : '';
        if (!example || example.length > 200 || isUnsafeDynamicUrlSuffix(example)) {
          return { ok: false, error: 'invalid_template_buttons' };
        }
        const sample = `${url.slice(0, -'{{1}}'.length)}${example}`;
        if (!isSafeHttpUrl(sample) || sample.length > 2000) {
          return { ok: false, error: 'invalid_template_buttons' };
        }
        buttons.push({ type: 'URL', text, url, example: [sample] });
        continue;
      }
      if (placeholders.length > 0 || !isSafeHttpUrl(url)) {
        return { ok: false, error: 'invalid_template_buttons' };
      }
      buttons.push({ type: 'URL', text, url });
      continue;
    }

    if (type === 'PHONE_NUMBER') {
      phones += 1;
      if (phones > 1) return { ok: false, error: 'invalid_template_buttons' };
      const text = buttonLabel(item.text);
      const phone = typeof item.phone_number === 'string' ? item.phone_number.trim() : '';
      if (!text || !isSafePhoneNumber(phone)) {
        return { ok: false, error: 'invalid_template_buttons' };
      }
      buttons.push({ type: 'PHONE_NUMBER', text, phone_number: phone });
      continue;
    }

    copies += 1;
    if (copies > 1) return { ok: false, error: 'invalid_template_buttons' };
    if (category !== 'MARKETING') return { ok: false, error: 'copy_code_marketing_only' };
    const example = typeof item.example === 'string' ? item.example.trim() : '';
    if (!/^[A-Za-z0-9]{1,20}$/.test(example)) {
      return { ok: false, error: 'invalid_template_buttons' };
    }
    buttons.push({ type: 'COPY_CODE', example });
  }

  if (!quickRepliesGrouped(types)) return { ok: false, error: 'invalid_template_buttons' };
  return { ok: true, component: { type: 'BUTTONS', buttons } };
}

export function buildGraphCreatePayload(input) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'invalid_request' };
  }

  const name = asTrimmedString(input.name);
  if (!name || name.length > TEMPLATE_CREATE_LIMITS.nameMax || !NAME_RE.test(name)) {
    return { ok: false, error: 'invalid_template_name' };
  }

  const language = asTrimmedString(input.language);
  if (!LANGUAGE_CODES.has(language)) {
    return { ok: false, error: 'invalid_template_language' };
  }

  const category = asTrimmedString(input.category).toUpperCase();
  if (category === 'AUTHENTICATION') {
    return { ok: false, error: 'authentication_not_supported' };
  }
  if (!CATEGORIES.has(category)) {
    return { ok: false, error: 'invalid_template_category' };
  }

  if (input.components != null) {
    return { ok: false, error: 'buttons_not_supported' };
  }
  if (
    input.header_handle != null
    || input.sample_url != null
    || input.media_url != null
    || input.file_url != null
  ) {
    return { ok: false, error: 'invalid_request' };
  }

  const headerRaw = typeof input.header_text === 'string' ? input.header_text : '';
  const bodyText = typeof input.body_text === 'string' ? input.body_text : '';
  const footerRaw = typeof input.footer_text === 'string' ? input.footer_text : '';
  const headerText = headerRaw.trim().length > 0 ? headerRaw : '';
  const footerText = footerRaw.trim().length > 0 ? footerRaw : '';
  const headerFormat = headerFormatOf(input, headerText);
  if (headerFormat === 'INVALID') {
    return { ok: false, error: 'media_not_supported' };
  }
  if (headerFormat === 'NONE' && headerText.length > 0) {
    return { ok: false, error: 'invalid_template_header' };
  }
  if (MEDIA_HEADER_FORMATS.has(headerFormat) && headerText.length > 0) {
    return { ok: false, error: 'invalid_template_header' };
  }
  if (!MEDIA_HEADER_FORMATS.has(headerFormat) && input.header_sample_handle != null) {
    return { ok: false, error: 'invalid_request' };
  }

  if (headerText.length > TEMPLATE_CREATE_LIMITS.headerMax) {
    return { ok: false, error: 'invalid_template_header' };
  }
  if (!bodyText.trim() || bodyText.length > TEMPLATE_CREATE_LIMITS.bodyMax) {
    return { ok: false, error: 'invalid_template_body' };
  }
  if (footerText.length > TEMPLATE_CREATE_LIMITS.footerMax) {
    return { ok: false, error: 'invalid_template_footer' };
  }
  if (collectPlaceholders(footerText).length > 0) {
    return { ok: false, error: 'invalid_template_footer' };
  }

  const headerKeys = headerFormat === 'TEXT' ? collectPlaceholders(headerText) : [];
  const bodyKeys = collectPlaceholders(bodyText);
  if (headerKeys.length > TEMPLATE_CREATE_LIMITS.headerVars) {
    return { ok: false, error: 'invalid_template_header' };
  }
  if (bodyKeys.length > TEMPLATE_CREATE_LIMITS.bodyVars) {
    return { ok: false, error: 'invalid_template_variables' };
  }

  const headerClass = classifyKeys(headerKeys);
  const bodyClass = classifyKeys(bodyKeys);
  if (headerClass.error || bodyClass.error) {
    return { ok: false, error: 'invalid_template_variables' };
  }

  const formats = [headerClass.format, bodyClass.format].filter(Boolean);
  if (formats.includes('POSITIONAL') && formats.includes('NAMED')) {
    return { ok: false, error: 'invalid_template_variables' };
  }
  const parameterFormat = formats[0] ?? 'POSITIONAL';
  const buttonsBuilt = buildButtonsComponent(input.buttons, category, parameterFormat);
  if (!buttonsBuilt.ok) return buttonsBuilt;

  const rawExamples = input.examples;
  if (rawExamples != null && (typeof rawExamples !== 'object' || Array.isArray(rawExamples))) {
    return { ok: false, error: 'invalid_template_examples' };
  }
  const headerExampleMap = exampleMap(rawExamples?.header);
  const bodyExampleMap = exampleMap(rawExamples?.body);
  if (headerExampleMap === null || bodyExampleMap === null) {
    return { ok: false, error: 'invalid_template_examples' };
  }

  const headerExamples = examplesForKeys(headerClass.keys, headerExampleMap, 'HEADER');
  const bodyExamples = examplesForKeys(bodyClass.keys, bodyExampleMap, 'BODY');
  if (!headerExamples.ok) return headerExamples;
  if (!bodyExamples.ok) return bodyExamples;

  const components = [];
  if (MEDIA_HEADER_FORMATS.has(headerFormat)) {
    if (input.deferSampleHandle === true) {
      return {
        ok: true,
        deferSample: true,
        header_format: headerFormat,
        parameter_format: parameterFormat,
        payload: null,
      };
    }
    const handleError = sampleHandleError(input.header_sample_handle);
    if (handleError) return { ok: false, error: handleError };
    components.push({
      type: 'HEADER',
      format: headerFormat,
      example: { header_handle: [input.header_sample_handle.trim()] },
    });
  } else if (headerFormat === 'TEXT' && headerText.length > 0) {
    const header = { type: 'HEADER', format: 'TEXT', text: headerText };
    if (headerClass.keys.length > 0) {
      header.example = parameterFormat === 'NAMED'
        ? { header_text_named_params: namedExample(headerExamples.values) }
        : { header_text: headerExamples.values.map((item) => item.value) };
    }
    components.push(header);
  }

  const body = { type: 'BODY', text: bodyText };
  if (bodyClass.keys.length > 0) {
    body.example = parameterFormat === 'NAMED'
      ? { body_text_named_params: namedExample(bodyExamples.values) }
      : { body_text: [bodyExamples.values.map((item) => item.value)] };
  }
  components.push(body);

  if (footerText.length > 0) {
    components.push({ type: 'FOOTER', text: footerText });
  }
  if (buttonsBuilt.component) components.push(buttonsBuilt.component);

  return {
    ok: true,
    deferSample: false,
    header_format: headerFormat,
    parameter_format: parameterFormat,
    payload: {
      name,
      language,
      category,
      parameter_format: parameterFormat,
      allow_category_change: true,
      components,
    },
  };
}
