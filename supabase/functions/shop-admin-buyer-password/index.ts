import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders, decryptBuyerPassword, getServiceClient, json } from '../_shared/buyerCrypto.ts'
Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  try {
    const body = await request.json(); const jwt = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1]
    if (typeof body.buyer_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.buyer_id) || !jwt) return json({ error: 'unauthorized' }, 401, cors)
    const url = Deno.env.get('SUPABASE_URL')!; const anon = Deno.env.get('SUPABASE_ANON_KEY')!
    const userClient = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${jwt}` } } })
    const { data: userResult, error: authError } = await userClient.auth.getUser(jwt)
    if (authError || !userResult.user) return json({ error: 'unauthorized' }, 401, cors)
    const { data: isAdmin, error: adminError } = await userClient.rpc('is_admin')
    if (adminError) return json({ error: 'admin_check_failed' }, 500, cors)
    if (isAdmin !== true) return json({ error: 'forbidden' }, 403, cors)
    const { error: auditError } = await userClient.rpc('shop_audit_buyer_password_view', { p_buyer_id: body.buyer_id })
    if (auditError) return json({ error: 'audit_failed' }, 500, cors)
    const db = await getServiceClient()
    const { data: buyer, error } = await db.from('shop_buyers').select('password_enc').eq('id', body.buyer_id).single()
    if (error || !buyer) return json({ error: 'buyer_not_found' }, 404, cors)
    try { return json({ password: await decryptBuyerPassword(buyer.password_enc) }, 200, cors) }
    catch (error) {
      console.error('shop_admin_password_decrypt_failed', error instanceof Error ? error.message : 'unknown')
      return json({ error: 'password_decryption_failed' }, 500, cors)
    }
  } catch (error) {
    console.error('shop_admin_password_view_failed', error instanceof Error ? error.message : 'unknown')
    return json({ error: 'password_view_failed' }, 500, cors)
  }
})
