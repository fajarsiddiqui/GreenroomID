import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { getShopSupabase } from '../lib/supabase'
import { saveStoredOrder } from '../lib/orderStorage'
import { buildWhatsAppLink, shopContactQueryClient, useShopContact } from '../lib/shopContact'

type Variant = {
  id: string
  account_type: 'sharing' | 'private'
  duration_days: number
  option_values: string[]
  price: number
  product: { name: string; is_active: boolean }
}

type CreatedOrder = {
  order_id: string
  order_code: string
  token: string
  expires_at: string
}

type FieldErrors = Partial<Record<'name' | 'phone' | 'password' | 'device' | 'city', string>>

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const inputClass = 'mt-1 min-h-10 w-full rounded-greenroom-control border border-greenroom-input-border bg-greenroom-bg px-3 py-2 text-sm text-greenroom-ink placeholder:text-greenroom-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-greenroom-primary disabled:opacity-50'
const buttonClass = 'inline-flex min-h-10 items-center justify-center rounded-greenroom-control border border-greenroom-input-border px-4 py-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-greenroom-primary'

async function fetchVariant(id: string): Promise<Variant | null> {
  const { data, error } = await getShopSupabase()
    .from('shop_variants')
    .select('id, account_type, duration_days, option_values, price, product:shop_products!inner(name, is_active)')
    .eq('id', id)
    .eq('is_active', true)
    .eq('product.is_active', true)
    .maybeSingle()

  if (error) throw error
  return data as unknown as Variant | null
}

function BuyerForm() {
  const { varianId } = useParams()
  const navigate = useNavigate()
  const validId = !!varianId && uuidPattern.test(varianId)
  const variantQuery = useQuery({
    queryKey: ['shop-variant', varianId],
    queryFn: () => fetchVariant(varianId!),
    enabled: validId
  })
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [deviceType, setDeviceType] = useState<'' | 'Komputer/Desktop' | 'HP'>('')
  const [deviceOs, setDeviceOs] = useState('')
  const [city, setCity] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [submitError, setSubmitError] = useState('')
  const [rateLimited, setRateLimited] = useState(false)
  const contact = useShopContact()
  const contactUrl = buildWhatsAppLink(contact, 'Halo admin, saya mengalami kendala saat membuat pesanan.')
  const [noStock, setNoStock] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [createdOrder, setCreatedOrder] = useState<CreatedOrder | null>(null)
  const inFlight = useRef(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || noStock) return

    const nextErrors: FieldErrors = {}
    const buyerName = name.trim()
    const buyerPhone = phone.trim()
    const buyerDevice = `${deviceType}${deviceOs ? ` · ${deviceOs}` : ''}`.trim()
    const buyerCity = city.trim()
    if (!buyerCity || buyerCity.length > 100) nextErrors.city = 'Isi kota/kabupaten, maksimal 100 karakter.'
    if (!buyerName || buyerName.length > 100) nextErrors.name = 'Isi nama panggilan, maksimal 100 karakter.'
    if (!buyerPhone || buyerPhone.length > 100) nextErrors.phone = 'Nomor WhatsApp wajib diisi, maksimal 100 karakter.'
    if (password.length < 8 || password.length > 200) nextErrors.password = 'Buat password minimal 8 karakter.'
    if (!deviceType || !deviceOs) nextErrors.device = 'Pilih jenis dan sistem perangkat.'
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0 || !variantQuery.data) return

    inFlight.current = true
    setIsSubmitting(true)
    setSubmitError('')
    setRateLimited(false)
    try {
      let order = createdOrder
      if (!order) {
        const anon = import.meta.env.VITE_SUPABASE_ANON_KEY
        const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/shop-buyer-order`, {
          method: 'POST', cache: 'no-store', headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ variant_id: variantQuery.data.id, name: buyerName, phone: buyerPhone, password, device: buyerDevice, city: buyerCity })
        })
        const result = await response.json()
        if (!response.ok) {
          const message = typeof result.error === 'string' ? result.error : 'order_failed'
          if (message === 'no_stock') {
            setNoStock(true)
          } else if (['rate_limited_phone_daily', 'rate_limited_ip', 'rate_limited_drafts', 'rate_limited'].includes(message)) {
            setRateLimited(true)
            const rateMessages: Record<string, string> = {
              rate_limited_phone_daily: 'Nomor ini sudah mencapai batas pesanan hari ini. Hubungi admin.',
              rate_limited_ip: 'Terlalu banyak percobaan. Coba lagi sekitar 10 menit.',
              rate_limited_drafts: 'Masih ada pesanan yang belum dibayar. Selesaikan atau tunggu sampai kedaluwarsa (maks. 30 menit).',
              rate_limited: 'Terlalu banyak percobaan. Coba lagi sekitar 10 menit.'
            }
            setSubmitError(rateMessages[message])
          } else if (message === 'password_mismatch') {
            setErrors({ password: 'WhatsApp ini sudah terdaftar. Masukkan password Akun Anda yang sama.' })
          } else if (message === 'invalid_input') {
            setSubmitError('Periksa kembali semua data pembelian.')
          } else {
            setSubmitError('Terjadi kesalahan. Coba lagi.')
          }
          return
        }
        if (!result || typeof result.order_id !== 'string' || typeof result.order_code !== 'string'
          || typeof result.token !== 'string' || typeof result.expires_at !== 'string' || typeof result.buyer_session !== 'string') {
          throw new Error('invalid_order_response')
        }
        order = {
          order_id: result.order_id, order_code: result.order_code,
          token: result.token, expires_at: result.expires_at
        }
        sessionStorage.setItem('gr_buyer_session', result.buyer_session)
        // Keep the same result for retry if sessionStorage is temporarily unavailable.
        setCreatedOrder(order)
      }
      saveStoredOrder(order)
      navigate(`/shop/order/${order.order_code}`)
    } catch {
      setSubmitError('Terjadi kesalahan. Coba lagi.')
    } finally {
      inFlight.current = false
      setIsSubmitting(false)
    }
  }

  if (!validId || (variantQuery.isSuccess && !variantQuery.data)) {
    return <Navigate to="/shop" replace />
  }

  const variant = variantQuery.data
  const fieldsDisabled = isSubmitting || noStock || createdOrder !== null

  return (
    <main className="min-h-screen bg-greenroom-bg px-4 py-6 font-greenroom-sans text-greenroom-ink sm:py-8">
      <div className="mx-auto max-w-2xl">
        {variantQuery.isPending && <p role="status">Memuat varian…</p>}
        {variantQuery.isError && (
          <div role="alert" className="space-y-4">
            <p className="text-greenroom-danger">Terjadi kesalahan. Coba lagi.</p>
            <button type="button" className={buttonClass} onClick={() => variantQuery.refetch()}>Coba lagi</button>
          </div>
        )}
        {variant && (
          <>
            <section aria-label="Ringkasan pilihan" className="mb-3 rounded-greenroom-card border border-greenroom-border bg-greenroom-tint p-3 sm:p-4">
              <h2 className="text-base font-bold">{variant.product.name}</h2>
              <p className="mt-0.5 text-sm text-greenroom-muted">
                {variant.option_values.length ? variant.option_values.join(' · ') : 'Produk utama'}
              </p>
              <p className="mt-1 text-lg font-extrabold">Rp {new Intl.NumberFormat('id-ID').format(variant.price)}</p>
            </section>
            <section className="rounded-greenroom-card border border-greenroom-border p-4 sm:p-5">
              <h1 className="text-xl font-extrabold">Identitas pembeli</h1>
              <form noValidate onSubmit={handleSubmit} className="mt-3 space-y-3" aria-busy={isSubmitting}>
                <div>
                  <label htmlFor="shop-buyer-name" className="text-xs font-bold sm:text-sm">Nama panggilan / inisial</label>
                  <input id="shop-buyer-name" type="text" autoComplete="nickname" required maxLength={100}
                    className={inputClass} value={name} disabled={fieldsDisabled} placeholder="Contoh: Andi atau AN"
                    aria-invalid={!!errors.name} aria-describedby={errors.name ? 'shop-name-error' : undefined}
                    onChange={(event) => setName(event.target.value)} />
                  {errors.name && <p id="shop-name-error" role="alert" className="mt-2 text-sm text-greenroom-danger">{errors.name}</p>}
                </div>
                <div>
                  <label htmlFor="shop-buyer-phone" className="text-xs font-bold sm:text-sm">Nomor HP / WhatsApp</label>
                  <input id="shop-buyer-phone" type="text" inputMode="tel" autoComplete="tel" required maxLength={100}
                    className={inputClass} value={phone} disabled={fieldsDisabled} placeholder="Contoh: 081234567890"
                    aria-invalid={!!errors.phone} aria-describedby={errors.phone ? 'shop-phone-error' : undefined}
                    onChange={(event) => setPhone(event.target.value)} />
                  {errors.phone && <p id="shop-phone-error" role="alert" className="mt-2 text-sm text-greenroom-danger">{errors.phone}</p>}
                </div>
                <div>
                  <label htmlFor="shop-buyer-password" className="text-xs font-bold sm:text-sm">Password Akun Anda</label>
                  <input id="shop-buyer-password" type="password" autoComplete="new-password" required minLength={8} maxLength={200}
                    className={inputClass} value={password} disabled={fieldsDisabled} aria-invalid={!!errors.password}
                    placeholder="Buat password, minimal 8 karakter"
                    aria-describedby={errors.password ? 'shop-password-error' : undefined}
                    onChange={(event) => setPassword(event.target.value)} />
                  {errors.password && <p id="shop-password-error" role="alert" className="mt-2 text-sm text-greenroom-danger">{errors.password}</p>}
                </div>
                <div>
                  <label htmlFor="shop-buyer-city" className="text-xs font-bold sm:text-sm">Kota / Kabupaten</label>
                  <input id="shop-buyer-city" type="text" required maxLength={100} autoComplete="address-level2"
                    className={inputClass} value={city} disabled={fieldsDisabled} aria-invalid={!!errors.city}
                    placeholder="Contoh: Brebes"
                    aria-describedby={errors.city ? 'shop-city-error' : undefined} onChange={(event) => setCity(event.target.value)} />
                  {errors.city && <p id="shop-city-error" role="alert" className="mt-2 text-sm text-greenroom-danger">{errors.city}</p>}
                </div>
                <div role="group" aria-label="Perangkat"><p className="text-xs font-bold sm:text-sm">Perangkat</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">{(['Komputer/Desktop', 'HP'] as const).map((option) => <button key={option} type="button" aria-pressed={deviceType === option}
                    disabled={fieldsDisabled} className={`min-h-10 rounded-greenroom-control border px-3 py-2 text-left text-sm font-bold disabled:opacity-50 ${deviceType === option ? 'border-greenroom-primary bg-greenroom-tint text-greenroom-primary' : 'border-greenroom-input-border bg-white'}`}
                    onClick={() => { setDeviceType(option); setDeviceOs('') }}>{option}</button>)}</div>
                </div>
                {deviceType && <div role="group" aria-label="Sistem perangkat"><p className="text-xs font-bold sm:text-sm">Sistem perangkat</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">{(deviceType === 'HP' ? ['Android', 'iOS'] : ['Windows', 'Mac', 'Linux']).map((option) => <button key={option} type="button" aria-pressed={deviceOs === option}
                    disabled={fieldsDisabled} className={`min-h-10 rounded-greenroom-control border px-3 py-2 text-left text-sm font-bold disabled:opacity-50 ${deviceOs === option ? 'border-greenroom-primary bg-greenroom-tint text-greenroom-primary' : 'border-greenroom-input-border bg-white'}`}
                    onClick={() => setDeviceOs(option)}>{option}</button>)}</div>
                </div>}
                {errors.device && <p role="alert" className="text-sm text-greenroom-danger">{errors.device}</p>}
                {noStock && <p role="alert" className="text-greenroom-danger">Stok habis. Silakan pilih varian lain.</p>}
                {submitError && <p role="alert" className="text-greenroom-danger">{submitError}</p>}
                {rateLimited && (contactUrl ? <a href={contactUrl} target="_blank" rel="noopener noreferrer" className={`${buttonClass} bg-white`}>Hubungi Admin</a>
                  : <p className="text-sm text-greenroom-muted">Kontak admin belum tersedia</p>)}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Link to="/shop" className={buttonClass}>Kembali ke katalog</Link>
                  <button type="submit" disabled={isSubmitting || noStock}
                    className={`${buttonClass} flex-1 border-greenroom-primary bg-greenroom-primary text-greenroom-bg hover:bg-greenroom-primary-hover disabled:cursor-not-allowed disabled:opacity-50`}>
                    {isSubmitting ? 'Membuat pesanan…' : submitError ? 'Coba lagi' : 'Lanjut ke pembayaran'}
                  </button>
                </div>
              </form>
            </section>
          </>
        )}
      </div>
    </main>
  )
}

export default function ShopOrder() {
  const { varianId } = useParams()
  return <QueryClientProvider client={shopContactQueryClient}><BuyerForm key={varianId} /></QueryClientProvider>
}
