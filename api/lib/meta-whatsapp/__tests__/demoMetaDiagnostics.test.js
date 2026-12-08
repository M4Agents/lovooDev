import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../config.js', () => ({
  getMetaServerConfig: () => ({
    appId: '111',
    appSecret: 'segredo-teste',
    configId: '222',
    graphVersion: 'v26.0',
  }),
}));

import { diagnoseDemoMeta } from '../demoMetaDiagnostics.js';

const TOKEN = 'token-demo';
const WABA = '1871';
const PHONE = '555000';
const PROD = 'https://app.lovoocrm.com/api/whatsapp/meta/webhook';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function route(url) {
  const href = String(url);
  if (href.includes('/subscribed_apps')) return 'subscribed';
  if (href.includes('/subscriptions')) return 'app';
  if (href.includes('/debug_token')) return 'debug';
  if (href.includes(`/${PHONE}?`)) return 'phone';
  if (href.includes(`/${WABA}?`)) return 'waba';
  return 'other';
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

describe('diagnóstico somente leitura da Demo', () => {
  it('confirma o webhook do app quando a WABA não tem override', async () => {
    fetch.mockImplementation(async (url, options) => {
      expect(options.method).toBe('GET');
      expect(options.body).toBeUndefined();
      const kind = route(url);
      if (kind === 'subscribed') {
        return jsonResponse({
          data: [{ whatsapp_business_api_data: { id: '111' } }],
        });
      }
      if (kind === 'app') {
        expect(String(url)).toContain('access_token=111%7Csegredo-teste');
        expect(String(url)).not.toContain(TOKEN);
        return jsonResponse({
          data: [{
            object: 'whatsapp_business_account',
            callback_url: PROD,
            active: true,
            fields: ['messages'],
          }],
        });
      }
      if (kind === 'debug') {
        return jsonResponse({
          data: {
            type: 'USER',
            is_valid: true,
            expires_at: 0,
            app_id: '111',
            scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
            granular_scopes: [
              { scope: 'whatsapp_business_management', target_ids: [WABA] },
              { scope: 'whatsapp_business_messaging' },
            ],
            user_id: '999',
          },
        });
      }
      if (kind === 'phone') {
        const href = String(url);
        if (href.includes('account_mode')) {
          return jsonResponse({
            error: {
              code: 100,
              message: '(#100) Tried accessing nonexisting field (account_mode) on node type (WhatsAppBusinessPhoneNumber)',
            },
          }, 400);
        }
        return jsonResponse({
          platform_type: 'CLOUD_API',
          code_verification_status: 'VERIFIED',
          name_status: 'APPROVED',
          quality_rating: 'GREEN',
          status: 'CONNECTED',
          is_official_business_account: false,
          throughput: { level: 'STANDARD' },
        });
      }
      if (kind === 'waba') {
        const href = String(url);
        if (href.includes('account_mode')) {
          return jsonResponse({
            error: {
              code: 100,
              message: '(#100) Tried accessing nonexisting field (account_mode) on node type (WhatsAppBusinessAccount)',
            },
          }, 400);
        }
        return jsonResponse({
          business_verification_status: 'verified',
          ownership_type: 'CLIENT_OWNED',
          account_review_status: 'APPROVED',
        });
      }
      throw new Error(String(url));
    });

    const report = await diagnoseDemoMeta(TOKEN, { wabaId: WABA, phoneNumberId: PHONE });
    const encoded = JSON.stringify(report);

    expect(encoded).not.toContain(TOKEN);
    expect(encoded).not.toContain('segredo-teste');
    expect(encoded).not.toContain('999');
    expect(report.subscribed_apps.configured_app_subscribed).toBe(true);
    expect(report.subscribed_apps.override_callback_uri_present).toBe(false);
    expect(report.effective_callback).toEqual({
      source: 'app_subscription',
      matches_prod_webhook: true,
      host: 'app.lovoocrm.com',
      path: '/api/whatsapp/meta/webhook',
    });
    expect(report.app_webhook.messages_subscribed).toBe(true);
    expect(report.waba.account_mode).toBeNull();
    expect(report.waba.unavailable_fields).toContain('account_mode');
    expect(report.waba.business_verification_status).toBe('verified');
    expect(report.waba.ownership_type).toBe('CLIENT_OWNED');
    expect(report.phone.account_mode).toBeNull();
    expect(report.phone.unavailable_fields).toContain('account_mode');
    expect(report.phone.platform_type).toBe('CLOUD_API');
    expect(report.phone.code_verification_status).toBe('VERIFIED');
    expect(report.phone.name_status).toBe('APPROVED');
    expect(report.phone.quality_rating).toBe('GREEN');
    expect(report.phone.throughput_level).toBe('STANDARD');
    expect(report.credential.type).toBe('USER');
    expect(report.credential.scopes).toEqual([
      'whatsapp_business_management',
      'whatsapp_business_messaging',
    ]);
    expect(report.credential.management).toEqual({
      present: true,
      target_mode: 'listed',
      waba_included: true,
    });
    expect(report.credential.messaging.target_mode).toBe('unrestricted');
    expect(fetch.mock.calls.every((call) => call[1].method === 'GET')).toBe(true);
  });

  it('trata override da WABA como URL efetiva e descarta a query', async () => {
    fetch.mockImplementation(async (url) => {
      const kind = route(url);
      if (kind === 'subscribed') {
        return jsonResponse({
          data: [{
            whatsapp_business_api_data: { id: '111' },
            override_callback_uri: 'https://evil.example/hook?token=abc',
          }],
        });
      }
      if (kind === 'app') {
        return jsonResponse({
          data: [{
            object: 'whatsapp_business_account',
            callback_url: PROD,
            active: true,
            fields: ['messages'],
          }],
        });
      }
      if (kind === 'debug') {
        return jsonResponse({ data: { type: 'SYSTEM_USER', is_valid: true, app_id: '111', scopes: [] } });
      }
      if (kind === 'phone') return jsonResponse({ platform_type: 'CLOUD_API', account_mode: 'LIVE' });
      if (kind === 'waba') return jsonResponse({ account_mode: 'LIVE' });
      throw new Error(String(url));
    });

    const report = await diagnoseDemoMeta(TOKEN, { wabaId: WABA, phoneNumberId: PHONE });
    const encoded = JSON.stringify(report);

    expect(encoded).not.toContain('abc');
    expect(encoded).not.toContain('token=');
    expect(report.effective_callback.source).toBe('waba_override');
    expect(report.effective_callback.matches_prod_webhook).toBe(false);
    expect(report.effective_callback.host).toBe('evil.example');
    expect(report.effective_callback.path).toBe('/hook');
    expect(report.phone.account_mode).toBe('LIVE');
    expect(report.waba.account_mode).toBe('LIVE');
  });
});
