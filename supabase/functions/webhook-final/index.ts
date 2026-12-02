import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient, edgeServiceKey } from '../_shared/supabaseClient.ts'

serve(async (req) => {
  // CORS headers
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: corsHeaders })
  }

  try {
    console.log('=== WEBHOOK RECEBIDO ===')
    
    const payload = await req.json()
    console.log('Payload:', JSON.stringify(payload, null, 2))

    // Inicializar Supabase com service role (bypass auth)
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      edgeServiceKey()
    )

    // Processar via RPC
    const { data, error } = await supabase.rpc('process_uazapi_webhook', {
      p_payload: payload
    })

    if (error) {
      console.error('Erro RPC:', error)
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    console.log('Processado:', data)
    
    return new Response(JSON.stringify({ success: true, data }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Erro:', error)
    return new Response(JSON.stringify({ error: 'Internal error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }
})
