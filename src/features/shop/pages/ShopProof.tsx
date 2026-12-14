import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { getShopSupabase } from '../lib/supabase'
import { hashOrderToken, readStoredOrder } from '../lib/orderStorage'

type OrderInfo = { status: string; price: number; expires_at: string | null }
type PaymentMethod = { id: string; name: string; qris_image_path: string | null }
const card = 'mx-auto max-w-xl rounded-greenroom-card border border-greenroom-border bg-white p-5 sm:p-7'
const button = 'inline-flex min-h-11 items-center justify-center rounded-greenroom-control border px-5 py-2 font-bold disabled:opacity-50'
const primary = `${button} border-greenroom-primary bg-greenroom-primary text-white hover:bg-greenroom-primary-hover`
const secondary = `${button} border-greenroom-input-border bg-white text-greenroom-ink hover:bg-greenroom-bg`
const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']
const maxSize = 5 * 1024 * 1024

export default function ShopProof() {
  const { kode = '' } = useParams()
  const navigate = useNavigate()
  const order = readStoredOrder(kode)
  const [info, setInfo] = useState<OrderInfo | null>(null)
  const [method, setMethod] = useState<PaymentMethod | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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
    setBusy(true); setError('')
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
          invalid_status: 'Bukti pembayaran untuk pesanan ini sudah pernah dikirim.',
          unauthorized: 'Akses pesanan tidak valid.', invalid_method: 'Metode QRIS berubah. Muat ulang halaman dan coba lagi.'
        }
        throw new Error(messages[result.error] ?? 'Gagal mengunggah bukti pembayaran. Coba lagi.')
      }
      navigate(`/shop/order/${kode}`, { replace: true })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Gagal mengunggah bukti pembayaran. Coba lagi.')
    } finally { setBusy(false) }
  }

  if (!order) return <main className="min-h-screen bg-greenroom-bg p-5 font-greenroom-sans text-greenroom-ink"><section className={card}><h1 className="text-2xl font-extrabold">Akses pesanan tidak ditemukan</h1><p className="my-4">Buka pesanan dari browser yang digunakan saat membeli.</p><Link className={secondary} to={`/shop/order/${kode}`}>Kembali ke pesanan</Link></section></main>
  if (info?.status === 'waiting_verification' || info?.status === 'verified') return <Navigate to={`/shop/order/${kode}`} replace />
  return <main className="min-h-screen bg-greenroom-bg px-5 py-10 font-greenroom-sans text-greenroom-ink"><section className={`${card} space-y-5`}>
    <header><p className="text-sm font-semibold text-greenroom-muted">Pesanan {kode}</p><h1 className="mt-1 text-2xl font-extrabold">Unggah bukti pembayaran</h1></header>
    {loading && <p role="status">Memuat pesanan…</p>}
    {info?.status === 'draft' && <>
      <p>Pastikan nominal transfer sama dengan jumlah pesanan.</p>
      <p className="text-3xl font-extrabold">Rp {new Intl.NumberFormat('id-ID').format(info.price)}</p>
      {method?.qris_image_path ? <img className="mx-auto max-h-[380px] w-full object-contain" src={getShopSupabase().storage.from('shop-images').getPublicUrl(method.qris_image_path).data.publicUrl} alt="QRIS pembayaran GreenroomID" /> : <p role="alert" className="text-greenroom-danger">QRIS belum tersedia. Hubungi admin.</p>}
      <label className={`${secondary} w-full cursor-pointer`}>{file ? 'Ganti bukti pembayaran' : 'Pilih bukti pembayaran'}<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy} onChange={(event) => { chooseFile(event.target.files?.[0]); event.target.value = '' }} /></label>
      {file && <p className="break-all text-sm text-greenroom-muted">File dipilih: {file.name}</p>}
      <p className="text-sm text-greenroom-muted">Format JPG, PNG, atau WebP. Maksimal 5 MB.</p>
      {info.expires_at && <p className="text-sm text-greenroom-muted">Batas pembayaran: {new Date(info.expires_at).toLocaleString('id-ID')}</p>}
      <button className={`${primary} w-full`} type="button" disabled={!file || !method || busy} onClick={() => void upload()}>{busy ? 'Mengunggah…' : 'Kirim bukti pembayaran'}</button>
    </>}
    {info && info.status !== 'draft' && <><p>Pesanan berstatus {info.status}. Kembali ke halaman pesanan untuk melihat langkah berikutnya.</p><Link className={secondary} to={`/shop/order/${kode}`}>Kembali ke pesanan</Link></>}
    {error && <p role="alert" className="text-greenroom-danger">{error}</p>}
    <Link className={`${secondary} w-full`} to={`/shop/order/${kode}`}>Kembali ke QRIS</Link>
  </section></main>
}
