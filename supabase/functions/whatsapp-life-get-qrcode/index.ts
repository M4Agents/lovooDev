import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient, edgePublishableKey, edgeServiceKey } from '../_shared/supabaseClient.ts';
import { handleQrCodeRequest } from './qrRequest.js';

serve((req) => {
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  return handleQrCodeRequest(req, {
    createUserClient(accessToken: string) {
      const key = edgePublishableKey();
      if (!url || !key) throw new Error('config');
      return createClient(url, key, {
        global: { headers: { Authorization: `Bearer ${accessToken}` } },
      });
    },
    createServiceClient() {
      const key = edgeServiceKey();
      if (!url || !key) throw new Error('config');
      return createClient(url, key);
    },
    fetch,
    now: () => new Date(),
  });
});
