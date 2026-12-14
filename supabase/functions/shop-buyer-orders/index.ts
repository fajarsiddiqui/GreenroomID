import { corsHeaders, getServiceClient, json, validateBuyerSession } from '../_shared/buyerCrypto.ts'
Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  try {
    const body = await request.json(); if (typeof body.session !== 'string' || !/^[0-9a-f]{64}$/i.test(body.session)) return json({ error: 'unauthorized' }, 401, cors)
    const db = await getServiceClient(); const { buyerId } = await validateBuyerSession(db, body.session)
    const { data, error } = await db.from('shop_orders').select('id,order_code,created_at,price,status,receipt_status,money_status,access_status,access_started_at,access_expires_at,variant:shop_variants(option_values,product:shop_products(name))')
      .eq('buyer_id', buyerId).order('created_at', { ascending: false })
    if (error) throw new Error('orders_lookup_failed')
    const now = Date.now()
    const orders = (data ?? []).map((order: any) => ({ ...order, product: order.variant?.product ?? null, access_status: order.access_status === 'active' && order.access_expires_at && Date.parse(order.access_expires_at) <= now ? 'expired' : order.access_status }))
    return json({ orders }, 200, cors)
  } catch (error) {
    return json({ error: error instanceof Error && error.message === 'unauthorized' ? 'unauthorized' : 'orders_failed' }, 401, cors)
  }
})
