import { corsHeaders, getServiceClient, hashToken, json } from '../_shared/buyerCrypto.ts'
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void }
const uuid = /^[0-9a-f-]{36}$/i
const maxPrice = { prompt: 0.1, completion: 0.1 }
const schema = { type: 'object', additionalProperties: false, required: ['merchant_name','payment_amount_idr','fee_amount_idr','tip_amount_idr','transaction_date','transaction_time','timezone','transaction_status','reference_type','reference_number','readability'], properties: {
  merchant_name: { type: ['string','null'] }, payment_amount_idr: { type: ['integer','null'] }, fee_amount_idr: { type: ['integer','null'] }, tip_amount_idr: { type: ['integer','null'] },
  transaction_date: { type: ['string','null'] }, transaction_time: { type: ['string','null'] }, timezone: { type: ['string','null'] }, transaction_status: { type: ['string','null'], enum: ['success','pending','failed','unknown',null] },
  reference_type: { type: ['string','null'] }, reference_number: { type: ['string','null'] }, readability: { type: 'string', enum: ['legible','blurred','cropped','unreadable','unknown'] },
} }
function toIso(value: any) {
  if (typeof value?.transaction_date !== 'string' || typeof value?.transaction_time !== 'string') return null
  const date = value.transaction_date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const time = value.transaction_time.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!date || !time) return null
  const rawZone = typeof value.timezone === 'string' ? value.timezone.trim().toUpperCase() : ''
  const namedZones: Record<string, string> = { WIB: '+07:00', 'ASIA/JAKARTA': '+07:00', WITA: '+08:00', 'ASIA/MAKASSAR': '+08:00', WIT: '+09:00', 'ASIA/JAYAPURA': '+09:00', UTC: '+00:00', GMT: '+00:00' }
  const offset = rawZone.match(/^([+-](?:0\d|1\d)):?([0-5]\d)$/)
  const zone = namedZones[rawZone] ?? (offset ? `${offset[1]}:${offset[2]}` : '+07:00')
  const hour = time[1].padStart(2, '0'); const second = time[3] ?? '00'
  const timestamp = `${date[1]}-${date[2]}-${date[3]}T${hour}:${time[2]}:${second}${zone}`
  return Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : null
}
function base64(bytes: Uint8Array) { return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')) }
async function selectCheapestVisionModel(apiKey: string): Promise<string> {
  let response: Response
  try {
    response = await fetch('https://api.martllm.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10000),
    })
  } catch { throw new Error('martllm_model_catalog_unavailable') }
  if (!response.ok) throw new Error(`martllm_model_catalog_http_${response.status}`)
  const result = await response.json().catch(() => null)
  const models = Array.isArray(result?.data) ? result.data : []
  const candidates = models.filter((entry: any) => entry?.type === 'chat' && entry.available === true
    && entry.supports_vision === true && Array.isArray(entry.input_modalities) && entry.input_modalities.includes('image')
    && Array.isArray(entry.supported_parameters) && entry.supported_parameters.includes('response_format')
    && Number(entry.max_output_tokens) >= 500
    && Number.isFinite(Number(entry.pricing?.input_usd)) && Number.isFinite(Number(entry.pricing?.output_usd)))
  candidates.sort((a: any, b: any) => {
    const priceA = Number(a.pricing.input_usd) + 3 * Number(a.pricing.output_usd)
    const priceB = Number(b.pricing.input_usd) + 3 * Number(b.pricing.output_usd)
    return priceA - priceB || String(a.id).localeCompare(String(b.id))
  })
  if (typeof candidates[0]?.id !== 'string') throw new Error('martllm_no_vision_model')
  return candidates[0].id
}
function serviceErrorCode(reason: string, stage: string) {
  if (reason === 'martllm_not_configured') return 'provider_not_configured'
  if (reason === 'martllm_price_unavailable') return 'live_price_unavailable'
  if (reason.startsWith('martllm_')) return reason.slice('martllm_'.length)
  if (reason === 'invalid_model_response') return reason
  if (reason === 'proof_unavailable') return reason
  if (/timeout|timed out|abort/i.test(reason)) return `${stage}_timeout`
  return 'analysis_unavailable'
}
async function saveFailure(db: any, assessmentId: string, stage: string, reason: string,
  modelId: string | null = null, requestId: string | null = null, promptTokens: number | null = null,
  completionTokens: number | null = null, billedUsd: number | null = null) {
  const detail = serviceErrorCode(reason, stage)
  console.error('shop_receipt_analysis_failed', JSON.stringify({ stage, detail }))
  const { data: current } = await db.from('shop_receipt_assessments').select('state').eq('id', assessmentId).maybeSingle()
  if (current?.state === 'processing') {
    try {
      const { error } = await db.rpc('shop_complete_receipt_assessment', {
        p_assessment_id: assessmentId, p_extraction: null, p_transaction_at: null, p_model_id: modelId,
        p_request_id: requestId, p_prompt_tokens: promptTokens, p_completion_tokens: completionTokens,
        p_billed_usd: billedUsd, p_service_error: detail,
      })
      if (error) console.error('shop_receipt_failure_save_failed', JSON.stringify({ stage, code: error.code ?? 'rpc_error' }))
    } catch (cause) {
      console.error('shop_receipt_failure_save_failed', JSON.stringify({ stage, error: cause instanceof Error ? cause.name : 'unknown' }))
    }
  }
}
async function analyzeAssessment(db: any, assessmentId: string, proofPath: string, apiKey: string) {
  let stage = 'proof_download'
  let modelId: string | null = null
  let requestId: string | null = null; let promptTokens: number | null = null; let completionTokens: number | null = null; let billedUsd: number | null = null
  try {
    const { data: file, error: fileError } = await db.storage.from('proofs').download(proofPath)
    if (fileError || !file) throw new Error('proof_unavailable')
    stage = 'model_catalog'
    modelId = await selectCheapestVisionModel(apiKey)

    const bytes = new Uint8Array(await file.arrayBuffer())
    const contentType = file.type || 'image/jpeg'
    stage = 'martllm_request'
    const response = await fetch('https://api.martllm.com/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(45000), headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelId, temperature: 0, max_tokens: 500, response_format: { type: 'json_schema', json_schema: { name: 'qris_receipt', strict: true, schema } },
        provider: { sort: 'price', max_price: maxPrice, allow_fallbacks: false }, store: false,
        messages: [{ role: 'system', content: 'Baca bukti transaksi QRIS. Hanya ekstrak hal yang terlihat jelas. Merchant adalah penerima/merchant, bukan nama aplikasi pembayaran atau pengakuisisi. Ambil nominal pembayaran pokok; pisahkan biaya admin dan tip. Jangan menebak. Tanggal keluaran ISO YYYY-MM-DD, waktu 24 jam HH:mm:ss. Status success hanya bila bukti menyatakan berhasil. Isi yang tidak terbaca dengan null dan readability sesuai keadaan.' },
          { role: 'user', content: [{ type: 'text', text: 'Ekstrak rincian transaksi dari satu bukti ini.' }, { type: 'image_url', image_url: { url: `data:${contentType};base64,${base64(bytes)}` } }] }] }),
    })
    const result = await response.json().catch(() => null)
    requestId = response.headers.get('X-Request-Id') ?? (typeof result?.id === 'string' ? result.id : null)
    const usage = result?.usage ?? {}
    promptTokens = Number.isInteger(usage.prompt_tokens) ? usage.prompt_tokens : null
    completionTokens = Number.isInteger(usage.completion_tokens) ? usage.completion_tokens : null
    const billed = Number(usage.cost_usd ?? response.headers.get('X-MartLLM-Cost-USD') ?? NaN)
    billedUsd = Number.isFinite(billed) ? billed : null
    if (!response.ok) throw new Error(typeof result?.error?.code === 'string' ? `martllm_${result.error.code}` : `martllm_http_${response.status}`)
    const content = result?.choices?.[0]?.message?.content
    const extracted = typeof content === 'string' ? JSON.parse(content) : null
    if (!extracted || typeof extracted !== 'object') throw new Error('invalid_model_response')
    const transactionAt = toIso(extracted)
    stage = 'save_result'
    const { error: completionError } = await db.rpc('shop_complete_receipt_assessment', {
      p_assessment_id: assessmentId, p_extraction: extracted, p_transaction_at: transactionAt,
      p_model_id: modelId, p_request_id: requestId, p_prompt_tokens: promptTokens,
      p_completion_tokens: completionTokens, p_billed_usd: billedUsd, p_service_error: null,
    })
    if (completionError) throw new Error('assessment_save_failed')
    console.log('shop_receipt_analysis_completed', JSON.stringify({ stage, modelId, requestId, promptTokens, completionTokens }))
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown'
    try { await saveFailure(db, assessmentId, stage, reason, modelId, requestId, promptTokens, completionTokens, billedUsd) }
    catch (cause) { console.error('shop_receipt_failure_save_failed', JSON.stringify({ stage, error: cause instanceof Error ? cause.name : 'unknown' })) }
  }
}
Deno.serve(async (request) => {
  const cors = corsHeaders(request)
  if (!cors) return json({ error: 'origin_not_allowed' }, 403, {})
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors)
  const apiKey = Deno.env.get('MARTLLM_GREENROOMID_SHOP') ?? Deno.env.get('MARTLLM_API_KEY') ?? ''
  let db: any; let assessmentId: string | undefined; let claimed = false
  let stage = 'validate_request'
  try {
    const body = await request.json()
    if (typeof body.order_id !== 'string' || !uuid.test(body.order_id) || typeof body.assessment_id !== 'string' || !uuid.test(body.assessment_id)
      || typeof body.token !== 'string' || !/^[0-9a-f]{64}$/i.test(body.token)) return json({ error: 'invalid_input' }, 400, cors)
    assessmentId = body.assessment_id
    db = await getServiceClient(12000)
    stage = 'load_order'
    const orderHash = await hashToken(body.token)
    const { data: order, error: orderError } = await db.from('shop_orders').select('id,token_hash,price').eq('id', body.order_id).maybeSingle()
    if (orderError || !order || order.token_hash !== orderHash) return json({ error: 'unauthorized' }, 401, cors)
    const { data: assessment, error: assessmentError } = await db.from('shop_receipt_assessments').select('id,order_id,proof_path,state,image_sha256')
      .eq('id', assessmentId).maybeSingle()
    if (assessmentError || !assessment || assessment.order_id !== body.order_id) return json({ error: 'assessment_not_found' }, 404, cors)
    if (assessment.state !== 'processing') return json({ receipt_status: assessment.state, reason: assessment.reason }, 200, cors)
    stage = 'claim_analysis'
    const claimId = crypto.randomUUID()
    const { data: won, error: claimError } = await db.rpc('shop_claim_receipt_analysis', { p_assessment_id: assessmentId, p_claim: claimId })
    if (claimError) throw new Error('analysis_claim_failed')
    if (won !== true) return json({ error: 'analysis_already_started' }, 409, cors)
    claimed = true
    if (!apiKey) throw new Error('martllm_not_configured')
    stage = 'schedule_analysis'
    EdgeRuntime.waitUntil(analyzeAssessment(db, assessmentId, assessment.proof_path, apiKey))
    return json({ receipt_status: 'processing' }, 202, cors)
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown'
    const detail = serviceErrorCode(reason, stage)
    console.error('shop_receipt_analysis_schedule_failed', JSON.stringify({ stage, detail }))
    if (db && assessmentId && claimed) await saveFailure(db, assessmentId, stage, reason)
    return json({ error: 'analysis_unavailable', detail_code: detail }, 503, cors)
  }
})
