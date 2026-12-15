async function buyerPasswordKey() {
  const hex = Deno.env.get('BUYER_PASSWORD_ENC_KEY') || Deno.env.get('ACCOUNT_ENC_KEY') || ''
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('server_configuration_error')
  const master = await crypto.subtle.importKey('raw', Uint8Array.from(hex.match(/../g)!, (part) => Number.parseInt(part, 16)), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('GreenroomID Shop buyer password v1'), info: new TextEncoder().encode('AES-256-GCM') }, master, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

export async function encryptBuyerPassword(password: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await buyerPasswordKey()
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(password)))
  return toBase64(new Uint8Array([...iv, ...ciphertext]))
}

export async function decryptBuyerPassword(value: string) {
  const bytes = fromBase64(value)
  if (bytes.length < 29) throw new Error('invalid_ciphertext')
  const key = await buyerPasswordKey()
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))
  return new TextDecoder().decode(plain)
}

export async function hashToken(raw: string) {
  const bytes = /^[0-9a-f]{64}$/i.test(raw)
    ? Uint8Array.from(raw.match(/../g)!, (part) => Number.parseInt(part, 16))
    : new TextEncoder().encode(raw)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function corsHeaders(request: Request) {
  const origin = request.headers.get('Origin')
  const allowed = (Deno.env.get('SHOP_ALLOWED_ORIGIN') ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  if (!origin || !allowed.includes(origin)) return null
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Cache-Control': 'no-store', Vary: 'Origin' }
}

export function json(body: Record<string, unknown>, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

export async function getServiceClient(fetchTimeoutMs = 0) {
  const { createClient } = await import('npm:@supabase/supabase-js@2')
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) throw new Error('server_configuration_error')
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetchTimeoutMs > 0 ? { global: { fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(fetchTimeoutMs) }) } } : {}),
  })
}

export async function validateBuyerSession(db: any, rawToken: string) {
  const tokenHash = await hashToken(rawToken)
  const { data, error } = await db.from('shop_buyer_sessions').select('buyer_id')
    .eq('token_hash', tokenHash).is('revoked_at', null).gt('expires_at', new Date().toISOString()).maybeSingle()
  if (error || !data) throw new Error('unauthorized')
  return { buyerId: data.buyer_id as string, tokenHash }
}
