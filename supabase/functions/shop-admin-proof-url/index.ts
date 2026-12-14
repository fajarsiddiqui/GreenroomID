import { createClient } from 'npm:@supabase/supabase-js@2'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const json = (body: Record<string, unknown>, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin')
  const allowed = (Deno.env.get('SHOP_ALLOWED_ORIGIN') ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (!origin || !allowed.includes(origin)) return json({ error: 'origin_not_allowed' }, 403, {})
  const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', Vary: 'Origin' }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  const jwt = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1]
  const url = Deno.env.get('SUPABASE_URL')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!jwt) return json({ error: 'unauthorized' }, 401, cors)
  if (!url || !anon || !service) return json({ error: 'server_configuration_error' }, 500, cors)
  const caller = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false } })
  const { data: user, error: authError } = await caller.auth.getUser(jwt)
  if (authError || !user.user) return json({ error: 'unauthorized' }, 401, cors)
  const { data: admin, error: adminError } = await caller.rpc('is_admin')
  if (adminError) return json({ error: 'admin_check_failed' }, 500, cors)
  if (admin !== true) return json({ error: 'forbidden' }, 403, cors)
  let body: { order_id?: unknown }
  try { body = await request.json() } catch { return json({ error: 'invalid_json' }, 400, cors) }
  if (typeof body.order_id !== 'string' || !uuid.test(body.order_id)) return json({ error: 'invalid_input' }, 400, cors)
  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: order, error: lookupError } = await db.from('shop_orders').select('proof_path').eq('id', body.order_id).maybeSingle()
  if (lookupError) return json({ error: 'lookup_failed' }, 500, cors)
  if (!order?.proof_path) return json({ error: 'proof_not_found' }, 404, cors)
  const { data, error } = await db.storage.from('proofs').createSignedUrl(order.proof_path, 120)
  if (error || !data?.signedUrl) return json({ error: 'proof_url_failed' }, 500, cors)
  return json({ signed_url: data.signedUrl }, 200, cors)
})
