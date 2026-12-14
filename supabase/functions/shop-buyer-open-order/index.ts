import { corsHeaders, getServiceClient, hashToken, json, validateBuyerSession } from '../_shared/buyerCrypto.ts'

async function decryptAccount(value: string) {
  const hex = Deno.env.get('ACCOUNT_ENC_KEY') ?? ''
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('server_configuration_error')
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(hex.match(/../g)!, (part) => parseInt(part, 16)), 'AES-GCM', false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))
  return new TextDecoder().decode(plain)
}
Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  try {
    const body = await request.json()
    if (typeof body.order_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.order_id)) return json({ error: 'invalid_input' }, 400, cors)
    const db = await getServiceClient(); let buyerId: string | null = null; let linkHash: string | null = null
    if (typeof body.session === 'string' && /^[0-9a-f]{64}$/i.test(body.session)) buyerId = (await validateBuyerSession(db, body.session)).buyerId
    else if (typeof body.link_token === 'string' && /^[0-9a-f]{64}$/i.test(body.link_token)) linkHash = await hashToken(body.link_token)
    else return json({ error: 'unauthorized' }, 401, cors)
    const { data: opened, error: openError } = await db.rpc('shop_buyer_open_order', { p_order_id: body.order_id, p_buyer_id: buyerId, p_link_hash: linkHash })
    if (openError) return json({ error: 'access_unavailable' }, 403, cors)
    if (opened?.error === 'access_expired') return json({ error: 'access_expired' }, 410, cors)
    const { data: account, error: accountError } = await db.from('shop_accounts').select('email,password_enc,totp_secret_enc')
      .eq('id', opened.account_id).maybeSingle()
    if (accountError || !account) throw new Error('account_lookup_failed')
    const { data: order } = await db.from('shop_orders').select('variant:shop_variants(product:shop_products(name,terms))').eq('id', body.order_id).single()
    const { data: buyer } = buyerId ? await db.from('shop_buyers').select('whatsapp').eq('id', buyerId).single() : { data: null }
    return json({ order_code: opened.order_code, email: account.email, password: await decryptAccount(account.password_enc),
      has_totp: !!account.totp_secret_enc, product: (order as any)?.variant?.product ?? null, access_expires_at: opened.access_expires_at,
      buyer_whatsapp: buyer?.whatsapp ?? null }, 200, cors)
  } catch (error) {
    console.error('shop_buyer_open_failed', error instanceof Error ? error.message : 'unknown')
    return json({ error: 'access_unavailable' }, 403, cors)
  }
})
