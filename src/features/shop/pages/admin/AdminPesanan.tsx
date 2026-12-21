import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'

type Order = { order_id: string; order_code: string; buyer_name: string; buyer_phone: string | null; created_at: string; paid_at: string; status: string; proof_path: string | null; product_name: string; option_values: string[] | null; price: number; buyer_city: string; method_name: string | null }
type ReceiptOrder = { order_id: string; order_code: string; buyer_name: string; buyer_phone: string | null; buyer_id: string | null; buyer_city: string; buyer_device: string; paid_at: string | null; method_name: string | null; created_at: string; status: string; receipt_status: string; money_status: string; access_status: string; access_expires_at: string | null; proof_path: string | null; extraction: Record<string, unknown> | null; receipt_reason: string | null; backend_notes: string[] | null; product_name: string | null; option_values: string[] | null; price: number; model_id: string | null; prompt_tokens: number | null; completion_tokens: number | null; billed_usd: number | null }
const button = 'inline-flex min-h-10 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-3 font-bold text-greenroom-ink disabled:opacity-50'
const primary = 'inline-flex min-h-10 items-center justify-center rounded-xl border border-greenroom-primary bg-greenroom-primary px-3 font-bold text-white hover:bg-greenroom-primary-hover disabled:opacity-50'
const confirmButton = 'inline-flex min-h-10 items-center justify-center rounded-xl border border-emerald-600 bg-emerald-600 px-3 font-bold text-white hover:bg-emerald-700 disabled:opacity-50'
const money = (value: number) => `Rp ${new Intl.NumberFormat('id-ID').format(value)}`
const receiptStatusLabels: Record<string, string> = {
  not_submitted: 'Belum ada bukti', processing: 'Sedang diperiksa', matched: 'Bukti cocok',
  mismatch: 'Bukti tidak cocok', needs_reupload: 'Perlu ditinjau admin', needs_review: 'Perlu ditinjau admin', reused: 'Bukti pernah dipakai',
}
const receiptReasonLabels: Record<string, string> = {
  amount_mismatch: 'Nominal pada bukti berbeda dari harga pesanan.',
  amount_unreadable: 'AI belum bisa membaca nominal pembayaran.',
  merchant_mismatch: 'Nama merchant pada bukti tidak cocok dengan merchant Shop.',
  transaction_time_outside_window: 'Waktu pembayaran berada di luar batas waktu pesanan.',
  payment_not_successful: 'Bukti belum menunjukkan pembayaran berhasil.',
  image_unreadable: 'AI menandai foto kurang jelas, tetapi hasil yang terbaca tetap diperiksa tanpa meminta unggah ulang otomatis.',
  receipt_ambiguous: 'Rincian bukti kurang jelas untuk diperiksa otomatis.',
  analysis_unavailable: 'Analisis otomatis gagal. Bukti perlu diperiksa admin.',
  analysis_timeout: 'Analisis terlalu lama dan berhenti. Bukti perlu diperiksa admin.',
  max_price_exceeded: 'Tarif model lebih tinggi dari batas $0,1 per sejuta token. Struk belum dianalisis.',
  model_catalog_unavailable: 'Daftar model MartLLM tidak bisa dimuat. Coba lagi nanti.',
  no_vision_model: 'Belum ada model yang tersedia untuk membaca gambar struk.',
  provider_not_configured: 'Kunci MartLLM belum tersedia di Supabase.',
  live_price_unavailable: 'Harga model MartLLM tidak dapat diperiksa.',
  invalid_model_response: 'AI mengirim hasil yang tidak bisa dibaca.',
  proof_unavailable: 'File bukti tidak ditemukan di penyimpanan.',
}
const moneyStatusLabels: Record<string, string> = { pending: 'Belum diperiksa', unreconciled: 'Belum dicocokkan', confirmed: 'Uang masuk dikonfirmasi', not_found: 'Belum ditemukan di mutasi' }
const accessStatusLabels: Record<string, string> = { inactive: 'Belum aktif', pending: 'Belum aktif', active: 'Aktif', expired: 'Kedaluwarsa', revoked: 'Dicabut' }
const readabilityLabels: Record<string, string> = { legible: 'Jelas', blurred: 'Ditandai buram', cropped: 'Ditandai terpotong', unreadable: 'Ditandai sulit dibaca', unknown: 'Tidak diketahui' }
function aiNotes(row: ReceiptOrder) {
  const extraction = row.extraction
  if (!extraction) return row.receipt_status === 'processing' ? 'Menunggu hasil AI.' : 'Belum ada hasil pembacaan AI.'
  const value = (key: string) => extraction[key] == null || extraction[key] === '' ? '—' : String(extraction[key])
  const statusLabels: Record<string, string> = { success: 'Berhasil', failed: 'Gagal', pending: 'Menunggu', unknown: 'Tidak terbaca' }
  const lines = [
    `Merchant: ${value('merchant_name')}`,
    `Nominal: ${extraction.payment_amount_idr == null ? '—' : money(Number(extraction.payment_amount_idr))}`,
    `Biaya admin: ${extraction.fee_amount_idr == null ? '—' : money(Number(extraction.fee_amount_idr))}`,
    `Tip: ${extraction.tip_amount_idr == null ? '—' : money(Number(extraction.tip_amount_idr))}`,
    `Tanggal/waktu: ${value('transaction_date')} ${value('transaction_time')} ${value('timezone')}`.trim(),
    `Status di struk: ${statusLabels[value('transaction_status')] ?? value('transaction_status')}`,
    `Referensi: ${value('reference_type')} ${value('reference_number')}`,
    `Keterbacaan: ${readabilityLabels[value('readability')] ?? value('readability')}`
  ]
  const note = value('ai_note')
  if (note !== '—') lines.push(`Catatan AI: ${note}`)
  return lines.join('\n')
}
function backendNotes(row: ReceiptOrder) {
  if (row.backend_notes?.length) return row.backend_notes.join('\n')
  if (row.receipt_status === 'processing') return 'Menunggu jawaban AI. Pencocokan nominal belum diputuskan.'
  if (row.receipt_status === 'matched') return `Nominal cocok dengan harga pesanan (${money(row.price)}). Catatan merchant, tanggal, status, dan keterbacaan tidak menahan akses. Akses diaktifkan otomatis.`
  if (row.receipt_reason) return receiptReasonLabels[row.receipt_reason] ?? `Hasil pemeriksaan: ${row.receipt_reason}`
  if (row.receipt_status === 'needs_review') return 'Belum ada hasil nominal yang dapat dicocokkan. Menunggu pemeriksaan admin.'
  return 'Belum ada keputusan backend.'
}

function modelLabel(modelId: string | null) {
  if (!modelId) return 'Belum ada'
  const id = modelId.split('/').pop() ?? modelId
  const known: Record<string, string> = {
    'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite',
    'gemma-4-e2b': 'Gemma 4 E2B',
    'gemma-4-26b-a4b-it': 'Gemma 4 26B A4B IT',
    'gemma-3-4b-it': 'Gemma 3 4B IT',
  }
  return known[id] ?? `Model ${id.replace(/[-_]/g, ' ')}`
}

function friendlyFunctionError(code: string) {
  const labels: Record<string, string> = {
    forbidden: 'Sesi admin tidak memiliki izin.', unauthorized: 'Sesi admin sudah berakhir. Masuk kembali.',
    proof_not_found: 'File bukti tidak ditemukan di penyimpanan.', buyer_not_found: 'Data akun buyer tidak ditemukan.',
    password_decryption_failed: 'Password tersimpan tidak dapat dibuka. Periksa kunci enkripsi di Supabase.',
    request_failed: 'Permintaan gagal diproses.', invalid_status: 'Status pesanan sudah berubah. Muat ulang daftar.',
    note_required: 'Catatan persetujuan wajib diisi.',
  }
  return labels[code] ?? 'Permintaan gagal diproses. Coba muat ulang atau periksa log admin.'
}

async function functionErrorCode(error: unknown): Promise<string> {
  const context = (error as { context?: { clone?: () => { json?: () => Promise<unknown> } } } | null)?.context
  if (context?.clone) {
    try {
      const body = await context.clone().json?.() as { error?: unknown } | undefined
      if (typeof body?.error === 'string') return body.error
    } catch { /* Keep a safe generic message if the response has no JSON body. */ }
  }
  return 'request_failed'
}

export default function AdminPesanan() {
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [reasonById, setReasonById] = useState<Record<string, string>>({})
  const [proofUrlById, setProofUrlById] = useState<Record<string, string>>({})
  const [proofBusyId, setProofBusyId] = useState('')
  const [receiptOrders, setReceiptOrders] = useState<ReceiptOrder[]>([])
  const [receiptFilter, setReceiptFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [revealedBuyerPassword, setRevealedBuyerPassword] = useState<Record<string, string>>({})
  const [accessLinks, setAccessLinks] = useState<Record<string, string>>({})
  const [receiptActionId, setReceiptActionId] = useState('')
  const [activationDraftId, setActivationDraftId] = useState('')
  const [activationNote, setActivationNote] = useState('')
  const [actionFeedbackById, setActionFeedbackById] = useState<Record<string, string>>({})
  const load = useCallback(async () => {
    setLoading(true); setError('')
    const { data, error: rpcError } = await supabase.rpc('shop_admin_list_orders', { p_status: 'waiting_verification' })
    setLoading(false)
    if (rpcError) { setError('Gagal memuat pesanan untuk diverifikasi.'); return }
    const { data: buyerOrders } = await supabase.rpc('shop_admin_list_receipt_orders')
    const buyerIds = new Set((buyerOrders ?? []).map((row: { order_id: string }) => row.order_id))
    setOrders(((data ?? []) as Order[]).filter((row) => !buyerIds.has(row.order_id)))
  }, [])
  useEffect(() => { void load() }, [load])
  const loadReceipts = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc('shop_admin_list_receipt_orders')
    if (rpcError) { setError('Gagal memuat daftar order buyer Shop.'); return }
    setReceiptOrders((data ?? []) as ReceiptOrder[])
  }, [])
  useEffect(() => { void loadReceipts() }, [loadReceipts])

  async function review(order: Order, action: 'verify' | 'reject') {
    if (action === 'reject' && !reasonById[order.order_id]?.trim()) { setError('Isi alasan penolakan terlebih dahulu.'); return }
    setBusyId(order.order_id); setError('')
    const result = action === 'verify'
      ? await supabase.rpc('admin_verify_order', { p_order_id: order.order_id })
      : await supabase.rpc('admin_reject_order', { p_order_id: order.order_id, p_reason: reasonById[order.order_id].trim() })
    setBusyId('')
    if (result.error) { setError('Aksi gagal. Pesanan mungkin sudah diproses admin lain.'); return }
    await load()
  }

  async function loadProof(order: Order) {
    if (!order.proof_path || proofBusyId) return
    setProofBusyId(order.order_id); setError('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-proof-url', { body: { order_id: order.order_id } })
    setProofBusyId('')
    if (invokeError || typeof data?.signed_url !== 'string') {
      const code = await functionErrorCode(invokeError)
      setError(code === 'forbidden' || code === 'unauthorized' ? 'Sesi admin tidak memiliki akses untuk membuka bukti. Masuk kembali ke dashboard.' : `${friendlyFunctionError(code)} Muat ulang, lalu coba lagi.`); return
    }
    setProofUrlById((current) => ({ ...current, [order.order_id]: data.signed_url as string }))
  }

  async function loadReceiptProof(order: ReceiptOrder) {
    if (!order.proof_path || proofBusyId) return
    setProofBusyId(order.order_id); setError('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-proof-url', { body: { order_id: order.order_id } })
    setProofBusyId('')
    if (invokeError || typeof data?.signed_url !== 'string') {
      const code = await functionErrorCode(invokeError)
      setError(code === 'forbidden' || code === 'unauthorized' ? 'Sesi admin tidak memiliki akses untuk membuka bukti.' : `${friendlyFunctionError(code)} Bukti tidak dapat dibuka.`); return
    }
    setProofUrlById((current) => ({ ...current, [order.order_id]: data.signed_url as string }))
  }

  async function revealBuyerPassword(order: ReceiptOrder) {
    if (!order.buyer_id) return
    setReceiptActionId(order.order_id); setError('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-buyer-password', { body: { buyer_id: order.buyer_id } })
    setReceiptActionId('')
    if (invokeError || typeof data?.password !== 'string') {
      const code = await functionErrorCode(invokeError)
      const message = code === 'forbidden' || code === 'unauthorized' ? 'Sesi admin tidak memiliki izin untuk melihat password.' : friendlyFunctionError(code)
      setError(message); return
    }
    setRevealedBuyerPassword((current) => ({ ...current, [order.buyer_id!]: data.password }))
  }

  async function activateBuyerAccess(order: ReceiptOrder) {
    if (!activationNote.trim()) { setActionFeedbackById((current) => ({ ...current, [order.order_id]: 'Isi catatan persetujuan manual terlebih dahulu.' })); return }
    const raw = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    const bytes = Uint8Array.from(raw.match(/../g)!, (part) => parseInt(part, 16))
    const tokenHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    setReceiptActionId(order.order_id); setError('')
    const { error: actionError } = await supabase.rpc('shop_admin_activate_order_access', { p_order_id: order.order_id, p_token_hash: tokenHash, p_note: activationNote.trim() })
    setReceiptActionId('')
    if (actionError) {
      const detail = `${actionError.code ?? ''} ${actionError.message ?? ''}`.toLowerCase()
      const message = detail.includes('unauthorized') || actionError.code === '42501'
        ? 'Sesi admin tidak berwenang. Masuk kembali ke dashboard admin.'
        : detail.includes('invalid_status')
          ? 'Order sudah berubah status atau bukti belum tersimpan. Muat ulang daftar order.'
        : detail.includes('note_required')
            ? 'Catatan persetujuan wajib diisi.'
            : actionError.code === 'PGRST202'
              ? 'Fitur aktivasi belum tersedia di database Supabase. Perbarui fungsi database Shop.'
              : `${friendlyFunctionError(actionError.code ?? 'request_failed')} Gagal mengaktifkan akses.`
      setActionFeedbackById((current) => ({ ...current, [order.order_id]: message })); return
    }
    const link = `${window.location.origin}/shop/akses/${order.order_id}#${raw}`
    setAccessLinks((current) => ({ ...current, [order.order_id]: link }))
    setActionFeedbackById((current) => ({ ...current, [order.order_id]: 'Akses diaktifkan. Link siap disalin.' }))
    setActivationDraftId(''); setActivationNote('')
    await loadReceipts()
  }

  async function setMoney(order: ReceiptOrder, status: 'confirmed' | 'not_found') {
    const note = window.prompt(status === 'confirmed' ? 'Catatan pencocokan transaksi:' : 'Catatan transaksi tidak ditemukan:')
    if (!note?.trim()) return
    setReceiptActionId(order.order_id); setError('')
    const { error: actionError } = await supabase.rpc('shop_admin_set_money_status', { p_order_id: order.order_id, p_status: status, p_note: note.trim(), p_reference: null })
    setReceiptActionId('')
    if (actionError) { setError('Gagal menyimpan rekonsiliasi.'); return }
    await loadReceipts()
  }

  async function revokeBuyerAccess(order: ReceiptOrder) {
    const note = window.prompt('Alasan pencabutan akses:')
    if (!note?.trim()) return
    setReceiptActionId(order.order_id); setError('')
    const { error: actionError } = await supabase.rpc('shop_admin_revoke_order_access', { p_order_id: order.order_id, p_note: note.trim() })
    setReceiptActionId('')
    if (actionError) { setError('Gagal mencabut akses.'); return }
    await loadReceipts()
  }

  return <ShopAdminShell>
    <section className="mb-8 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-extrabold">Buyer Shop · bukti QRIS</h2><p className="mt-1 text-sm text-greenroom-muted">Akses bukti cocok diberikan otomatis. Rekonsiliasi uang tetap dicatat terpisah.</p></div>
        <div className="flex gap-2"><select aria-label="Filter bukti" className={button} value={receiptFilter} onChange={(event) => setReceiptFilter(event.target.value)}><option value="all">Semua status</option><option value="needs_review">Perlu ditinjau</option><option value="unreconciled">Belum direkonsiliasi</option><option value="active">Akses aktif</option></select><button className={button} onClick={() => void loadReceipts()}>Muat ulang</button></div></div>
      <input aria-label="Cari pesanan di semua kolom" type="search" className="min-h-11 w-full rounded-xl border border-greenroom-input-border bg-white px-3 text-sm" placeholder="Cari kode, buyer, produk, harga, catatan AI/backend, status…" value={search} onChange={(event) => setSearch(event.target.value)} />
      <div className="overflow-x-auto rounded-xl border border-greenroom-border bg-white"><table className="min-w-[1700px] w-full text-left text-sm"><thead className="bg-greenroom-bg"><tr>{['Order / tanggal','Buyer','Produk / variasi','Harga','Catatan AI','Catatan backend','Status bukti','Status uang','Akses','Aksi'].map((name) => <th key={name} className="p-3 font-bold">{name}</th>)}</tr></thead><tbody>
        {receiptOrders.filter((row) => receiptFilter === 'all' || (receiptFilter === 'needs_review' ? ['needs_review','mismatch'].includes(row.receipt_status) : receiptFilter === 'unreconciled' ? row.money_status === 'unreconciled' : row.access_status === 'active')).filter((row) => !search.trim() || JSON.stringify(row).toLocaleLowerCase('id-ID').includes(search.trim().toLocaleLowerCase('id-ID'))).map((row) => {
          const processing = receiptActionId === row.order_id
          return <tr key={row.order_id} className="border-t border-greenroom-border align-top"><td className="p-3"><strong>{row.order_code}</strong><p className="text-xs text-greenroom-muted">{new Date(row.created_at).toLocaleString('id-ID')}</p></td>
            <td className="p-3">{row.buyer_name}<p>{row.buyer_phone || 'tidak tersedia'}</p><p className="text-xs text-greenroom-muted">{row.buyer_city} · {row.buyer_device}</p>{row.buyer_id && <div className="mt-1">{revealedBuyerPassword[row.buyer_id] ? <span>Password: {revealedBuyerPassword[row.buyer_id]}</span> : <button className="underline" disabled={processing} onClick={() => void revealBuyerPassword(row)}>Lihat password</button>}</div>}</td>
            <td className="p-3">{row.product_name ?? 'Produk'}<p>{row.option_values?.join(' / ') || 'Utama'}</p></td><td className="p-3">{money(row.price)}</td>
            <td className="max-w-72 whitespace-pre-line p-3 text-xs leading-relaxed">{aiNotes(row)}<p className="mt-2 border-t border-greenroom-border pt-2 font-semibold">Model: {modelLabel(row.model_id)} · {row.prompt_tokens ?? 0}/{row.completion_tokens ?? 0} token · ${row.billed_usd ?? '—'}</p></td>
            <td className="max-w-72 whitespace-pre-line p-3 text-xs leading-relaxed">{backendNotes(row)}</td>
            <td className="p-3">{receiptStatusLabels[row.receipt_status] ?? 'Status bukti perlu diperiksa'}{row.receipt_reason && <p className="text-xs text-greenroom-danger">{receiptReasonLabels[row.receipt_reason] ?? 'Analisis belum selesai. Bukti perlu diperiksa admin.'}</p>}</td><td className="p-3">{moneyStatusLabels[row.money_status] ?? 'Status uang perlu diperiksa'}</td><td className="p-3">{accessStatusLabels[row.access_status] ?? 'Status akses perlu diperiksa'}{row.access_expires_at && <p className="text-xs">s.d. {new Date(row.access_expires_at).toLocaleString('id-ID')}</p>}</td>
            <td className="p-3"><div className="flex flex-wrap gap-2">{row.proof_path && (proofUrlById[row.order_id]
              ? <a className={button} href={proofUrlById[row.order_id]} target="_blank" rel="noreferrer">Buka bukti</a>
              : <button className={button} disabled={!!proofBusyId} onClick={() => void loadReceiptProof(row)}>{proofBusyId === row.order_id ? 'Memuat bukti…' : 'Bukti'}</button>)}
              {row.status === 'waiting_verification' && row.access_status !== 'active' && row.access_status !== 'revoked' && <button className={button} disabled={processing} onClick={() => { setActivationDraftId(row.order_id); setActivationNote(''); setActionFeedbackById((current) => ({ ...current, [row.order_id]: '' })); setError('') }}>{processing ? 'Mengaktifkan…' : 'Aktifkan + link'}</button>}
              {row.access_status === 'active' && <button className={button} disabled={processing} onClick={() => void revokeBuyerAccess(row)}>Cabut</button>}
              {['active','expired','revoked'].includes(row.access_status) && row.money_status !== 'confirmed' && <button className={confirmButton} disabled={processing} onClick={() => void setMoney(row, 'confirmed')}>Konfirmasi uang masuk</button>}
              {['active','expired','revoked'].includes(row.access_status) && row.money_status !== 'not_found' && <button className={button} disabled={processing} onClick={() => void setMoney(row, 'not_found')}>Tidak ditemukan</button>}
              {accessLinks[row.order_id] && <button className={button} onClick={() => void navigator.clipboard.writeText(accessLinks[row.order_id])}>Salin link</button>}</div>
              {activationDraftId === row.order_id && <form className="mt-3 min-w-64 space-y-2 rounded-xl border border-greenroom-border bg-greenroom-bg p-3" onSubmit={(event) => { event.preventDefault(); void activateBuyerAccess(row) }}>
                <label className="block text-xs font-semibold">Catatan persetujuan manual<input autoFocus required maxLength={500} className="mt-1 min-h-10 w-full rounded-lg border border-greenroom-input-border bg-white px-3 text-sm" value={activationNote} onChange={(event) => setActivationNote(event.target.value)} placeholder="Contoh: disetujui setelah pemeriksaan admin" /></label>
                <div className="flex gap-2"><button className={confirmButton} type="submit" disabled={processing || !activationNote.trim()}>{processing ? 'Memproses…' : 'Setujui & buat link'}</button><button className={button} type="button" disabled={processing} onClick={() => { setActivationDraftId(''); setActivationNote('') }}>Batal</button></div>
              </form>}
              {actionFeedbackById[row.order_id] && <p role="status" className="mt-2 max-w-64 text-xs font-semibold text-greenroom-danger">{actionFeedbackById[row.order_id]}</p>}
            </td></tr>
        })}
      </tbody></table></div>
    </section>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-extrabold">Pesanan</h1><p className="mt-2 text-greenroom-muted">Verifikasi pembayaran QRIS untuk mengirim akun otomatis.</p></div><button className={button} type="button" onClick={() => void load()}>Muat ulang</button></div>
    {error && <p role="alert" className="mb-4 text-greenroom-danger">{error}</p>}{loading && <p role="status">Memuat pesanan…</p>}
    {!loading && !orders.length && <p className="rounded-xl border border-greenroom-border bg-white p-5">Tidak ada pembayaran yang menunggu verifikasi.</p>}
    <div className="space-y-4">{orders.filter((order) => !search.trim() || JSON.stringify(order).toLocaleLowerCase('id-ID').includes(search.trim().toLocaleLowerCase('id-ID'))).map((order) => <article key={order.order_id} className="rounded-2xl border border-greenroom-border bg-white p-5">
      <div className="flex flex-wrap justify-between gap-3"><div><h2 className="text-lg font-bold">{order.order_code} · {order.product_name}</h2><p className="text-sm text-greenroom-muted">{order.option_values?.join(' / ') || 'Produk utama'} · {money(order.price)}</p></div><p className="text-sm">{new Date(order.created_at).toLocaleString('id-ID')}</p></div>
      <p className="mt-3">{order.buyer_name} · {order.buyer_phone || 'WhatsApp tidak dicantumkan'} · {order.buyer_city}</p><p className="text-sm text-greenroom-muted">Dibayar {order.paid_at ? new Date(order.paid_at).toLocaleString('id-ID') : '—'} via {order.method_name ?? 'QRIS'}</p>
      <label className="mt-4 block text-sm font-semibold">Alasan penolakan<input className="mt-2 min-h-11 w-full rounded-xl border border-greenroom-input-border px-3" maxLength={500} value={reasonById[order.order_id] ?? ''} onChange={(event) => setReasonById((current) => ({ ...current, [order.order_id]: event.target.value }))} /></label>
      <div className="mt-4 flex flex-wrap gap-2">{order.proof_path && (proofUrlById[order.order_id]
        ? <a className={button} href={proofUrlById[order.order_id]} target="_blank" rel="noreferrer">Buka bukti pembayaran</a>
        : <button className={button} type="button" disabled={!!proofBusyId} onClick={() => void loadProof(order)}>{proofBusyId === order.order_id ? 'Memuat bukti…' : 'Lihat bukti pembayaran'}</button>)}
        <button className={primary} type="button" disabled={!!busyId || !order.proof_path} onClick={() => void review(order, 'verify')}>{busyId === order.order_id ? 'Memproses…' : 'Verifikasi & kirim akun'}</button><button className={button} type="button" disabled={!!busyId || !order.proof_path} onClick={() => void review(order, 'reject')}>Tolak pembayaran</button></div>
    </article>)}</div>
  </ShopAdminShell>
}
