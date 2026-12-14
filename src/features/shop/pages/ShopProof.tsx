import { useEffect, useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { getShopSupabase } from '../lib/supabase'
import { hashOrderToken, readStoredOrder } from '../lib/orderStorage'
import { buildWhatsAppLink, shopContactQueryClient, useShopContact } from '../lib/shopContact'

type OrderInfo = { status: string; receipt_status?: string; price: number; expires_at: string | null }
type PaymentMethod = { id: string; name: string; qris_image_path: string | null }
const card = 'mx-auto max-w-xl rounded-greenroom-card border border-greenroom-border bg-white p-5 sm:p-7'
const button = 'inline-flex min-h-11 items-center justify-center rounded-greenroom-control border px-5 py-2 font-bold disabled:opacity-50'
const primary = `${button} border-greenroom-primary bg-greenroom-primary text-white hover:bg-greenroom-primary-hover`
const secondary = `${button} border-greenroom-input-border bg-white text-greenroom-ink hover:bg-greenroom-bg`
const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']
const maxSize = 5 * 1024 * 1024

function ShopProofPage() {
  const { kode = '' } = useParams()
  const navigate = useNavigate()
  const contact = useShopContact()
  const contactUrl = buildWhatsAppLink(contact, 'Halo admin, saya perlu bantuan untuk verifikasi bukti pembayaran Shop.')
  const order = readStoredOrder(kode)
  const [info, setInfo] = useState<OrderInfo | null>(null)
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [analysisStep, setAnalysisStep] = useState('')
  const [needsAdmin, setNeedsAdmin] = useState(false)

  useEffect(() => {
    let active = true
    if (!order) { setLoading(false); return }
    void (async () => {
      try {
        const tokenHash = await hashOrderToken(order.token)
        const [orderResult, methodResult] = await Promise.all([
          getShopSupabase().rpc('get_order_status', { p_order_id: order.order_id, p_token_hash: tokenHash }),
          getShopSupabase().from('shop_payment_methods').select('id,name,qris_image_path').eq('kind', 'qris').eq('is_active', true).order('sort_order').limit(1).maybeSingle()
        ])
        if (!active) return
        if (orderResult.error?.message.includes('unauthorized')) {
          setError('Data pesanan tidak cocok dengan tautan ini. Buka tautan pesanan yang sama dari browser saat pembelian.')
        } else if (orderResult.error || !orderResult.data) {
          setError('Gagal memeriksa status pesanan. Muat ulang halaman; jika tetap gagal, hubungi admin.')
        } else setInfo(orderResult.data as OrderInfo)
        if (!methodResult.error) setMethod(methodResult.data as PaymentMethod | null)
      } catch {
        if (active) setError('Gagal memeriksa status pesanan. Muat ulang halaman; jika tetap gagal, hubungi admin.')
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [order?.order_id, order?.token])

  function chooseFile(selected?: File) {
    if (!selected) return
    if (!allowedTypes.includes(selected.type)) { setError('Pilih gambar JPG, PNG, atau WebP.'); setFile(null); return }
    if (selected.size > maxSize) { setError('Ukuran bukti pembayaran maksimal 5 MB.'); setFile(null); return }
    setError(''); setFile(selected)
  }

  async function upload() {
    if (!order || !file || !method || busy) return
    setBusy(true); setError(''); setNeedsAdmin(false)
    try {
      const form = new FormData()
      form.set('order_id', order.order_id)
      form.set('token', order.token)
      form.set('method_id', method.id)
      form.set('file', file, file.name)
      const anon = import.meta.env.VITE_SUPABASE_ANON_KEY
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/shop-submit-proof`, {
        method: 'POST', cache: 'no-store', headers: { apikey: anon, Authorization: `Bearer ${anon}` }, body: form
      })
      const result = await response.json()
      if (!response.ok) {
        const messages: Record<string, string> = {
          order_expired: 'Waktu pembayaran habis. Buat pesanan baru dari katalog.',
          invalid_status: 'Pesanan ini sedang ditinjau. Hubungi admin untuk bantuan.', attempt_limit: 'Batas tiga foto berbeda sudah tercapai. Hubungi admin untuk bantuan.',
          unauthorized: 'Akses pesanan tidak valid.', invalid_method: 'Metode QRIS berubah. Muat ulang halaman dan coba lagi.'
        }
        if (result.error === 'attempt_limit' || result.error === 'invalid_status') setNeedsAdmin(true)
        throw new Error(messages[result.error] ?? 'Gagal mengunggah bukti pembayaran. Coba lagi.')
      }
      if (result.duplicate) {
        setError(result.reused ? 'Bukti ini sudah pernah digunakan untuk pesanan lain. Hubungi admin.' : 'Foto ini sudah pernah dikirim dan tidak akan dianalisis atau ditagih ulang.')
        setNeedsAdmin(true)
        return
      }
      if (result.legacy) { navigate(`/shop/order/${kode}`, { replace: true }); return }
      if (typeof result.assessment_id !== 'string') throw new Error('Unggahan tercatat tetapi analisis perlu ditinjau admin.')
      setAnalysisStep('Membaca bukti pembayaran…')
      await new Promise((resolve) => window.setTimeout(resolve, 700))
      setAnalysisStep('Memeriksa nominal dan waktu…')
      let analysisResponse: Response
      try {
        analysisResponse = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/shop-analyze-proof`, {
          method: 'POST', cache: 'no-store', headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: order.order_id, token: order.token, assessment_id: result.assessment_id })
        })
      } catch {
        setError('Analisis gagal terhubung. Pesanan disimpan untuk ditinjau admin; Anda tidak perlu membayar ulang.'); setNeedsAdmin(true); return
      }
      const analysis = await analysisResponse.json()
      if (!analysisResponse.ok) {
        const detail = typeof analysis.detail_code === 'string' ? ` (${analysis.detail_code})` : ''
        setError(`Analisis tidak tersedia${detail}. Pesanan disimpan untuk ditinjau admin; Anda tidak perlu membayar ulang.`); setNeedsAdmin(true); return
      }
      if (analysis.receipt_status === 'matched') { navigate(`/shop/akun/${order.order_id}`, { replace: true }); return }
      if (analysis.receipt_status === 'needs_reupload') { setError('Foto buram atau terpotong. Silakan unggah foto yang lebih jelas.'); setInfo((current) => current ? { ...current, status: 'waiting_verification', receipt_status: 'needs_reupload' } : current); return }
      const reasons: Record<string, string> = { amount_mismatch: 'Nominal pada bukti tidak sama dengan harga pesanan.', merchant_mismatch: 'Nama merchant pada bukti tidak cocok.', transaction_time_outside_window: 'Waktu transaksi berada di luar batas pembayaran.', payment_not_successful: 'Status pada bukti belum menunjukkan pembayaran berhasil.', receipt_ambiguous: 'Rincian struk tidak terbaca dengan pasti.', analysis_unavailable: 'Layanan analisis sedang tidak tersedia.' }
      setError(`${reasons[analysis.reason] ?? 'Bukti perlu diperiksa admin.'} Anda tidak perlu membayar ulang.`); setNeedsAdmin(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Gagal mengunggah bukti pembayaran. Coba lagi.')
    } finally { setBusy(false); setAnalysisStep('') }
  }

  if (!order) return <main className="min-h-screen bg-greenroom-bg p-5 font-greenroom-sans text-greenroom-ink"><section className={card}><h1 className="text-2xl font-extrabold">Akses pesanan tidak ditemukan</h1><p className="my-4">Buka pesanan dari browser yang digunakan saat membeli.</p><Link className={secondary} to={`/shop/order/${kode}`}>Kembali ke pesanan</Link></section></main>
  if ((info?.status === 'waiting_verification' && info.receipt_status !== 'needs_reupload') || info?.status === 'verified') return <Navigate to={`/shop/order/${kode}`} replace />
  return <main className="min-h-screen bg-greenroom-bg px-5 py-10 font-greenroom-sans text-greenroom-ink"><section className={`${card} space-y-5`}>
    <header><p className="text-sm font-semibold text-greenroom-muted">Pesanan {kode}</p><h1 className="mt-1 text-2xl font-extrabold">Unggah bukti pembayaran</h1></header>
    {loading && <p role="status">Memuat pesanan…</p>}
    {(info?.status === 'draft' || info?.receipt_status === 'needs_reupload') && <>
      <p>Pastikan nominal transfer sama dengan jumlah pesanan.</p>
      <p className="text-3xl font-extrabold">Rp {new Intl.NumberFormat('id-ID').format(info.price)}</p>
      {method?.qris_image_path ? <img className="mx-auto max-h-[380px] w-full object-contain" src={getShopSupabase().storage.from('shop-images').getPublicUrl(method.qris_image_path).data.publicUrl} alt="QRIS pembayaran GreenroomID" /> : <p role="alert" className="text-greenroom-danger">QRIS belum tersedia. Hubungi admin.</p>}
      <label className={`${secondary} w-full cursor-pointer`}>{file ? 'Ganti bukti pembayaran' : 'Pilih bukti pembayaran'}<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy} onChange={(event) => { chooseFile(event.target.files?.[0]); event.target.value = '' }} /></label>
      {file && <p className="break-all text-sm text-greenroom-muted">File dipilih: {file.name}</p>}
      <p className="text-sm text-greenroom-muted">Format JPG, PNG, atau WebP. Maksimal 5 MB.</p>
      {info.expires_at && <p className="text-sm text-greenroom-muted">Batas pembayaran: {new Date(info.expires_at).toLocaleString('id-ID')}</p>}
      <button className={`${primary} w-full`} type="button" disabled={!file || !method || busy} onClick={() => void upload()}>{busy ? 'Memproses…' : 'Kirim bukti pembayaran'}</button>
    </>}
    {info && info.status !== 'draft' && <><p>Pesanan berstatus {info.status}. Kembali ke halaman pesanan untuk melihat langkah berikutnya.</p><Link className={secondary} to={`/shop/order/${kode}`}>Kembali ke pesanan</Link></>}
    {busy && <div role="status" className="rounded-xl border border-greenroom-border bg-greenroom-bg p-4 font-semibold">{analysisStep || 'Mengunggah bukti pembayaran…'}</div>}
    {error && <p role="alert" className="text-greenroom-danger">{error}</p>}
    {needsAdmin && (contactUrl ? <a className={`${secondary} w-full`} href={contactUrl} target="_blank" rel="noreferrer">Hubungi Admin</a> : <p className="text-sm text-greenroom-muted">Kontak admin belum diatur. Silakan hubungi admin melalui kanal yang tersedia.</p>)}
    <Link className={`${secondary} w-full`} to={`/shop/order/${kode}`}>Kembali ke QRIS</Link>
  </section></main>
}

export default function ShopProof() {
  return <QueryClientProvider client={shopContactQueryClient}><ShopProofPage /></QueryClientProvider>
}
