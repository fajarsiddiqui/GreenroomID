import { corsHeaders, decryptBuyerPassword, getServiceClient, hashToken, json, randomToken } from '../_shared/buyerCrypto.ts'
Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  try {
    const body = await request.json(); const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    if (!phone || phone.length > 100 || !password || password.length > 200) return json({ error: 'invalid_input' }, 400, cors)
    const db = await getServiceClient()
    const { data: allowed, error: rateError } = await db.rpc('shop_rate_check', { p_key: `buyer-login:${await hashToken(phone)}`, p_limit: 6, p_window_seconds: 60 })
    if (rateError || allowed !== true) return json({ error: 'rate_limited' }, 429, cors)
    const { data: buyer, error } = await db.from('shop_buyers').select('id,password_enc').eq('whatsapp', phone).maybeSingle()
    if (error) throw new Error('buyer_lookup_failed')
    if (!buyer || await decryptBuyerPassword(buyer.password_enc) !== password) return json({ error: 'invalid_credentials' }, 401, cors)
    const session = randomToken()
    const { error: sessionError } = await db.from('shop_buyer_sessions').insert({ buyer_id: buyer.id,
      token_hash: await hashToken(session), expires_at: new Date(Date.now() + 30 * 86400000).toISOString() })
    if (sessionError) throw new Error('session_create_failed')
    return json({ buyer_session: session }, 200, cors)
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown'
    console.error('shop_buyer_login_failed', reason)
    return json({ error: reason === 'server_configuration_error' ? 'buyer_key_not_configured'
      : reason === 'OperationError' || reason === 'invalid_ciphertext' ? 'password_decryption_failed' : 'login_failed' }, 500, cors)
  }
})
