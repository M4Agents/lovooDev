// Leitura da instância LovooCRM.Demo. Somente GET. Não grava Graph, banco ou webhook.
// Não classifica o número: devolve os enums que a Meta enviar.

import { getMetaServerConfig } from './config.js';

const GRAPH_BASE_URL = 'https://graph.facebook.com';
const GRAPH_TIMEOUT_MS = 10_000;
const PROD_WEBHOOK = 'https://app.lovoocrm.com/api/whatsapp/meta/webhook';
const META_ID_RE = /^[0-9]+$/;
const ENUM_RE = /^[A-Za-z0-9_]{1,64}$/;
const SCOPE_RE = /^[a-z0-9_]{1,80}$/;

export const DEMO_COMPANY_ID = '1eaf81e2-01d5-43bb-94de-6938e35ba411';
export const DEMO_INSTANCE_ID = '263551e2-63c1-4bdc-a9c6-5a7a9ce2d056';

const PHONE_FIELDS = [
  'account_mode',
  'platform_type',
  'code_verification_status',
  'name_status',
  'quality_rating',
  'status',
  'is_official_business_account',
  'is_pin_enabled',
  'is_on_biz_app',
  'messaging_limit_tier',
  'throughput',
  'webhook_configuration',
];

const WABA_FIELDS = [
  'account_mode',
  'business_verification_status',
  'ownership_type',
  'account_review_status',
];

function makeError(code) {
  const err = new Error('Meta diagnose failed');
  err.code = code;
  return err;
}

function emptySection() {
  return {
    available: false,
    error: null,
    graph_status: null,
    meta_error_code: null,
    meta_subcode: null,
  };
}

function sectionFailure(err) {
  const code = err && typeof err === 'object' ? err.code : undefined;
  const error = code === 'graph_timeout' ? 'timeout'
    : code === 'graph_network_error' ? 'network'
    : code === 'graph_invalid_response' ? 'invalid_response'
    : 'graph_failed';
  return {
    available: false,
    error,
    graph_status: typeof err?.graphStatus === 'number' ? err.graphStatus : null,
    meta_error_code: typeof err?.metaErrorCode === 'number' ? err.metaErrorCode : null,
    meta_subcode: typeof err?.metaSubcode === 'number' ? err.metaSubcode : null,
  };
}

async function fetchGet(url, accessToken) {
  let res;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GRAPH_TIMEOUT_MS);
    try {
      res = await fetch(url, {
        method: 'GET',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw makeError('graph_timeout');
    throw makeError('graph_network_error');
  }
  return res;
}

async function readGraphError(res) {
  try {
    const payload = await res.json();
    const code = payload?.error?.code;
    const subcode = payload?.error?.error_subcode;
    const message = payload?.error?.message;
    const match = typeof message === 'string'
      ? message.match(/nonexisting field \(([a-z_]{1,64})\)/)
      : null;
    return {
      code: typeof code === 'number' ? code : null,
      subcode: typeof subcode === 'number' ? subcode : null,
      field: match ? match[1] : null,
    };
  } catch {
    return { code: null, subcode: null, field: null };
  }
}

async function readFields(accessToken, nodeId, fields) {
  if (typeof nodeId !== 'string' || !META_ID_RE.test(nodeId)) {
    throw makeError('graph_invalid_response');
  }
  const pending = [...fields];
  const unavailable = [];
  while (pending.length > 0) {
    const { graphVersion } = getMetaServerConfig();
    const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${nodeId}`);
    url.searchParams.set('fields', pending.join(','));
    const res = await fetchGet(url, accessToken);
    if (res.ok) {
      let payload;
      try {
        payload = await res.json();
      } catch {
        throw makeError('graph_invalid_response');
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw makeError('graph_invalid_response');
      }
      return { payload, unavailable };
    }
    const info = await readGraphError(res);
    if (res.status === 400 && info.code === 100 && info.field && pending.includes(info.field)) {
      pending.splice(pending.indexOf(info.field), 1);
      unavailable.push(info.field);
      continue;
    }
    const err = makeError('graph_failed');
    err.graphStatus = res.status;
    err.metaErrorCode = info.code;
    err.metaSubcode = info.subcode;
    throw err;
  }
  return { payload: {}, unavailable };
}

function readEnum(payload, key, unavailable) {
  if (unavailable.includes(key) || !Object.prototype.hasOwnProperty.call(payload, key)) return null;
  const value = payload[key];
  if (typeof value === 'string' && ENUM_RE.test(value)) return value;
  const nested = value?.score ?? value?.level;
  if (typeof nested === 'string' && ENUM_RE.test(nested)) return nested;
  return null;
}

function readBool(payload, key, unavailable) {
  if (unavailable.includes(key) || !Object.prototype.hasOwnProperty.call(payload, key)) return null;
  return typeof payload[key] === 'boolean' ? payload[key] : null;
}

function describeUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const expected = new URL(PROD_WEBHOOK);
  const path = url.pathname.replace(/\/$/, '') || '/';
  const matches = url.host === expected.host
    && path === expected.pathname
    && url.search === ''
    && url.hash === '';
  return { matches_prod_webhook: matches, host: url.host, path };
}

function webhookUrl(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value.application ?? value.override_callback_uri;
  return typeof candidate === 'string' ? candidate : null;
}

async function readSubscribedApps(accessToken, wabaId) {
  const { graphVersion, appId } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${wabaId}/subscribed_apps`);
  const res = await fetchGet(url, accessToken);
  if (!res.ok) {
    const info = await readGraphError(res);
    const err = makeError('graph_failed');
    err.graphStatus = res.status;
    err.metaErrorCode = info.code;
    err.metaSubcode = info.subcode;
    throw err;
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('graph_invalid_response');
  }
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const apps = [];
  for (const row of rows) {
    const raw = row?.whatsapp_business_api_data?.id ?? row?.id;
    const id = typeof raw === 'number' ? String(raw) : raw;
    if (typeof id !== 'string' || !META_ID_RE.test(id)) continue;
    const override = typeof row?.override_callback_uri === 'string' && row.override_callback_uri.length > 0
      ? row.override_callback_uri
      : null;
    apps.push({ id, override });
  }
  const configured = apps.find((app) => app.id === String(appId)) ?? null;
  const described = configured?.override ? describeUrl(configured.override) : null;
  return {
    ...emptySection(),
    available: true,
    app_ids: apps.map((app) => app.id),
    configured_app_subscribed: Boolean(configured),
    override_callback_uri_present: configured ? Boolean(configured.override) : null,
    override_matches_prod_webhook: described ? described.matches_prod_webhook : null,
    override_host: described?.host ?? null,
    override_path: described?.path ?? null,
    other_override_present: apps.some((app) => app.id !== String(appId) && Boolean(app.override)),
    configured_override: configured?.override ?? null,
  };
}

async function readAppWebhook() {
  const { graphVersion, appId, appSecret } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${appId}/subscriptions`);
  url.searchParams.set('access_token', `${appId}|${appSecret}`);
  const res = await fetchGet(url, null);
  if (!res.ok) {
    const info = await readGraphError(res);
    const err = makeError('graph_failed');
    err.graphStatus = res.status;
    err.metaErrorCode = info.code;
    err.metaSubcode = info.subcode;
    throw err;
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('graph_invalid_response');
  }
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const row = rows.find((item) => item?.object === 'whatsapp_business_account') ?? null;
  const described = row ? describeUrl(row.callback_url) : null;
  const fields = Array.isArray(row?.fields)
    ? row.fields.filter((field) => typeof field === 'string' && SCOPE_RE.test(field))
    : [];
  return {
    ...emptySection(),
    available: true,
    active: typeof row?.active === 'boolean' ? row.active : null,
    fields,
    messages_subscribed: fields.includes('messages'),
    matches_prod_webhook: described ? described.matches_prod_webhook : null,
    host: described?.host ?? null,
    path: described?.path ?? null,
    callback_url: typeof row?.callback_url === 'string' ? row.callback_url : null,
  };
}

async function readCredential(accessToken, wabaId) {
  const { graphVersion, appId, appSecret } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/debug_token`);
  url.searchParams.set('input_token', accessToken);
  url.searchParams.set('access_token', `${appId}|${appSecret}`);
  const res = await fetchGet(url, null);
  if (!res.ok) {
    const info = await readGraphError(res);
    const err = makeError('graph_failed');
    err.graphStatus = res.status;
    err.metaErrorCode = info.code;
    err.metaSubcode = info.subcode;
    throw err;
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('graph_invalid_response');
  }
  const data = payload?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw makeError('graph_invalid_response');
  }
  const scopes = Array.isArray(data.scopes)
    ? data.scopes.filter((scope) => typeof scope === 'string' && SCOPE_RE.test(scope))
    : [];
  const granular = Array.isArray(data.granular_scopes) ? data.granular_scopes : [];
  const management = granular.find((entry) => entry?.scope === 'whatsapp_business_management') ?? null;
  const messaging = granular.find((entry) => entry?.scope === 'whatsapp_business_messaging') ?? null;
  return {
    ...emptySection(),
    available: true,
    type: typeof data.type === 'string' && ENUM_RE.test(data.type) ? data.type : null,
    is_valid: typeof data.is_valid === 'boolean' ? data.is_valid : null,
    expires_at: typeof data.expires_at === 'number' ? data.expires_at : null,
    scopes,
    app_id_matches: String(data.app_id ?? '') === String(appId),
    management: scopeTarget(management, wabaId),
    messaging: scopeTarget(messaging, wabaId),
  };
}

function scopeTarget(entry, wabaId) {
  if (!entry) return { present: false, target_mode: 'absent', waba_included: null };
  if (!Object.prototype.hasOwnProperty.call(entry, 'target_ids')) {
    return { present: true, target_mode: 'unrestricted', waba_included: null };
  }
  if (!Array.isArray(entry.target_ids)) {
    return { present: true, target_mode: 'invalid', waba_included: null };
  }
  return {
    present: true,
    target_mode: 'listed',
    waba_included: entry.target_ids.some((id) => String(id) === wabaId),
  };
}

function effectiveCallback(subscribed, appWebhook, phoneUrl) {
  if (subscribed?.configured_override) {
    const described = describeUrl(subscribed.configured_override);
    return {
      source: 'waba_override',
      matches_prod_webhook: described ? described.matches_prod_webhook : false,
      host: described?.host ?? null,
      path: described?.path ?? null,
    };
  }
  if (phoneUrl) {
    const described = describeUrl(phoneUrl);
    return {
      source: 'phone_webhook',
      matches_prod_webhook: described ? described.matches_prod_webhook : false,
      host: described?.host ?? null,
      path: described?.path ?? null,
    };
  }
  if (appWebhook?.callback_url) {
    const described = describeUrl(appWebhook.callback_url);
    return {
      source: 'app_subscription',
      matches_prod_webhook: described ? described.matches_prod_webhook : false,
      host: described?.host ?? null,
      path: described?.path ?? null,
    };
  }
  return { source: 'unknown', matches_prod_webhook: null, host: null, path: null };
}

function publicSubscribed(result) {
  if (!result.available) return { ...emptySection(), ...result, app_ids: [] };
  return {
    available: true,
    error: null,
    graph_status: null,
    meta_error_code: null,
    meta_subcode: null,
    app_ids: result.app_ids,
    configured_app_subscribed: result.configured_app_subscribed,
    override_callback_uri_present: result.override_callback_uri_present,
    override_matches_prod_webhook: result.override_matches_prod_webhook,
    override_host: result.override_host,
    override_path: result.override_path,
    other_override_present: result.other_override_present,
  };
}

function publicAppWebhook(result) {
  if (!result.available) return { ...emptySection(), ...result, fields: [] };
  return {
    available: true,
    error: null,
    graph_status: null,
    meta_error_code: null,
    meta_subcode: null,
    active: result.active,
    fields: result.fields,
    messages_subscribed: result.messages_subscribed,
    matches_prod_webhook: result.matches_prod_webhook,
    host: result.host,
    path: result.path,
  };
}

function publicObject(kind, result) {
  if (!result.available) {
    return { ...emptySection(), ...result, unavailable_fields: [] };
  }
  const { payload, unavailable } = result;
  if (kind === 'phone') {
    const phoneWebhook = webhookUrl(payload.webhook_configuration);
    const described = phoneWebhook ? describeUrl(phoneWebhook) : null;
    return {
      ...emptySection(),
      available: true,
      unavailable_fields: unavailable,
      account_mode: readEnum(payload, 'account_mode', unavailable),
      platform_type: readEnum(payload, 'platform_type', unavailable),
      code_verification_status: readEnum(payload, 'code_verification_status', unavailable),
      name_status: readEnum(payload, 'name_status', unavailable),
      quality_rating: readEnum(payload, 'quality_rating', unavailable),
      status: readEnum(payload, 'status', unavailable),
      messaging_limit_tier: readEnum(payload, 'messaging_limit_tier', unavailable),
      throughput_level: readEnum(payload, 'throughput', unavailable),
      is_official_business_account: readBool(payload, 'is_official_business_account', unavailable),
      is_pin_enabled: readBool(payload, 'is_pin_enabled', unavailable),
      is_on_biz_app: readBool(payload, 'is_on_biz_app', unavailable),
      webhook_override_present: described
        ? true
        : (unavailable.includes('webhook_configuration') || !Object.prototype.hasOwnProperty.call(payload, 'webhook_configuration')
          ? null
          : false),
      webhook_override_matches_prod: described?.matches_prod_webhook ?? null,
      webhook_host: described?.host ?? null,
      webhook_path: described?.path ?? null,
      phone_webhook_url: phoneWebhook,
    };
  }
  return {
    ...emptySection(),
    available: true,
    unavailable_fields: unavailable,
    account_mode: readEnum(payload, 'account_mode', unavailable),
    business_verification_status: readEnum(payload, 'business_verification_status', unavailable),
    ownership_type: readEnum(payload, 'ownership_type', unavailable),
    account_review_status: readEnum(payload, 'account_review_status', unavailable),
  };
}

async function settle(task) {
  try {
    return await task;
  } catch (err) {
    return sectionFailure(err);
  }
}

/**
 * @param {string} accessToken
 * @param {{ wabaId: string, phoneNumberId: string }} ids
 */
export async function diagnoseDemoMeta(accessToken, { wabaId, phoneNumberId }) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('graph_invalid_response');
  }
  const [subscribedRaw, appRaw, wabaRaw, phoneRaw, credentialRaw] = await Promise.all([
    settle(readSubscribedApps(accessToken, wabaId)),
    settle(readAppWebhook()),
    settle(readFields(accessToken, wabaId, WABA_FIELDS).then((value) => ({ ...emptySection(), available: true, ...value }))),
    settle(readFields(accessToken, phoneNumberId, PHONE_FIELDS).then((value) => ({ ...emptySection(), available: true, ...value }))),
    settle(readCredential(accessToken, wabaId)),
  ]);

  const subscribed = publicSubscribed(subscribedRaw);
  const appWebhook = publicAppWebhook(appRaw);
  const phone = publicObject('phone', phoneRaw);
  const waba = publicObject('waba', wabaRaw);
  const phoneWebhookUrl = phone.phone_webhook_url ?? null;
  delete phone.phone_webhook_url;
  const credential = credentialRaw.available
    ? {
      available: true,
      error: null,
      graph_status: null,
      meta_error_code: null,
      meta_subcode: null,
      type: credentialRaw.type,
      is_valid: credentialRaw.is_valid,
      expires_at: credentialRaw.expires_at,
      scopes: credentialRaw.scopes,
      app_id_matches: credentialRaw.app_id_matches,
      management: credentialRaw.management,
      messaging: credentialRaw.messaging,
    }
    : {
      ...emptySection(),
      ...credentialRaw,
      scopes: [],
      type: null,
      is_valid: null,
      expires_at: null,
      app_id_matches: null,
      management: { present: false, target_mode: 'absent', waba_included: null },
      messaging: { present: false, target_mode: 'absent', waba_included: null },
    };

  return {
    ok: true,
    subscribed_apps: subscribed,
    app_webhook: appWebhook,
    effective_callback: effectiveCallback(
      subscribedRaw.available ? subscribedRaw : null,
      appRaw.available ? appRaw : null,
      phoneWebhookUrl,
    ),
    waba,
    phone,
    credential,
  };
}
