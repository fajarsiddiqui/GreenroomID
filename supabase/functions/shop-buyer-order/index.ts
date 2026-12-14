import { corsHeaders, decryptBuyerPassword, encryptBuyerPassword, getServiceClient, hashToken, json, randomToken } from '../_shared/buyerCrypto.ts'

Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  try {
    const body = await request.json()
    const phone = typeof body.phone === 'string' ? body.phone.trim() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const city = typeof body.city === 'string' ? body.city.trim() : ''
    const device = typeof body.device === 'string' ? body.device.trim() : ''
    if (!/^[0-9a-f-]{36}$/i.test(body.variant_id) || !phone || phone.length > 100 || password.length < 8 || password.length > 200
      || !name || name.length > 100 || !city || city.length > 100 || !device || device.length > 100) return json({ error: 'invalid_input' }, 400, cors)
    const db = await getServiceClient()
    const { data: allowed, error: rateError } = await db.rpc('shop_rate_check', { p_key: `buyer-checkout:${await hashToken(phone)}`, p_limit: 5, p_window_seconds: 3600 })
    if (rateError || allowed !== true) return json({ error: 'rate_limited_phone_daily' }, 429, cors)
    const { data: existing, error: lookupError } = await db.from('shop_buyers').select('id,password_enc').eq('whatsapp', phone).maybeSingle()
    if (lookupError) throw new Error('buyer_lookup_failed')
    let buyerId: string
    if (existing) {
      const storedPassword = await decryptBuyerPassword(existing.password_enc)
      if (storedPassword !== password) return json({ error: 'password_mismatch' }, 409, cors)
      buyerId = existing.id
    } else {
      const { data: created, error } = await db.from('shop_buyers').insert({ whatsapp: phone, password_enc: await encryptBuyerPassword(password) }).select('id').single()
      if (error) {
        if (error.code === '23505') return json({ error: 'buyer_exists_retry' }, 409, cors)
        throw new Error('buyer_create_failed')
      }
      buyerId = created.id
    }
    const { data: order, error: orderError } = await db.rpc('shop_create_buyer_order', {
      p_variant_id: body.variant_id, p_buyer_id: buyerId, p_buyer_name: name,
      p_buyer_phone: phone, p_buyer_device: device, p_buyer_city: city,
    })
    if (orderError) return json({ error: orderError.message }, 409, cors)
    const session = randomToken()
    const { error: sessionError } = await db.from('shop_buyer_sessions').insert({
      buyer_id: buyerId, token_hash: await hashToken(session), expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    })
    if (sessionError) throw new Error('session_create_failed')
    return json({ ...order, buyer_session: session }, 200, cors)
  } catch (error) {
    console.error('shop_buyer_order_failed', error instanceof Error ? error.message : 'unknown')
    return json({ error: 'buyer_order_failed' }, 500, cors)
  }
})
