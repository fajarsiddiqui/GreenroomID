import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/buyerCrypto.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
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

  let body: { account_id?: unknown }
  try { body = await request.json() } catch { return json({ error: 'invalid_json' }, 400, cors) }
  if (typeof body.account_id !== 'string' || !uuid.test(body.account_id)) return json({ error: 'invalid_input' }, 400, cors)

  const { data: preview, error: previewError } = await caller.rpc('shop_admin_preview_test_account_cleanup', {
    p_account_id: body.account_id,
  })
  if (previewError || !preview) return json({ error: 'preview_failed' }, 409, cors)
  const paths = Array.isArray(preview.proof_paths)
    ? [...new Set(preview.proof_paths.filter((path: unknown): path is string => typeof path === 'string' && path.length > 0))]
    : []

  const storage = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  for (let index = 0; index < paths.length; index += 100) {
    const { error } = await storage.storage.from('proofs').remove(paths.slice(index, index + 100))
    if (error) return json({ error: 'proof_delete_failed' }, 500, cors)
  }

  const { data: result, error: cleanupError } = await caller.rpc('shop_admin_cleanup_test_account', {
    p_account_id: body.account_id,
  })
  if (cleanupError || !result) return json({ error: 'cleanup_failed' }, 409, cors)
  return json({ ...result, storage_objects_removed: paths.length }, 200, cors)
})
