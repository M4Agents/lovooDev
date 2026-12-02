import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertSignedUploadGrant,
  canAbandonOperation,
  directStorageWriteAllowed,
  magicMatches,
  parseMediaRequest,
} from '../outboundMediaContract.js';
import { claimGraphSend, markUnknown } from '../outboundMediaOperationStore.js';
import { abandonOutboundMedia, prepareOutboundMediaUpload, sendOutboundMedia } from '../outboundMediaOrchestrator.js';

const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const INSTANCE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONVERSATION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OPERATION = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const access = vi.hoisted(() => ({
  windowClosed: false,
  calls: 0,
}));

vi.mock('../outboundMediaAccess.js', () => ({
  authorizeOutboundMedia: vi.fn(async (_req, _svc, _request, options) => {
    access.calls += 1;
    if (options.requireWindow && access.windowClosed) {
      return { ok: false, status: 409, error: 'customer_service_window_closed' };
    }
    return { ok: true, auth: { userId: USER }, phoneNumberId: '12345', waId: '5511999999999' };
  }),
  resolveAccessToken: vi.fn(async () => 'token'),
}));

function request() {
  return parseMediaRequest({
    company_id: COMPANY,
    instance_id: INSTANCE,
    conversation_id: CONVERSATION,
    operation_id: OPERATION,
    mime_type: 'image/jpeg',
    size_bytes: 4,
    filename: 'foto.jpg',
  });
}

function memory() {
  const rows = [];
  const references = [];
  function builder(table) {
    const state = { filters: [], patch: null, insertRow: null, resolved: false };
    const result = () => {
      if (state.insertRow) {
        if (table === 'meta_outbound_media_operations') {
          const duplicate = rows.some((row) => row.company_id === state.insertRow.company_id && row.operation_id === state.insertRow.operation_id);
          if (duplicate) return { data: null, error: { code: '23505' } };
          const row = {
            caption: null, wamid: null, graph_media_id: null, error_code: null,
            graph_started_at: null, completed_at: null, created_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
            ...state.insertRow,
          };
          rows.push(row);
          return { data: row, error: null };
        }
        return { data: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, error: null };
      }
      const found = (table === 'company_media_library' ? references : rows)
        .filter((row) => state.filters.every(([key, value]) => row[key] === value));
      if (state.patch) {
        if (found.length !== 1) return { data: null, error: null };
        Object.assign(found[0], state.patch);
        return { data: { ...found[0] }, error: null };
      }
      return { data: found, error: null };
    };
    const api = {
      select() { return api; },
      eq(key, value) { state.filters.push([key, value]); return api; },
      limit() { return api; },
      insert(row) { state.insertRow = row; return api; },
      update(patch) { state.patch = patch; return api; },
      maybeSingle() {
        const current = result();
        return { data: Array.isArray(current.data) ? current.data[0] ?? null : current.data, error: current.error };
      },
      then(resolve) { resolve(result()); },
    };
    return api;
  }
  return {
    rows,
    references,
    from(table) { return builder(table); },
  };
}

describe('contrato da mídia outbound', () => {
  it('nega escrita direta no bucket privado e aceita só URL assinada sem upsert', () => {
    expect(directStorageWriteAllowed('meta-chat-media')).toBe(false);
    expect(directStorageWriteAllowed('aws-lovoocrm-media')).toBe(true);
    expect(assertSignedUploadGrant({ signedUrl: 'https://storage.example/object/upload/sign/a', token: 't', upsert: false }).token).toBe('t');
    expect(() => assertSignedUploadGrant({ signedUrl: 'https://storage.example/object/public/a', token: 't', upsert: false })).toThrow();
    expect(() => assertSignedUploadGrant({ signedUrl: 'https://storage.example/object/upload/sign/a', token: 't', upsert: true })).toThrow();
    expect(magicMatches('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0x00]))).toBe(true);
    expect(magicMatches('image/jpeg', Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  });

  it('não abandona envio incerto nem operação com referência', () => {
    const fresh = { status: 'unknown', wamid: null, graph_started_at: '2026-01-01T00:00:00.000Z', created_at: '2026-01-01T00:00:00.000Z' };
    expect(canAbandonOperation(fresh, { hasReference: false, nowMs: Date.parse('2026-01-02T00:00:00.000Z') })).toBe(false);
    const old = { status: 'upload_authorized', wamid: null, graph_started_at: null, completed_at: null, created_at: '2026-01-01T00:00:00.000Z' };
    expect(canAbandonOperation(old, { hasReference: true, nowMs: Date.parse('2026-01-02T00:00:00.000Z') })).toBe(false);
    expect(canAbandonOperation(old, { hasReference: false, nowMs: Date.parse('2026-01-01T03:00:00.000Z') })).toBe(true);
  });
});

describe('envio exclusivo', () => {
  beforeEach(() => {
    access.windowClosed = false;
    access.calls = 0;
  });

  it('dois claims no mesmo objeto: só o primeiro segue para a Graph', async () => {
    const svc = memory();
    const media = request();
    const storage = {
      info: vi.fn(async () => null),
      readPrefix: vi.fn(async () => new Uint8Array()),
      readObject: vi.fn(async () => Buffer.from([0xff, 0xd8, 0xff, 0x00])),
      createSignedUploadUrl: vi.fn(async () => ({ signedUrl: 'https://storage.example/object/upload/sign/a', token: 't' })),
    };
    const prepared = await prepareOutboundMediaUpload({ req: {}, svc, request: media, storage });
    expect(prepared.body.alreadyStored).toBe(false);
    expect(prepared.body.upload.signedUrl).not.toContain('/object/public/');
    storage.info.mockResolvedValue({ size: 4, contentType: 'image/jpeg' });
    storage.readPrefix.mockResolvedValue(Uint8Array.from([0xff, 0xd8, 0xff, 0x00]));
    const graph = { uploadMedia: vi.fn(async () => ({ mediaId: '99' })), sendSessionMediaMessage: vi.fn(async () => ({ messageId: 'wamid.1' })) };
    const [first, second] = await Promise.all([
      sendOutboundMedia({ req: {}, svc, request: media, storage, graph }),
      sendOutboundMedia({ req: {}, svc, request: media, storage, graph }),
    ]);
    expect(graph.uploadMedia).toHaveBeenCalledTimes(1);
    expect(graph.sendSessionMediaMessage).toHaveBeenCalledTimes(1);
    expect([first, second].some((item) => item.body.ok === true)).toBe(true);
  });

  it('resposta ambígua não autoriza outra chamada e a aceitação não duplica o wamid', async () => {
    const svc = memory();
    const media = request();
    const storage = {
      info: vi.fn(async () => ({ size: 4, contentType: 'image/jpeg' })),
      readPrefix: vi.fn(async () => Uint8Array.from([0xff, 0xd8, 0xff, 0x00])),
      createSignedUploadUrl: vi.fn(),
      readObject: vi.fn(async () => Buffer.from([0xff, 0xd8, 0xff, 0x00])),
    };
    await prepareOutboundMediaUpload({ req: {}, svc, request: media, storage: { ...storage, info: async () => null, createSignedUploadUrl: async () => ({ signedUrl: 'https://storage.example/object/upload/sign/a', token: 't' }) } });
    const graph = {
      uploadMedia: vi.fn(async () => { throw Object.assign(new Error('timeout'), { code: 'upload_media_timeout' }); }),
      sendSessionMediaMessage: vi.fn(),
    };
    const failed = await sendOutboundMedia({ req: {}, svc, request: media, storage, graph });
    expect(failed.body.error).toBe('operation_unknown');
    const again = await sendOutboundMedia({ req: {}, svc, request: media, storage, graph });
    expect(again.body.error).toBe('operation_unknown');
    expect(graph.uploadMedia).toHaveBeenCalledTimes(1);
    expect(graph.sendSessionMediaMessage).not.toHaveBeenCalled();

    const row = svc.rows[0];
    row.status = 'graph_in_flight';
    row.graph_started_at = new Date().toISOString();
    row.error_code = null;
    await markUnknown(svc, COMPANY, OPERATION, 'upload_media_timeout');
    const accepted = svc.rows[0];
    accepted.status = 'graph_accepted';
    accepted.wamid = 'wamid.1';
    accepted.error_code = null;
    const persisted = [];
    const originalFrom = svc.from.bind(svc);
    svc.from = (table) => {
      const api = originalFrom(table);
      if (table === 'meta_messages' || table === 'company_media_library' || table === 'meta_whatsapp_messages') {
        const inserts = [];
        return {
          select() { return this; },
          eq() { return this; },
          match() { return this; },
          limit() { return this; },
          insert(row) {
            inserts.push(row);
            persisted.push(row);
            return this;
          },
          maybeSingle() {
            return { data: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, error: null };
          },
          then(resolve) { resolve({ data: [], error: null }); },
        };
      }
      return api;
    };
    const recovered = await sendOutboundMedia({ req: {}, svc, request: media, storage, graph });
    expect(recovered.body.ok).toBe(true);
    expect(graph.uploadMedia).toHaveBeenCalledTimes(1);
    expect(persisted.filter((row) => row.message_type === 'image')).toHaveLength(1);
  });

  it('in_flight e unknown não reenviam nem apagam, e a recuperação ignora a janela', async () => {
    const svc = memory();
    const media = request();
    const removed = [];
    const storage = {
      info: vi.fn(async () => null),
      readPrefix: vi.fn(async () => new Uint8Array()),
      createSignedUploadUrl: vi.fn(async () => ({ signedUrl: 'https://storage.example/object/upload/sign/a', token: 't' })),
      readObject: vi.fn(),
      remove: vi.fn(async (key) => { removed.push(key); }),
    };
    const graph = { uploadMedia: vi.fn(), sendSessionMediaMessage: vi.fn() };
    await prepareOutboundMediaUpload({ req: {}, svc, request: media, storage });
    const row = svc.rows[0];
    row.status = 'graph_in_flight';
    row.graph_started_at = new Date().toISOString();
    storage.createSignedUploadUrl.mockClear();
    const resigned = await prepareOutboundMediaUpload({ req: {}, svc, request: media, storage });
    expect(resigned.status).toBe(409);
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
    expect((await sendOutboundMedia({ req: {}, svc, request: media, storage, graph })).body.error).toBe('operation_in_progress');
    expect((await abandonOutboundMedia({
      svc, storage, row, hasReference: false, nowMs: Date.now(),
    })).ok).toBe(false);

    row.status = 'unknown';
    row.error_code = 'upload_media_timeout';
    expect((await sendOutboundMedia({ req: {}, svc, request: media, storage, graph })).body.error).toBe('operation_unknown');
    expect((await abandonOutboundMedia({
      svc, storage, row, hasReference: false, nowMs: Date.now(),
    })).ok).toBe(false);

    row.status = 'graph_accepted';
    row.wamid = 'wamid.recover';
    row.error_code = null;
    access.windowClosed = true;
    access.calls = 0;
    const recovered = await sendOutboundMedia({ req: {}, svc, request: media, storage, graph });
    expect(recovered.body.ok).toBe(true);
    expect(row.status).toBe('completed');
    expect(access.calls).toBe(1);
    expect(graph.uploadMedia).not.toHaveBeenCalled();
    expect(graph.sendSessionMediaMessage).not.toHaveBeenCalled();
    expect(removed).toEqual([]);
  });

  it('cancelamento por troca de destino não remove envio incerto', async () => {
    const svc = memory();
    const removed = [];
    const row = {
      company_id: COMPANY,
      operation_id: OPERATION,
      status: 'unknown',
      wamid: null,
      object_key: 'biblioteca/companies/x/meta-outbound/y/media.jpg',
      graph_started_at: new Date().toISOString(),
      created_at: '2026-01-01T00:00:00.000Z',
    };
    const result = await abandonOutboundMedia({
      svc,
      storage: { remove: async (key) => { removed.push(key); } },
      row,
      hasReference: false,
      nowMs: Date.parse('2026-01-02T00:00:00.000Z'),
    });
    expect(result.ok).toBe(false);
    expect(removed).toEqual([]);
    const claimSvc = memory();
    claimSvc.rows.push({
      company_id: COMPANY, operation_id: OPERATION, status: 'uploaded', user_id: USER,
    });
    const first = await claimGraphSend(claimSvc, COMPANY, OPERATION, null);
    const second = await claimGraphSend(claimSvc, COMPANY, OPERATION, null);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
  });
});
