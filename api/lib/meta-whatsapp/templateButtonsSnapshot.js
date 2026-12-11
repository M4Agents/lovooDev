// =============================================================================
// templateButtonsSnapshot.js — Snapshot histórico sanitizado de botões
//
// Módulo puro: sem IO, sem DB, sem Graph, sem auth, sem env, sem logs.
// NÃO autoriza envio. Chamado somente após analyzeTemplate.supported
// e validateParameterValues.valid.
//
// Exports:
//   isSafeHttpUrl(href) — predicado HTTP/HTTPS absoluto (WHATWG; nunca toString)
//   isSafePhoneNumber(value) — predicado do número aprovado PHONE_NUMBER
//   isUnsafeDynamicUrlSuffix(value) — esquema ou // no sufixo dinâmico
//   buildTemplateButtonsSnapshot({ analysis, parameterValues })
//   sanitizeTemplateButtonsSnapshot(raw)
// =============================================================================

const MAX_BUTTONS = 10;
const MAX_INDEX   = 9;
const MAX_TEXT    = 64;
const MAX_HREF    = 2048;
const PLACEHOLDER = '{{1}}';
const RE_PLACEHOLDER = /\{\{([^}]*)\}\}/g;

// Teto Meta (20) + E.164 mínimo defensivo (8 dígitos). Não normaliza o valor.
const RE_SAFE_PHONE_NUMBER = /^\+?[0-9]{8,20}$/;
const MAX_PHONE_NUMBER_LEN = 20;

// Classificação do sufixo dinâmico: esquema WHATWG no início ou //.
// Trim + lixo de controle/formato só para classificar — o valor original não muda.
const RE_LEADING_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const RE_LEADING_CONTROL_OR_FORMAT = /^[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]+/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidIndex(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_INDEX;
}

function isValidText(value) {
  return typeof value === 'string'
    && value.trim().length > 0
    && value.length <= MAX_TEXT;
}

function countPlaceholders(str) {
  const re = new RegExp(RE_PLACEHOLDER.source, 'g');
  let count = 0;
  while (re.exec(str) !== null) count += 1;
  return count;
}

function firstPlaceholderInner(str) {
  const re = new RegExp(RE_PLACEHOLDER.source, 'g');
  const match = re.exec(str);
  return match ? match[1] : null;
}

/**
 * Valida o número aprovado do botão PHONE_NUMBER.
 * Não trim, não normaliza, não aceita tel:/javascript:/espaços.
 * Fonte única da política usada pelo snapshot e pelo predicado send-ready.
 * Não autoriza envio por si só.
 */
export function isSafePhoneNumber(value) {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_PHONE_NUMBER_LEN) return false;
  return RE_SAFE_PHONE_NUMBER.test(value);
}

/**
 * True quando o sufixo de URL dinâmica é inadequado: esquema explícito
 * (http, https, javascript, data, …) ou referência protocol-relative (//).
 * Classifica sobre trim + prefixos de controle/formato; nunca altera o valor.
 * Vazio/whitespace não é "unsafe" aqui — o caller já trata como mismatch.
 * Não autoriza envio.
 */
export function isUnsafeDynamicUrlSuffix(value) {
  if (typeof value !== 'string') return false;
  const classified = value.trim().replace(RE_LEADING_CONTROL_OR_FORMAT, '');
  if (classified.length === 0) return false;
  if (classified.startsWith('//')) return true;
  return RE_LEADING_SCHEME.test(classified);
}

/**
 * WHATWG URL só valida. Nunca persistir url.toString().
 * Fonte única da política HTTP/HTTPS usada pelo snapshot e pelo predicado
 * static-ready do engine. Não autoriza envio por si só.
 */
export function isSafeHttpUrl(href) {
  if (typeof href !== 'string' || href.length === 0 || href.length > MAX_HREF) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(href);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!parsed.hostname) return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return true;
}

function buildQuickReplySnapshot(buttons) {
  if (!Array.isArray(buttons) || buttons.length === 0 || buttons.length > MAX_BUTTONS) {
    return null;
  }

  const out = [];
  for (const button of buttons) {
    if (!isPlainObject(button)) return null;
    if (button.type !== 'QUICK_REPLY') return null;
    if (!isValidIndex(button.index)) return null;
    if (!isValidText(button.text)) return null;
    out.push({
      type:  'QUICK_REPLY',
      index: button.index,
      text:  button.text,
    });
  }

  if (out.length === 0) return null;
  return { v: 1, buttons: out };
}

/**
 * Snapshot 4C.5A: href = URL aprovada original. Sem suffix, sem parameter_values.
 * URL insegura → null (fail-closed). Não autoriza send.
 * @private
 */
function buildStaticUrlSnapshot(analysis) {
  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length !== 1) return null;

  const button = buttons[0];
  if (!isPlainObject(button)) return null;
  if (button.type !== 'URL') return null;
  if (button.index !== 0) return null;
  if (button.url_kind !== 'static') return null;
  if (!isValidText(button.text)) return null;
  if (typeof button.url !== 'string' || button.url.trim().length === 0) return null;
  if (countPlaceholders(button.url) !== 0) return null;
  if (!isSafeHttpUrl(button.url)) return null;

  return {
    v: 1,
    buttons: [{
      type:  'URL',
      index: 0,
      text:  button.text,
      href:  button.url,
    }],
  };
}

function buildDynamicUrlSnapshot(analysis, parameterValues) {
  if (analysis.parameter_format !== 'POSITIONAL') return null;

  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length !== 1) return null;

  const button = buttons[0];
  if (!isPlainObject(button)) return null;
  if (button.type !== 'URL') return null;
  if (button.index !== 0) return null;
  if (!isValidText(button.text)) return null;
  if (typeof button.url !== 'string') return null;
  if (!button.url.endsWith(PLACEHOLDER)) return null;
  if (countPlaceholders(button.url) !== 1) return null;
  if (firstPlaceholderInner(button.url) !== '1') return null;

  if (!isPlainObject(parameterValues)) return null;
  const urlValues = parameterValues.url;
  if (!isPlainObject(urlValues)) return null;
  const keys = Object.keys(urlValues);
  if (keys.length !== 1 || keys[0] !== '0') return null;

  const suffix = urlValues['0'];
  if (typeof suffix !== 'string' || suffix.trim().length === 0) return null;
  if (isUnsafeDynamicUrlSuffix(suffix)) return null;

  const href = button.url.slice(0, -PLACEHOLDER.length) + suffix;
  if (!isSafeHttpUrl(href)) return null;

  return {
    v: 1,
    buttons: [{
      type:  'URL',
      index: 0,
      text:  button.text,
      href,
    }],
  };
}

/**
 * Snapshot 4C.5B.B: phone_number = valor original da definição aprovada.
 * Número inválido → null (fail-closed, sem lançar). Não autoriza send.
 * @private
 */
function buildPhoneNumberSnapshot(analysis) {
  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length !== 1) return null;

  const button = buttons[0];
  if (!isPlainObject(button)) return null;
  if (button.type !== 'PHONE_NUMBER') return null;
  if (button.index !== 0) return null;
  if (!isValidText(button.text)) return null;
  if (!isSafePhoneNumber(button.phone_number)) return null;

  return {
    v: 1,
    buttons: [{
      type:         'PHONE_NUMBER',
      index:        0,
      text:         button.text,
      phone_number: button.phone_number,
    }],
  };
}

/**
 * Snapshot 4C.6.B1: QR (sem payload) + exatamente 1 URL estática com href da
 * definição aprovada. Índices originais. Inválido → null sem lançar.
 * Não autoriza send.
 * @private
 */
function buildQuickReplyPlusStaticUrlSnapshot(analysis) {
  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length < 2 || buttons.length > MAX_BUTTONS) {
    return null;
  }

  let urlCount = 0;
  let qrCount = 0;
  let urlPos = -1;
  const out = [];

  for (let i = 0; i < buttons.length; i++) {
    const button = buttons[i];
    if (!isPlainObject(button)) return null;
    if (!Number.isInteger(button.index) || button.index !== i) return null;

    if (button.type === 'QUICK_REPLY') {
      if (!isValidText(button.text)) return null;
      qrCount += 1;
      out.push({
        type:  'QUICK_REPLY',
        index: button.index,
        text:  button.text,
      });
      continue;
    }

    if (button.type === 'URL') {
      urlCount += 1;
      urlPos = i;
      if (button.url_kind !== 'static') return null;
      if (!isValidText(button.text)) return null;
      if (typeof button.url !== 'string' || button.url.trim().length === 0) return null;
      if (countPlaceholders(button.url) !== 0) return null;
      if (!isSafeHttpUrl(button.url)) return null;
      out.push({
        type:  'URL',
        index: button.index,
        text:  button.text,
        href:  button.url,
      });
      continue;
    }

    return null;
  }

  if (urlCount !== 1) return null;
  if (qrCount < 1 || qrCount > 9) return null;
  if (qrCount + urlCount !== buttons.length) return null;
  if (urlPos !== 0 && urlPos !== buttons.length - 1) return null;
  return { v: 1, buttons: out };
}

/**
 * Snapshot 4C.11: QR (sem payload) + exatamente 1 URL dinâmica POSITIONAL
 * (href = prefixo WABA + suffix). Índices originais. Inválido → null.
 * Não autoriza send.
 * @private
 */
function buildQuickReplyPlusDynamicUrlSnapshot(analysis, parameterValues) {
  if (analysis.parameter_format !== 'POSITIONAL') return null;

  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length < 2 || buttons.length > MAX_BUTTONS) {
    return null;
  }

  if (!isPlainObject(parameterValues)) return null;
  const urlValues = parameterValues.url;
  if (!isPlainObject(urlValues)) return null;

  let urlCount = 0;
  let qrCount = 0;
  let urlPos = -1;
  const out = [];

  for (let i = 0; i < buttons.length; i++) {
    const button = buttons[i];
    if (!isPlainObject(button)) return null;
    if (!Number.isInteger(button.index) || button.index !== i) return null;

    if (button.type === 'QUICK_REPLY') {
      if (!isValidText(button.text)) return null;
      qrCount += 1;
      out.push({
        type:  'QUICK_REPLY',
        index: button.index,
        text:  button.text,
      });
      continue;
    }

    if (button.type === 'URL') {
      urlCount += 1;
      urlPos = i;
      if (!isValidText(button.text)) return null;
      if (typeof button.url !== 'string') return null;
      if (!button.url.endsWith(PLACEHOLDER)) return null;
      if (countPlaceholders(button.url) !== 1) return null;
      if (firstPlaceholderInner(button.url) !== '1') return null;

      const urlKey = String(button.index);
      const keys = Object.keys(urlValues);
      if (keys.length !== 1 || keys[0] !== urlKey) return null;
      const suffix = urlValues[urlKey];
      if (typeof suffix !== 'string' || suffix.trim().length === 0) return null;
      if (isUnsafeDynamicUrlSuffix(suffix)) return null;

      const href = button.url.slice(0, -PLACEHOLDER.length) + suffix;
      if (!isSafeHttpUrl(href)) return null;

      out.push({
        type:  'URL',
        index: button.index,
        text:  button.text,
        href,
      });
      continue;
    }

    return null;
  }

  if (urlCount !== 1) return null;
  if (qrCount < 1 || qrCount > 9) return null;
  if (qrCount + urlCount !== buttons.length) return null;
  if (urlPos !== 0 && urlPos !== buttons.length - 1) return null;
  return { v: 1, buttons: out };
}

/**
 * Snapshot 4C.6.D2: QR (sem payload) + exatamente 1 PHONE_NUMBER com o número
 * da definição aprovada. Índices originais. Inválido → null sem lançar.
 * Não autoriza send.
 * @private
 */
function buildQuickReplyPlusPhoneNumberSnapshot(analysis) {
  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length < 2 || buttons.length > MAX_BUTTONS) {
    return null;
  }

  let phoneCount = 0;
  let qrCount = 0;
  let phonePos = -1;
  const out = [];

  for (let i = 0; i < buttons.length; i++) {
    const button = buttons[i];
    if (!isPlainObject(button)) return null;
    if (!Number.isInteger(button.index) || button.index !== i) return null;

    if (button.type === 'QUICK_REPLY') {
      if (!isValidText(button.text)) return null;
      qrCount += 1;
      out.push({
        type:  'QUICK_REPLY',
        index: button.index,
        text:  button.text,
      });
      continue;
    }

    if (button.type === 'PHONE_NUMBER') {
      phoneCount += 1;
      phonePos = i;
      if (!isValidText(button.text)) return null;
      if (!isSafePhoneNumber(button.phone_number)) return null;
      out.push({
        type:         'PHONE_NUMBER',
        index:        button.index,
        text:         button.text,
        phone_number: button.phone_number,
      });
      continue;
    }

    return null;
  }

  if (phoneCount !== 1) return null;
  if (qrCount < 1 || qrCount > 9) return null;
  if (qrCount + phoneCount !== buttons.length) return null;
  if (phonePos !== 0 && phonePos !== buttons.length - 1) return null;
  return { v: 1, buttons: out };
}

/**
 * Snapshot 4C.7.A2: exatamente 1 URL estática (href da definição aprovada) +
 * 1 PHONE_NUMBER (número da definição aprovada). Índices originais.
 * Inválido → null sem lançar. Não autoriza send.
 * @private
 */
function buildStaticUrlPlusPhoneNumberSnapshot(analysis) {
  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length !== 2) return null;

  let urlCount = 0;
  let phoneCount = 0;
  const out = [];

  for (let i = 0; i < 2; i++) {
    const button = buttons[i];
    if (!isPlainObject(button)) return null;
    if (!Number.isInteger(button.index) || button.index !== i) return null;

    if (button.type === 'URL') {
      urlCount += 1;
      if (button.url_kind !== 'static') return null;
      if (!isValidText(button.text)) return null;
      if (typeof button.url !== 'string' || button.url.trim().length === 0) return null;
      if (countPlaceholders(button.url) !== 0) return null;
      if (!isSafeHttpUrl(button.url)) return null;
      out.push({
        type:  'URL',
        index: button.index,
        text:  button.text,
        href:  button.url,
      });
      continue;
    }

    if (button.type === 'PHONE_NUMBER') {
      phoneCount += 1;
      if (!isValidText(button.text)) return null;
      if (!isSafePhoneNumber(button.phone_number)) return null;
      out.push({
        type:         'PHONE_NUMBER',
        index:        button.index,
        text:         button.text,
        phone_number: button.phone_number,
      });
      continue;
    }

    return null;
  }

  if (urlCount !== 1 || phoneCount !== 1) return null;
  return { v: 1, buttons: out };
}

/**
 * Snapshot 4C.8.A2: exatamente 1 URL dinâmica POSITIONAL (href = prefixo WABA
 * + suffix validado) + 1 PHONE_NUMBER (número da definição aprovada).
 * Índices originais. Inválido → null sem lançar. Não autoriza send.
 * Sufixo com esquema ou // → null (isUnsafeDynamicUrlSuffix).
 * @private
 */
function buildDynamicUrlPlusPhoneNumberSnapshot(analysis, parameterValues) {
  if (analysis.parameter_format !== 'POSITIONAL') return null;

  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length !== 2) return null;

  if (!isPlainObject(parameterValues)) return null;
  const urlValues = parameterValues.url;
  if (!isPlainObject(urlValues)) return null;

  let urlCount = 0;
  let phoneCount = 0;
  const out = [];

  for (let i = 0; i < 2; i++) {
    const button = buttons[i];
    if (!isPlainObject(button)) return null;
    if (!Number.isInteger(button.index) || button.index !== i) return null;

    if (button.type === 'URL') {
      urlCount += 1;
      if (!isValidText(button.text)) return null;
      if (typeof button.url !== 'string') return null;
      if (!button.url.endsWith(PLACEHOLDER)) return null;
      if (countPlaceholders(button.url) !== 1) return null;
      if (firstPlaceholderInner(button.url) !== '1') return null;

      const urlKey = String(button.index);
      const keys = Object.keys(urlValues);
      if (keys.length !== 1 || keys[0] !== urlKey) return null;
      const suffix = urlValues[urlKey];
      if (typeof suffix !== 'string' || suffix.trim().length === 0) return null;
      if (isUnsafeDynamicUrlSuffix(suffix)) return null;

      const href = button.url.slice(0, -PLACEHOLDER.length) + suffix;
      if (!isSafeHttpUrl(href)) return null;

      out.push({
        type:  'URL',
        index: button.index,
        text:  button.text,
        href,
      });
      continue;
    }

    if (button.type === 'PHONE_NUMBER') {
      phoneCount += 1;
      if (!isValidText(button.text)) return null;
      if (!isSafePhoneNumber(button.phone_number)) return null;
      out.push({
        type:         'PHONE_NUMBER',
        index:        button.index,
        text:         button.text,
        phone_number: button.phone_number,
      });
      continue;
    }

    return null;
  }

  if (urlCount !== 1 || phoneCount !== 1) return null;
  return { v: 1, buttons: out };
}

/**
 * Constrói wrapper v1 sanitizado ou null.
 * Não lança. Não autoriza send.
 *
 * @param {{ analysis?: object, parameterValues?: object }} input
 * @returns {{ v: 1, buttons: object[] } | null}
 */
export function buildTemplateButtonsSnapshot(input = {}) {
  const analysis = input?.analysis;
  if (!isPlainObject(analysis) || analysis.supported !== true) return null;

  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length === 0) return null;

  if (buttons.every(b => b?.type === 'QUICK_REPLY')) {
    return buildQuickReplySnapshot(buttons);
  }

  if (buttons.length === 1 && buttons[0]?.type === 'URL') {
    if (buttons[0].url_kind === 'static') {
      return buildStaticUrlSnapshot(analysis);
    }
    return buildDynamicUrlSnapshot(analysis, input.parameterValues);
  }

  if (buttons.length === 1 && buttons[0]?.type === 'PHONE_NUMBER') {
    return buildPhoneNumberSnapshot(analysis);
  }

  return buildQuickReplyPlusStaticUrlSnapshot(analysis)
    ?? buildQuickReplyPlusDynamicUrlSnapshot(analysis, input.parameterValues)
    ?? buildQuickReplyPlusPhoneNumberSnapshot(analysis)
    ?? buildStaticUrlPlusPhoneNumberSnapshot(analysis)
    ?? buildDynamicUrlPlusPhoneNumberSnapshot(analysis, input.parameterValues)
    ?? buildRemainingSupportedSnapshot(analysis, input.parameterValues);
}

function buildRemainingSupportedSnapshot(analysis, parameterValues) {
  const buttons = analysis.buttons;
  if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > MAX_BUTTONS) return null;

  let urls = 0;
  let phones = 0;
  let copies = 0;
  const qrIndexes = [];
  const dynamicIndexes = [];
  for (let i = 0; i < buttons.length; i += 1) {
    const button = buttons[i];
    if (!isPlainObject(button) || button.index !== i) return null;
    if (button.type === 'QUICK_REPLY') {
      qrIndexes.push(i);
      continue;
    }
    if (button.type === 'URL') {
      urls += 1;
      if (button.url_kind === 'dynamic') dynamicIndexes.push(String(i));
      else if (button.url_kind !== 'static') return null;
      continue;
    }
    if (button.type === 'PHONE_NUMBER') {
      phones += 1;
      continue;
    }
    if (button.type === 'COPY_CODE') {
      copies += 1;
      continue;
    }
    return null;
  }
  if (urls > 2 || phones > 1 || copies > 1) return null;
  if (qrIndexes.length > 0) {
    for (let i = 1; i < qrIndexes.length; i += 1) {
      if (qrIndexes[i] !== qrIndexes[i - 1] + 1) return null;
    }
    const first = qrIndexes[0];
    const last = qrIndexes[qrIndexes.length - 1];
    if (first !== 0 && last !== buttons.length - 1) return null;
  }
  const mixedTrio = qrIndexes.length > 0 && urls === 1 && phones === 1 && copies === 0;
  if (urls < 2 && copies < 1 && !mixedTrio) return null;

  if (dynamicIndexes.length > 0) {
    if (!isPlainObject(parameterValues) || !isPlainObject(parameterValues.url)) return null;
    const keys = Object.keys(parameterValues.url);
    if (keys.length !== dynamicIndexes.length || dynamicIndexes.some((key) => !keys.includes(key))) return null;
  } else if (isPlainObject(parameterValues) && Object.prototype.hasOwnProperty.call(parameterValues, 'url')) {
    return null;
  }

  const out = [];
  for (const button of buttons) {
    if (button.type === 'QUICK_REPLY') {
      if (!isValidText(button.text)) return null;
      out.push({ type: 'QUICK_REPLY', index: button.index, text: button.text });
      continue;
    }
    if (button.type === 'URL' && button.url_kind === 'static') {
      if (!isValidText(button.text) || typeof button.url !== 'string' || !isSafeHttpUrl(button.url)) return null;
      out.push({ type: 'URL', index: button.index, text: button.text, href: button.url });
      continue;
    }
    if (button.type === 'URL') {
      if (!isValidText(button.text) || typeof button.url !== 'string' || !button.url.endsWith(PLACEHOLDER)) return null;
      const suffix = parameterValues.url[String(button.index)];
      if (typeof suffix !== 'string' || suffix.trim().length === 0 || isUnsafeDynamicUrlSuffix(suffix)) return null;
      const href = button.url.slice(0, -PLACEHOLDER.length) + suffix;
      if (!isSafeHttpUrl(href)) return null;
      out.push({ type: 'URL', index: button.index, text: button.text, href });
      continue;
    }
    if (button.type === 'PHONE_NUMBER') {
      if (!isValidText(button.text) || !isSafePhoneNumber(button.phone_number)) return null;
      out.push({
        type: 'PHONE_NUMBER',
        index: button.index,
        text: button.text,
        phone_number: button.phone_number,
      });
      continue;
    }
    out.push({ type: 'COPY_CODE', index: button.index, text: 'Copiar código' });
  }
  return out.length > 0 ? { v: 1, buttons: out } : null;
}

/**
 * Sanitiza JSONB arbitrário para o DTO público.
 * Nunca lança. Nunca devolve wrapper `v`.
 *
 * @param {unknown} raw
 * @returns {object[] | null}
 */
export function sanitizeTemplateButtonsSnapshot(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.v !== 1) return null;
  if (!Array.isArray(raw.buttons)) return null;
  if (raw.buttons.length < 1 || raw.buttons.length > MAX_BUTTONS) return null;

  const out = [];
  for (const button of raw.buttons) {
    if (!isPlainObject(button)) continue;

    if (button.type === 'QUICK_REPLY') {
      if (Object.prototype.hasOwnProperty.call(button, 'payload')) continue;
      if (!isValidIndex(button.index) || !isValidText(button.text)) continue;
      out.push({
        type:  'QUICK_REPLY',
        index: button.index,
        text:  button.text,
      });
      continue;
    }

    if (button.type === 'URL') {
      if (!isValidIndex(button.index) || !isValidText(button.text)) continue;
      if (typeof button.href !== 'string' || !isSafeHttpUrl(button.href)) continue;
      out.push({
        type:  'URL',
        index: button.index,
        text:  button.text,
        href:  button.href,
      });
      continue;
    }

    if (button.type === 'PHONE_NUMBER') {
      if (!isValidIndex(button.index) || !isValidText(button.text)) continue;
      if (!isSafePhoneNumber(button.phone_number)) continue;
      out.push({
        type:         'PHONE_NUMBER',
        index:        button.index,
        text:         button.text,
        phone_number: button.phone_number,
      });
      continue;
    }

    if (button.type === 'COPY_CODE') {
      if (Object.prototype.hasOwnProperty.call(button, 'example')) continue;
      if (Object.prototype.hasOwnProperty.call(button, 'coupon_code')) continue;
      if (!isValidIndex(button.index)) continue;
      out.push({ type: 'COPY_CODE', index: button.index, text: 'Copiar código' });
    }
  }

  return out.length === 0 ? null : out;
}
