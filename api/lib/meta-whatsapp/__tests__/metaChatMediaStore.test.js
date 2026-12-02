import { describe, expect, it } from 'vitest';
import {
  canSignMetaChatAsset,
  conversationPreviewUrl,
  isAuthorizedMetaChatStorageKey,
  signMetaChatObject,
} from '../metaChatMediaStore.js';
import {
  planMetaChatCopy,
  planMetaChatRollback,
  planPostDeployReconcile,
  reconcileMetaChatObject,
} from '../metaChatMediaMigration.js';

const COMPANY = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const OBJECT_ID = 'cccccccc-0000-4000-8000-000000000003';
const CONVERSATION = 'dddddddd-0000-4000-8000-000000000004';
const ASSET = 'eeeeeeee-0000-4000-8000-000000000005';
const KEY = `biblioteca/companies/${COMPANY}/meta-inbound/${OBJECT_ID}/photo.jpg`;

function row(overrides = {}) {
  return {
    id: ASSET,
    company_id: COMPANY,
    file_type: 'image',
    file_size: 12,
    preview_url: 'https://cdn.example/public.jpg',
    source_ref: 'meta-inbound:wamid.OK',
    s3_key: KEY,
    ...overrides,
  };
}

describe('chave e assinatura da mídia de conversa', () => {
  it('aceita meta-inbound e meta-outbound da empresa', () => {
    expect(isAuthorizedMetaChatStorageKey(COMPANY, KEY)).toBe(true);
    expect(isAuthorizedMetaChatStorageKey(COMPANY, `biblioteca/companies/${COMPANY}/meta-outbound/${OBJECT_ID}/media.jpg`)).toBe(true);
    expect(isAuthorizedMetaChatStorageKey(OTHER, KEY)).toBe(false);
    expect(isAuthorizedMetaChatStorageKey(COMPANY, `biblioteca/companies/${COMPANY}/meta-imports/${OBJECT_ID}/a.jpg`)).toBe(false);
    expect(isAuthorizedMetaChatStorageKey(COMPANY, `clientes/${COMPANY}/whatsapp/a.ogg`)).toBe(false);
    expect(isAuthorizedMetaChatStorageKey(COMPANY, `biblioteca/companies/${COMPANY}/meta-inbound/../a.jpg`)).toBe(false);
  });

  it('exige origem, empresa, conversa e chave antes de assinar', () => {
    const asset = row();
    const message = { id: 'm1', conversation_id: CONVERSATION, media_asset_id: ASSET };
    expect(canSignMetaChatAsset({ companyId: COMPANY, conversationId: CONVERSATION, message, asset })).toBe(true);
    expect(canSignMetaChatAsset({
      companyId: COMPANY,
      conversationId: CONVERSATION,
      message: { ...message, conversation_id: OTHER },
      asset,
    })).toBe(false);
    expect(canSignMetaChatAsset({
      companyId: OTHER,
      conversationId: CONVERSATION,
      message,
      asset,
    })).toBe(false);
    expect(conversationPreviewUrl(asset, COMPANY)).toBeNull();
    expect(canSignMetaChatAsset({
      companyId: COMPANY,
      conversationId: CONVERSATION,
      message,
      asset: {
        ...asset,
        source_ref: `meta-outbound-media:${OBJECT_ID}`,
        s3_key: `biblioteca/companies/${COMPANY}/meta-outbound/${OBJECT_ID}/media.jpg`,
      },
    })).toBe(true);
    expect(conversationPreviewUrl({ ...asset, source_ref: null, s3_key: 'biblioteca/companies/x/meta-imports/a.jpg', company_id: COMPANY }, COMPANY)).toBe(asset.preview_url);
  });

  it('rejeita URL pública devolvida pelo signer', async () => {
    const svc = {
      storage: {
        from: () => ({
          createSignedUrl: async () => ({ data: { signedUrl: 'https://cdn.example/object/public/photo.jpg' }, error: null }),
        }),
      },
    };
    await expect(signMetaChatObject({ svc, companyId: COMPANY, objectKey: KEY })).rejects.toMatchObject({
      code: 'meta_chat_sign_failed',
    });
  });
});

describe('migração idempotente', () => {
  it('copia só com SHA256 igual e não republica no rollback', () => {
    const hash = 'a'.repeat(64);
    const other = 'b'.repeat(64);
    const existing = planMetaChatCopy(row());
    const source = { exists: true, size: 12, sha256: hash };
    expect(reconcileMetaChatObject(existing, source, { exists: false, sha256: null }).action).toBe('copy');
    expect(reconcileMetaChatObject(existing, source, { exists: true, size: 12, sha256: hash }).action).toBe('skip_existing');
    expect(reconcileMetaChatObject(existing, source, { exists: true, size: 12, sha256: other }).action).toBe('conflict');
    expect(reconcileMetaChatObject(existing, { exists: true, size: 12 }, { exists: false }).action).toBe('unverified');

    const fresh = planPostDeployReconcile(row({ preview_url: null }));
    expect(fresh.action).toBe('verify_private');
    expect(reconcileMetaChatObject(fresh, { exists: false }, { exists: true, sha256: hash }).action).toBe('already_private');
    expect(reconcileMetaChatObject(fresh, { exists: false }, { exists: true, size: 12 }).action).toBe('unverified');
    expect(reconcileMetaChatObject(fresh, { exists: false }, { exists: false }).action).toBe('missing_private');

    expect(planMetaChatCopy(row({ source_ref: null, s3_key: `biblioteca/companies/${COMPANY}/meta-imports/${OBJECT_ID}/a.jpg` })).action).toBe('ignore');
    const rollback = planMetaChatRollback(row({ preview_url: null }));
    expect(rollback.deletePrivate).toBe(false);
    expect(rollback.republish).toBe(false);
  });
});
