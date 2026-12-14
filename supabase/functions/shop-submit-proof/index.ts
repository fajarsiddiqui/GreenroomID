import { createClient } from 'npm:@supabase/supabase-js@2'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const tokenPattern = /^[0-9a-f]{64}$/i
const maxSize = 5 * 1024 * 1024
const types: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const json = (body: Record<string, unknown>, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

async function hashToken(raw: string) {
  const bytes = new Uint8Array(32)
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(raw.slice(i * 2, i * 2 + 2), 16)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (request) => {
  const origin = request.headers.get('Origin')
  const allowed = (Deno.env.get('SHOP_ALLOWED_ORIGIN') ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (!origin || !allowed.includes(origin)) return json({ error: 'origin_not_allowed' }, 403, {})
  const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', Vary: 'Origin' }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  const url = Deno.env.get('SUPABASE_URL')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !service) return json({ error: 'server_configuration_error' }, 500, cors)
  let form: FormData
  try { form = await request.formData() } catch { return json({ error: 'invalid_form' }, 400, cors) }
  const orderId = form.get('order_id')
  const rawToken = form.get('token')
  const methodId = form.get('method_id')
  const file = form.get('file')
  if (typeof orderId !== 'string' || !uuid.test(orderId) || typeof rawToken !== 'string' || !tokenPattern.test(rawToken)
    || typeof methodId !== 'string' || !uuid.test(methodId) || !(file instanceof File)
    || !types[file.type] || file.size < 1 || file.size > maxSize) return json({ error: 'invalid_input' }, 400, cors)

  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  const tokenHash = await hashToken(rawToken)
  const { data: order, error: lookupError } = await db.from('shop_orders')
    .select('id,token_hash,status,receipt_status,buyer_id,expires_at,proof_path').eq('id', orderId).maybeSingle()
  if (lookupError) return json({ error: 'lookup_failed' }, 500, cors)
  if (!order || order.token_hash !== tokenHash) return json({ error: 'unauthorized' }, 401, cors)
  if ((!order.buyer_id && (order.status !== 'draft' || order.proof_path))
    || (order.buyer_id && (!['draft', 'waiting_verification'].includes(order.status)
    || (order.status === 'waiting_verification' && order.receipt_status !== 'needs_reupload')))) return json({ error: 'invalid_status' }, 409, cors)
  if (order.expires_at && Date.parse(order.expires_at) <= Date.now()) return json({ error: 'order_expired' }, 409, cors)
  const { data: method, error: methodError } = await db.from('shop_payment_methods').select('id')
    .eq('id', methodId).eq('kind', 'qris').eq('is_active', true).maybeSingle()
  if (methodError) return json({ error: 'lookup_failed' }, 500, cors)
  if (!method) return json({ error: 'invalid_method' }, 400, cors)

  const path = `${orderId}/${crypto.randomUUID()}.${types[file.type]}`
  const fileBytes = new Uint8Array(await file.arrayBuffer())
  const imageHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', fileBytes)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const uploaded = await db.storage.from('proofs').upload(path, fileBytes, { contentType: file.type, upsert: false })
  if (uploaded.error) return json({ error: 'upload_failed' }, 500, cors)
  if (!order.buyer_id) {
    const recordedLegacy = await db.rpc('shop_record_proof_upload', { p_order_id: orderId, p_token_hash: tokenHash, p_proof_path: path, p_method_id: methodId })
    if (recordedLegacy.error) {
      await db.storage.from('proofs').remove([path])
      const code = recordedLegacy.error.message === 'order_expired' ? 'order_expired' : recordedLegacy.error.message === 'unauthorized' ? 'unauthorized' : 'invalid_status'
      return json({ error: code }, 409, cors)
    }
    return json({ ok: true, legacy: true }, 200, cors)
  }
  const recorded = await db.rpc('shop_register_receipt_attempt', {
    p_order_id: orderId, p_token_hash: tokenHash, p_proof_path: path, p_method_id: methodId,
    p_image_sha256: imageHash, p_buyer_ip_hash: null,
  })
  if (recorded.error) {
    await db.storage.from('proofs').remove([path])
    const code = recorded.error.message === 'order_expired' ? 'order_expired'
      : recorded.error.message === 'unauthorized' ? 'unauthorized'
        : recorded.error.message === 'invalid_method' ? 'invalid_method' : 'invalid_status'
    return json({ error: code }, 409, cors)
  }
  if (recorded.data?.state === 'reused' || recorded.data?.state === 'attempt_limit' || recorded.data?.state === 'duplicate_same_order') {
    await db.storage.from('proofs').remove([path])
    if (recorded.data.state === 'attempt_limit') return json({ error: 'attempt_limit' }, 409, cors)
    return json({ ok: true, duplicate: true, reused: recorded.data.state === 'reused', receipt_status: recorded.data.receipt_status ?? 'processing', assessment_id: recorded.data.assessment_id }, 200, cors)
  }
  return json({ ok: true, assessment_id: recorded.data?.assessment_id, duplicate: false }, 200, cors)
})
