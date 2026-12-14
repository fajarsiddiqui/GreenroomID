import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'

type Variant = { id: string; option_values: string[]; product: { name: string | null } | null }
type Account = { id: string; variant_id: string; product_name: string | null; option_values: string[]; email: string; priority: number; is_active: boolean; has_password: boolean; has_totp: boolean }
const input = 'mt-2 min-h-11 w-full rounded-xl border border-greenroom-input-border bg-white px-3 text-greenroom-ink'
const button = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-4 font-bold disabled:opacity-50'
const primary = `${button} border-greenroom-primary bg-greenroom-primary text-white`
const optionLabel = (variant: Variant) => `${variant.product?.name ?? 'Produk'} · ${variant.option_values.join(' / ') || 'Produk utama'}`

export default function AdminStokAkun() {
  const [variants, setVariants] = useState<Variant[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [variantId, setVariantId] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [totp, setTotp] = useState('')
  const [priority, setPriority] = useState('0')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  async function load() {
    setLoading(true); setError('')
    const [variantResult, accountResult] = await Promise.all([
      supabase.from('shop_variants').select('id,option_values,product:shop_products(name)').eq('is_active', true),
      supabase.rpc('shop_admin_list_catalog_stock_accounts')
    ])
    setLoading(false)
    if (variantResult.error || accountResult.error) { setError('Gagal memuat stok akun.'); return }
    const rows = (variantResult.data ?? []) as unknown as Variant[]
    setVariants(rows); setAccounts((accountResult.data ?? []) as Account[])
    setVariantId((current) => rows.some((row) => row.id === current) ? current : rows[0]?.id ?? '')
  }
  useEffect(() => { void load() }, [])

  async function save(event: FormEvent) {
    event.preventDefault(); if (busy) return
    setBusy(true); setError(''); setSuccess('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-save-account', { body: {
      variant_id: variantId, email: email.trim(), password, totp_secret: totp, max_uses: null, priority: Number(priority)
    } })
    setBusy(false)
    if (invokeError || !data?.ok) { setError('Gagal menambahkan akun stok. Periksa variasi dan data akun.'); return }
    setEmail(''); setPassword(''); setTotp(''); setPriority('0'); setSuccess('Akun berhasil ditambahkan ke stok variasi.')
    await load()
  }

  async function toggle(account: Account) {
    setBusy(true); setError('')
    const { error: rpcError } = await supabase.rpc('shop_admin_set_account_status', { p_account_id: account.id, p_is_active: !account.is_active })
    setBusy(false)
    if (rpcError) { setError('Gagal mengubah status stok akun.'); return }
    await load()
  }

  async function remove(account: Account) {
    if (busy || !window.confirm(`Hapus permanen akun ${account.email} dari stok katalog? Data akun akan dihapus. Pesanan terkait akan dicabut aksesnya.`)) return
    setBusy(true); setError(''); setSuccess('')
    const { data, error: rpcError } = await supabase.rpc('shop_admin_delete_catalog_stock_account', { p_account_id: account.id })
    setBusy(false)
    if (rpcError) { setError('Gagal menghapus akun permanen.'); return }
    setSuccess(`Akun dihapus permanen. Pesanan terkait yang dicabut aksesnya: ${Number(data ?? 0)}.`)
    await load()
  }

  const linked = accounts
  return <ShopAdminShell>
    <header className="mb-6"><h1 className="text-3xl font-extrabold">Stok Akun</h1><p className="mt-2 text-greenroom-muted">Akun di halaman ini ditautkan ke variasi katalog untuk pemesanan dan pengiriman otomatis. Menu Akun tetap terpisah.</p></header>
    {error && <p role="alert" className="mb-4 text-greenroom-danger">{error}</p>}{success && <p role="status" className="mb-4 text-greenroom-primary">{success}</p>}
    <form onSubmit={save} className="mb-8 grid gap-4 rounded-2xl border border-greenroom-border bg-white p-5 md:grid-cols-2">
      <h2 className="text-xl font-bold md:col-span-2">Tambah akun ke variasi</h2>
      <label className="font-semibold">Variasi katalog<select required className={input} value={variantId} onChange={(event) => setVariantId(event.target.value)}><option value="">Pilih variasi</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{optionLabel(variant)}</option>)}</select></label>
      <label className="font-semibold">Prioritas stok<input className={input} type="number" min="0" max="9999" value={priority} onChange={(event) => setPriority(event.target.value)} /></label>
      <label className="font-semibold">Email akun<input className={input} type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label className="font-semibold">Sandi<input className={input} type="password" required autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <label className="font-semibold md:col-span-2">Secret authenticator (opsional)<input className={input} type="password" autoComplete="off" value={totp} onChange={(event) => setTotp(event.target.value)} /></label>
      <p className="text-sm text-greenroom-muted md:col-span-2">Sandi dan secret dienkripsi server. Setelah diverifikasi, pembeli menerima akses akun melalui checkout lama.</p>
      <button type="submit" className={primary} disabled={busy || loading || !variants.length}>{busy ? 'Menyimpan…' : 'Simpan akun ke stok'}</button>
    </form>
    <section className="overflow-x-auto rounded-2xl border border-greenroom-border bg-white">
      <h2 className="p-5 text-xl font-bold">Akun yang terhubung ke katalog</h2>
      {loading ? <p role="status" className="px-5 pb-5">Memuat stok…</p> : <table className="w-full min-w-[850px] text-left text-sm"><thead className="bg-greenroom-tint"><tr>{['Variasi katalog', 'Email', 'Sandi', 'Authenticator', 'Status', 'Aksi'].map((label) => <th className="p-3" key={label}>{label}</th>)}</tr></thead><tbody>{linked.map((account) => <tr key={account.id} className="border-t border-greenroom-border"><td className="p-3">{account.product_name ?? 'Produk'} · {account.option_values.join(' / ') || 'Produk utama'}</td><td className="p-3">{account.email}</td><td className="p-3">{account.has_password ? 'Tersedia' : 'Tidak tersedia'}</td><td className="p-3">{account.has_totp ? 'Tersedia' : 'Tidak tersedia'}</td><td className="p-3">{account.is_active ? 'Aktif' : 'Nonaktif'}</td><td className="p-3"><div className="flex flex-wrap gap-2"><button className={button} disabled={busy} type="button" onClick={() => void toggle(account)}>{account.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button><button className={`${button} border-greenroom-danger text-greenroom-danger`} disabled={busy} type="button" onClick={() => void remove(account)}>Hapus permanen</button></div></td></tr>)}</tbody></table>}
      {!loading && linked.length === 0 && <p className="px-5 pb-5 text-greenroom-muted">Stok katalog baru masih kosong. Akun lama tetap berada di fitur Akun.</p>}
    </section>
  </ShopAdminShell>
}
