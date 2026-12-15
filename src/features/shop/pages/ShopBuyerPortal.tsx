import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import type { FormEvent } from 'react'
import { reportOtpCopy } from '../lib/reportOtpCopy'
import { buildWhatsAppLink, shopContactQueryClient, useShopContact } from '../lib/shopContact'

type OrderRow = { id: string; order_code: string; created_at: string; price: number; status: string; receipt_status: string; money_status: string; access_status: string; access_expires_at: string | null; product: { name: string } | null; variant: { option_values: string[] | null } | null }
type Opened = { order_code: string; email: string; password: string; has_totp: boolean; product: { name: string; terms: string | null } | null; access_expires_at: string | null }
const input = 'min-h-11 w-full rounded-xl border border-greenroom-input-border bg-white px-3 py-2 text-greenroom-ink'
const button = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-4 font-bold text-greenroom-ink disabled:opacity-50'
const primary = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-primary bg-greenroom-primary px-4 font-bold text-white hover:bg-greenroom-primary-hover disabled:opacity-50'
const money = (value: number) => `Rp ${new Intl.NumberFormat('id-ID').format(value)}`

async function call<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`, { method: 'POST', cache: 'no-store',
    headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'request_failed')
  return result as T
}

function ShopBuyerPortalPage({ accessLink = false }: { accessLink?: boolean }) {
  const { orderId } = useParams(); const navigate = useNavigate()
  const whatsapp = useShopContact()
  const [phone, setPhone] = useState(''); const [password, setPassword] = useState(''); const [session, setSession] = useState(() => sessionStorage.getItem('gr_buyer_session') ?? '')
  const [accessToken, setAccessToken] = useState('')
  const [orders, setOrders] = useState<OrderRow[]>([]); const [opened, setOpened] = useState<Opened | null>(null)
  const [otp, setOtp] = useState(''); const [otpEnd, setOtpEnd] = useState(0); const [clock, setClock] = useState(Date.now()); const [otpBusy, setOtpBusy] = useState(false)
  const [loading, setLoading] = useState(false); const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const contactUrl = opened ? buildWhatsAppLink(whatsapp, `Halo Admin, saya membutuhkan bantuan untuk pesanan ${opened.order_code}.`) : null

  async function loadOrders(activeSession: string) {
    setLoading(true); setError('')
    try { const result = await call<{ orders: OrderRow[] }>('shop-buyer-orders', { session: activeSession }); setOrders(result.orders) }
    catch { setError('Tidak dapat memuat pembelian. Masuk kembali dan coba lagi.') }
    finally { setLoading(false) }
  }
  useEffect(() => { if (session && !orderId && !accessLink) void loadOrders(session) }, [session, orderId, accessLink])
  useEffect(() => {
    if (!orderId) return
    let active = true
    const linkToken = accessLink ? window.location.hash.slice(1) : ''
    if (linkToken) setAccessToken(linkToken)
    const request: Record<string, unknown> = { order_id: orderId }
    if (linkToken) request.link_token = linkToken
    else if (session) request.session = session
    else return
    setLoading(true); setError('')
    void call<Opened>('shop-buyer-open-order', request).then((result) => {
      if (active) setOpened(result)
    }).catch((cause) => { if (active) setError(cause instanceof Error && cause.message === 'access_expired' ? 'Masa akses akun ini sudah kedaluwarsa.' : 'Akses akun tidak tersedia. Masuk ke Akun Anda atau hubungi admin.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [orderId, session, accessLink])
  useEffect(() => { if (!otpEnd) return; const timer = window.setInterval(() => setClock(Date.now()), 500); return () => window.clearInterval(timer) }, [otpEnd])

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLoading(true); setError('')
    try {
      const result = await call<{ buyer_session: string }>('shop-buyer-login', { phone: phone.trim(), password })
      sessionStorage.setItem('gr_buyer_session', result.buyer_session); setSession(result.buyer_session)
      if (orderId) navigate(`/shop/akun/${orderId}`, { replace: true }); else await loadOrders(result.buyer_session)
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : ''
      setError(code === 'invalid_credentials' ? 'Nomor WhatsApp atau password tidak cocok.'
        : code === 'password_decryption_failed' || code === 'buyer_key_not_configured' ? 'Layanan login perlu diperbaiki admin. Hubungi admin; jangan membuat akun baru.'
          : code === 'rate_limited' ? 'Terlalu banyak percobaan masuk. Tunggu sebentar lalu coba lagi.'
            : 'Tidak dapat menghubungi layanan login. Coba lagi atau hubungi admin.')
    }
    finally { setLoading(false) }
  }
  function logout() { sessionStorage.removeItem('gr_buyer_session'); setSession(''); setOrders([]); setOpened(null) }
  async function copy(value: string, field: string) { try { await navigator.clipboard.writeText(value); setCopied(field); window.setTimeout(() => setCopied((current) => current === field ? '' : current), 2000); return true } catch { setError('Gagal menyalin. Silakan salin manual.'); return false } }
  async function takeOtp() {
    if (!orderId || (!session && !accessToken) || otpBusy) return
    setOtpBusy(true); setError('')
    try { const result = await call<{ code: string; window_end_ms: number }>('shop-buyer-totp', { order_id: orderId, ...(session ? { session } : { link_token: accessToken }) }); setOtp(result.code); setOtpEnd(result.window_end_ms); setClock(Date.now()) }
    catch { setError('Kode tidak tersedia. Pastikan masa akses masih aktif, lalu coba lagi atau hubungi admin.') }
    finally { setOtpBusy(false) }
  }
  async function copyOtp() {
    if (!otp) return
    const token = session || accessToken
    if (await copy(otp, 'otp') && token && orderId && otpEnd) void reportOtpCopy({ source: 'buyer', id: orderId, token, ...(session ? {} : { access: token }) }, otpEnd)
  }

  return <main className="min-h-screen bg-greenroom-bg px-5 py-10 font-greenroom-sans text-greenroom-ink"><div className="mx-auto max-w-3xl space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><Link to="/shop" className="text-sm font-bold text-greenroom-primary">← Shop</Link><h1 className="mt-2 text-3xl font-extrabold">Akun Anda</h1></div>{session && <button type="button" className={button} onClick={logout}>Keluar</button>}</header>
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{error}</p>}{loading && <p role="status">Memuat…</p>}
    {!session && !accessLink && <form onSubmit={(event) => void submitLogin(event)} className="space-y-4 rounded-2xl border border-greenroom-border bg-white p-5 sm:p-7">
      <p className="text-sm text-greenroom-muted">Masuk dengan WhatsApp dan password yang dipakai saat membeli.</p>
      <label className="block text-sm font-bold">Nomor HP / WhatsApp<input className={`${input} mt-2`} value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={100} required /></label>
      <label className="block text-sm font-bold">Password<input className={`${input} mt-2`} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
      <button className={primary} disabled={loading}>Masuk</button>
    </form>}
    {!orderId && session && <section className="space-y-3">{!loading && !orders.length && <p className="rounded-2xl border border-greenroom-border bg-white p-5">Belum ada pembelian yang terhubung dengan akun ini.</p>}
      {orders.map((order) => { const expired = order.access_status === 'expired' || (order.access_expires_at && Date.parse(order.access_expires_at) <= Date.now()); const active = order.access_status === 'active' && !expired
        return <article key={order.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-greenroom-border bg-white p-5"><div>
          <p className="text-sm text-greenroom-muted">{order.order_code} · {new Date(order.created_at).toLocaleString('id-ID')}</p><h2 className="mt-1 text-lg font-extrabold">{order.product?.name ?? 'Produk'} · {order.variant?.option_values?.join(' / ') || 'Utama'}</h2>
          <p className="mt-1">{money(order.price)} · {expired ? 'Kedaluwarsa' : active ? 'Akses aktif' : order.receipt_status === 'matched' ? 'Bukti cocok, menyiapkan akses' : 'Menunggu pemeriksaan'}</p>
        </div>{active && <Link className={primary} to={`/shop/akun/${order.id}`}>Lihat</Link>}{expired && <span className="rounded-full bg-gray-100 px-3 py-2 text-sm font-bold">Kedaluwarsa</span>}</article>})}
    </section>}
    {orderId && opened && <section className="space-y-5 rounded-2xl border border-greenroom-border bg-white p-5 sm:p-7"><div><p className="text-sm text-greenroom-muted">Pesanan {opened.order_code}</p><h2 className="mt-1 text-xl font-extrabold">{opened.product?.name ?? 'Akun Anda'}</h2><p className="mt-1 text-sm text-greenroom-muted">Akses sampai {opened.access_expires_at ? new Date(opened.access_expires_at).toLocaleString('id-ID') : '—'}</p></div>
      {([['Email', opened.email], ['Password', opened.password]] as const).map(([label, value]) => <div key={label}><p className="mb-2 text-sm font-bold text-greenroom-muted">{label}</p><div className="flex flex-wrap items-center gap-2 rounded-xl bg-greenroom-bg p-3"><strong className="min-w-0 flex-1 break-all">{value}</strong><button className={button} onClick={() => void copy(value, label)}>{copied === label ? 'Tersalin ✓' : 'Salin'}</button></div></div>)}
      <div><h3 className="font-bold">Ketentuan produk</h3><p className="mt-2 whitespace-pre-wrap text-sm text-greenroom-muted">{opened.product?.terms || 'Ketentuan belum tersedia.'}</p></div>
      {opened.has_totp && <div className="space-y-3 rounded-xl bg-greenroom-bg p-4"><h3 className="font-bold">Kode authenticator</h3>{!otp || clock >= otpEnd ? <button className={primary} disabled={otpBusy} onClick={() => void takeOtp()}>{otpBusy ? 'Menyiapkan kode…' : 'Ambil Kode'}</button> : <><p className="text-3xl font-extrabold tracking-widest tabular-nums">{otp.slice(0,3)} {otp.slice(3)}</p><p className="text-sm text-greenroom-muted">{Math.max(0, Math.ceil((otpEnd - clock) / 1000))} detik tersisa</p><button className={button} onClick={copyOtp}>{copied === 'otp' ? 'Tersalin ✓' : 'Salin kode'}</button></>}</div>}
      <section className="space-y-3 rounded-2xl border border-greenroom-border bg-greenroom-tint p-4 sm:p-5">
        <div><h3 className="font-extrabold">Butuh bantuan atau ingin melihat akun Anda lagi?</h3><p className="mt-1 text-sm text-greenroom-muted">Hubungi admin atau buka daftar pembelian Anda kapan saja.</p></div>
        <div className="grid gap-3 sm:grid-cols-2">
          {contactUrl
            ? <a className={`${primary} w-full`} href={contactUrl} target="_blank" rel="noreferrer">Hubungi Admin</a>
            : <button className={`${primary} w-full`} type="button" disabled title="Kontak admin belum tersedia">Hubungi Admin</button>}
          <Link className={`${primary} w-full`} to="/shop/akun">Lihat Akun Anda</Link>
        </div>
      </section>
    </section>}
  </div></main>
}

export default function ShopBuyerPortal(props: { accessLink?: boolean }) {
  return <QueryClientProvider client={shopContactQueryClient}><ShopBuyerPortalPage {...props} /></QueryClientProvider>
}
