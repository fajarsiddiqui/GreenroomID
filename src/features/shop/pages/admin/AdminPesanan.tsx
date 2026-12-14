import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'

type Order = { order_id: string; order_code: string; buyer_name: string; buyer_phone: string | null; created_at: string; paid_at: string; status: string; proof_path: string | null; product_name: string; option_values: string[] | null; price: number; buyer_city: string; method_name: string | null }
const button = 'inline-flex min-h-10 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-3 font-bold disabled:opacity-50'
const primary = `${button} border-greenroom-primary bg-greenroom-primary text-white`
const money = (value: number) => `Rp ${new Intl.NumberFormat('id-ID').format(value)}`

export default function AdminPesanan() {
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [reasonById, setReasonById] = useState<Record<string, string>>({})
  const [proofUrlById, setProofUrlById] = useState<Record<string, string>>({})
  const [proofBusyId, setProofBusyId] = useState('')
  const load = useCallback(async () => {
    setLoading(true); setError('')
    const { data, error: rpcError } = await supabase.rpc('shop_admin_list_orders', { p_status: 'waiting_verification' })
    setLoading(false)
    if (rpcError) { setError('Gagal memuat pesanan untuk diverifikasi.'); return }
    setOrders((data ?? []) as Order[])
  }, [])
  useEffect(() => { void load() }, [load])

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
    if (invokeError || typeof data?.signed_url !== 'string') { setError('Gagal membuka bukti pembayaran. Coba muat ulang pesanan.'); return }
    setProofUrlById((current) => ({ ...current, [order.order_id]: data.signed_url as string }))
  }

  return <ShopAdminShell>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-extrabold">Pesanan</h1><p className="mt-2 text-greenroom-muted">Verifikasi pembayaran QRIS untuk mengirim akun otomatis.</p></div><button className={button} type="button" onClick={() => void load()}>Muat ulang</button></div>
    {error && <p role="alert" className="mb-4 text-greenroom-danger">{error}</p>}{loading && <p role="status">Memuat pesanan…</p>}
    {!loading && !orders.length && <p className="rounded-xl border border-greenroom-border bg-white p-5">Tidak ada pembayaran yang menunggu verifikasi.</p>}
    <div className="space-y-4">{orders.map((order) => <article key={order.order_id} className="rounded-2xl border border-greenroom-border bg-white p-5">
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
