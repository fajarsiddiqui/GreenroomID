import { corsHeaders, getServiceClient, hashToken, json } from '../_shared/buyerCrypto.ts'
async function decrypt(value: string) {
  const hex = Deno.env.get('ACCOUNT_ENC_KEY') ?? ''
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('server_configuration_error')
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(hex.match(/../g)!, (part) => parseInt(part, 16)), 'AES-GCM', false, ['decrypt'])
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)))
}
function decodeBase32(secret: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; const output: number[] = []; let buffer = 0; let bits = 0
  const normalized = secret.replace(/\s/g, '').toUpperCase().replace(/=+$/, '')
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) throw new Error('invalid_totp_secret')
  for (const character of normalized) { buffer = (buffer << 5) | alphabet.indexOf(character); bits += 5; if (bits >= 8) { bits -= 8; output.push((buffer >>> bits) & 255); buffer &= (1 << bits) - 1 } }
  return Uint8Array.from(output)
}
async function totp(secret: string, start: number) {
  const counter = BigInt(Math.floor(start / 30000)); const message = new Uint8Array(8); let current = counter
  for (let i = 7; i >= 0; i -= 1) { message[i] = Number(current & 255n); current >>= 8n }
  const key = await crypto.subtle.importKey('raw', decodeBase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, message)); const offset = digest[digest.length - 1] & 15
  const binary = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3]
  return String(binary % 1_000_000).padStart(6, '0')
}
Deno.serve(async (request) => {
  const cors = corsHeaders(request); if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  try {
    const body = await request.json()
    const sessionToken = typeof body.session === 'string' && /^[0-9a-f]{64}$/i.test(body.session) ? body.session : null
    const linkToken = typeof body.link_token === 'string' && /^[0-9a-f]{64}$/i.test(body.link_token) ? body.link_token : null
    if (typeof body.order_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.order_id) || (!sessionToken && !linkToken)) return json({ error: 'invalid_input' }, 400, cors)
    const db = await getServiceClient()
    const { data: allowed, error: rateError } = await db.rpc('shop_rate_check', { p_key: `buyer-totp:${body.order_id}`, p_limit: 6, p_window_seconds: 60 })
    if (rateError || allowed !== true) return json({ error: 'rate_limited' }, 429, cors)
    const now = Date.now(); const start = (Math.floor(now / 30000) + 1) * 30000
    const sessionHash = sessionToken ? await hashToken(sessionToken) : null
    const linkHash = linkToken ? await hashToken(linkToken) : null
    const { data: context, error } = await db.rpc('shop_buyer_totp_context', { p_order_id: body.order_id, p_session_hash: sessionHash, p_window_start_ms: start, p_link_hash: linkHash })
    if (error || !context) return json({ error: 'access_unavailable' }, 403, cors)
    const { data: account, error: accountError } = await db.from('shop_accounts').select('totp_secret_enc').eq('id', context.account_id).single()
    if (accountError || !account?.totp_secret_enc) return json({ error: 'no_totp_configured' }, 409, cors)
    const delay = start - Date.now(); if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
    const code = await totp(await decrypt(account.totp_secret_enc), start)
    if (Date.now() >= start + 30000) return json({ error: 'totp_expired' }, 410, cors)
    const { error: auditError } = await db.rpc('shop_record_buyer_totp_delivery', { p_order_id: body.order_id, p_session_hash: sessionHash, p_window_start_ms: start, p_link_hash: linkHash })
    if (auditError) return json({ error: 'totp_failed' }, 500, cors)
    return json({ code, window_start_ms: start, window_end_ms: start + 30000, server_now_ms: Date.now() }, 200, cors)
  } catch (error) {
    console.error('shop_buyer_totp_failed', error instanceof Error ? error.message : 'unknown')
    return json({ error: 'totp_failed' }, 500, cors)
  }
})
