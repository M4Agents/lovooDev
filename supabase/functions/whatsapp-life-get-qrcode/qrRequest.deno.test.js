import { assertEquals } from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import { handleQrCodeRequest } from './qrRequest.js';

function request(method, authorization) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set('Authorization', authorization);
  return new Request('https://local.test/functions/v1/whatsapp-life-get-qrcode', {
    method,
    headers,
  });
}

Deno.test('OPTIONS não cria cliente nem chama o provedor', async () => {
  let created = 0;
  const response = await handleQrCodeRequest(request('OPTIONS', 'Bearer session-fixture'), {
    createUserClient() { created += 1; },
    createServiceClient() { created += 1; },
    fetch() { throw new Error('provider'); },
    now() { return new Date(); },
  });
  assertEquals(response.status, 200);
  assertEquals(await response.text(), 'ok');
  assertEquals(created, 0);
});

Deno.test('Authorization ausente responde unauthenticated', async () => {
  const response = await handleQrCodeRequest(request('POST'), {
    createUserClient() { throw new Error('não deveria criar cliente'); },
    createServiceClient() { throw new Error('não deveria criar cliente'); },
    fetch() { throw new Error('provider'); },
    now() { return new Date(); },
  });
  assertEquals(response.status, 401);
  assertEquals(await response.json(), { success: false, error: 'unauthenticated' });
});

Deno.test('token rejeitado pelo Auth não consulta credencial', async () => {
  let tokenReads = 0;
  const response = await handleQrCodeRequest(request('POST', 'Bearer invalid-fixture'), {
    createUserClient() {
      return {
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'invalid' } }) },
        from() { tokenReads += 1; },
      };
    },
    createServiceClient() { throw new Error('não deveria criar cliente administrativo'); },
    fetch() { throw new Error('provider'); },
    now() { return new Date(); },
  });
  assertEquals(response.status, 401);
  assertEquals(tokenReads, 0);
});
