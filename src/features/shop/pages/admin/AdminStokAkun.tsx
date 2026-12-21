import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'

type Variant = { id: string; option_values: string[]; product: { name: string | null } | null }
type Account = {
  id: string; variant_id: string; product_name: string | null; option_values: string[]; email: string
  priority: number; is_active: boolean; has_password: boolean; has_totp: boolean
  max_uses: number | null; used_count: number
}
const input = 'mt-2 min-h-11 w-full rounded-xl border border-greenroom-input-border bg-white px-3 text-greenroom-ink disabled:opacity-60'
const button = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-4 font-bold text-greenroom-ink disabled:opacity-50'
const primary = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-primary bg-greenroom-primary px-4 font-bold text-white hover:bg-greenroom-primary-hover disabled:opacity-50'
const optionLabel = (variant: Variant) => `${variant.product?.name ?? 'Produk'} · ${variant.option_values.join(' / ') || 'Produk utama'}`

export default function AdminStokAkun() {
  const [variants, setVariants] = useState<Variant[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [variantId, setVariantId] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [totp, setTotp] = useState('')
  const [maxUses, setMaxUses] = useState('1')
  const [priority, setPriority] = useState('0')
  const [editing, setEditing] = useState<Account | null>(null)
  const [editEmail, setEditEmail] = useState('')
  const [editPassword, setEditPassword] = useState('')
  const [editTotp, setEditTotp] = useState('')
  const [editMaxUses, setEditMaxUses] = useState('1')
  const [editPriority, setEditPriority] = useState('0')
  const [addingStock, setAddingStock] = useState<Account | null>(null)
  const [additionalStock, setAdditionalStock] = useState('1')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [search, setSearch] = useState('')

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

  function validQuantity(value: string, min = 1) {
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed >= min && parsed <= 9999
  }

  async function save(event: FormEvent) {
    event.preventDefault(); if (busy) return
    if (!validQuantity(maxUses)) { setError('Stok per akun harus bilangan bulat 1–9999.'); return }
    setBusy(true); setError(''); setSuccess('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-save-account', { body: {
      variant_id: variantId, email: email.trim(), password, totp_secret: totp,
      max_uses: Number(maxUses), priority: Number(priority)
    } })
    setBusy(false)
    if (invokeError || !data?.ok) { setError('Gagal menambahkan akun stok. Periksa variasi, stok, dan data akun.'); return }
    setEmail(''); setPassword(''); setTotp(''); setMaxUses('1'); setPriority('0')
    setSuccess('Akun berhasil ditambahkan ke stok variasi.')
    await load()
  }

  function openEdit(account: Account) {
    setEditing(account); setEditEmail(account.email); setEditPassword(''); setEditTotp('')
    setEditMaxUses(String(account.max_uses ?? account.used_count)); setEditPriority(String(account.priority))
    setAddingStock(null); setError(''); setSuccess('')
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault(); if (!editing || busy) return
    if (!editEmail.trim() || !validQuantity(editMaxUses, editing.used_count)) {
      setError(editMaxUses && Number(editMaxUses) < editing.used_count
        ? 'Total stok tidak boleh lebih kecil dari jumlah yang sudah terpakai.'
        : 'Periksa email dan total stok. Stok harus 1–9999 dan tidak boleh di bawah jumlah terpakai.')
      return
    }
    setBusy(true); setError(''); setSuccess('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-save-account', { body: {
      account_id: editing.id, variant_id: editing.variant_id, email: editEmail.trim(),
      password: editPassword, totp_secret: editTotp, max_uses: Number(editMaxUses), priority: Number(editPriority)
    } })
    setBusy(false)
    if (invokeError || !data?.ok) {
      setError(data?.error === 'stock_below_used'
        ? 'Total stok tidak boleh lebih kecil dari jumlah yang sudah terpakai.'
        : 'Gagal menyimpan perubahan akun.')
      return
    }
    setEditing(null); setSuccess('Perubahan akun berhasil disimpan.'); await load()
  }

  async function addStock(event: FormEvent) {
    event.preventDefault(); if (!addingStock || busy) return
    if (!validQuantity(additionalStock)) { setError('Jumlah stok tambahan harus bilangan bulat 1–9999.'); return }
    const currentTotal = addingStock.max_uses ?? addingStock.used_count
    const nextTotal = currentTotal + Number(additionalStock)
    if (nextTotal > 9999) { setError('Total stok akun maksimal 9999.'); return }
    setBusy(true); setError(''); setSuccess('')
    const { data, error: invokeError } = await supabase.functions.invoke('shop-admin-save-account', { body: {
      account_id: addingStock.id, variant_id: addingStock.variant_id, email: addingStock.email,
      password: '', totp_secret: '', max_uses: nextTotal, priority: addingStock.priority
    } })
    setBusy(false)
    if (invokeError || !data?.ok) { setError('Gagal menambahkan stok akun. Coba lagi.'); return }
    setAddingStock(null); setAdditionalStock('1'); setSuccess(`Stok akun bertambah ${Number(additionalStock)}.`); await load()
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

  return <ShopAdminShell>
    <header className="mb-6"><h1 className="text-3xl font-extrabold">Stok Akun</h1><p className="mt-2 text-greenroom-muted">Setiap akun ditautkan ke satu variasi katalog dan memiliki jumlah stok sendiri. Pembeli menerima akun yang sama sesuai jumlah stok yang kamu atur.</p></header>
    {error && <p role="alert" className="mb-4 text-greenroom-danger">{error}</p>}{success && <p role="status" className="mb-4 text-greenroom-primary">{success}</p>}
    <form onSubmit={(event) => void save(event)} className="mb-8 grid gap-4 rounded-2xl border border-greenroom-border bg-white p-5 md:grid-cols-2">
      <h2 className="text-xl font-bold md:col-span-2">Tambah akun ke variasi</h2>
      <label className="font-semibold">Variasi katalog<select required className={input} value={variantId} onChange={(event) => setVariantId(event.target.value)}><option value="">Pilih variasi</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{optionLabel(variant)}</option>)}</select></label>
      <label className="font-semibold">Stok akun<input className={input} type="number" min="1" max="9999" required value={maxUses} onChange={(event) => setMaxUses(event.target.value)} /><span className="mt-1 block text-sm font-normal text-greenroom-muted">Jumlah pesanan yang bisa memakai akun ini.</span></label>
      <label className="font-semibold">Prioritas stok<input className={input} type="number" min="0" max="9999" value={priority} onChange={(event) => setPriority(event.target.value)} /></label>
      <label className="font-semibold">Email akun<input className={input} type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label className="font-semibold">Sandi<input className={input} type="password" required autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <label className="font-semibold md:col-span-2">Secret authenticator (opsional)<input className={input} type="password" autoComplete="off" value={totp} onChange={(event) => setTotp(event.target.value)} /></label>
      <p className="text-sm text-greenroom-muted md:col-span-2">Sandi dan secret dienkripsi server. Jumlah stok akan berkurang setiap ada pesanan baru.</p>
      <button type="submit" className={primary} disabled={busy || loading || !variants.length}>{busy ? 'Menyimpan…' : 'Simpan akun ke stok'}</button>
    </form>
    <section className="overflow-x-auto rounded-2xl border border-greenroom-border bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 p-5"><h2 className="text-xl font-bold">Akun yang terhubung ke katalog</h2><input aria-label="Cari stok di semua kolom" className="min-h-11 min-w-64 rounded-xl border border-greenroom-input-border bg-white px-3 text-sm" type="search" placeholder="Cari email, variasi, stok, status…" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      {loading ? <p role="status" className="px-5 pb-5">Memuat stok…</p> : <table className="w-full min-w-[1050px] text-left text-sm"><thead className="bg-greenroom-tint"><tr>{['Variasi katalog', 'Email', 'Stok terpakai / total', 'Sisa', 'Sandi', 'Authenticator', 'Status', 'Aksi'].map((label) => <th className="p-3" key={label}>{label}</th>)}</tr></thead><tbody>{accounts.map((account) => {
        const remaining = account.max_uses == null ? null : Math.max(0, account.max_uses - account.used_count)
        const haystack = [account.product_name, ...account.option_values, account.email, account.used_count, account.max_uses ?? 'tak terbatas', remaining ?? 'tak terbatas', account.has_password ? 'sandi tersedia' : 'sandi tidak tersedia', account.has_totp ? 'authenticator tersedia' : 'authenticator tidak tersedia', account.is_active ? 'aktif' : 'nonaktif'].join(' ').toLocaleLowerCase('id-ID')
        if (search.trim() && !haystack.includes(search.trim().toLocaleLowerCase('id-ID'))) return null
        return <tr key={account.id} className="border-t border-greenroom-border"><td className="p-3">{account.product_name ?? 'Produk'} · {account.option_values.join(' / ') || 'Produk utama'}</td><td className="p-3">{account.email}</td><td className="p-3">{account.used_count} / {account.max_uses ?? '∞'}</td><td className="p-3">{remaining ?? 'Tak terbatas'}</td><td className="p-3">{account.has_password ? 'Tersedia' : 'Tidak tersedia'}</td><td className="p-3">{account.has_totp ? 'Tersedia' : 'Tidak tersedia'}</td><td className="p-3">{account.is_active ? 'Aktif' : 'Nonaktif'}</td><td className="p-3"><div className="flex flex-wrap gap-2"><button className={button} disabled={busy} type="button" onClick={() => openEdit(account)}>Edit</button><button className={button} disabled={busy || remaining === 0} type="button" onClick={() => { setAddingStock(account); setEditing(null); setAdditionalStock('1'); setError('') }}>Tambah stok</button><button className={button} disabled={busy} type="button" onClick={() => void toggle(account)}>{account.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button><button className={`${button} border-greenroom-danger text-greenroom-danger`} disabled={busy} type="button" onClick={() => void remove(account)}>Hapus permanen</button></div></td></tr>
      })}</tbody></table>}
      {!loading && accounts.length === 0 && <p className="px-5 pb-5 text-greenroom-muted">Stok katalog baru masih kosong. Akun lama tetap berada di fitur Akun.</p>}
    </section>
    {editing && <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4"><form role="dialog" aria-modal="true" aria-label="Edit akun stok" onSubmit={(event) => void saveEdit(event)} className="max-h-[90vh] w-full max-w-xl space-y-4 overflow-y-auto rounded-2xl bg-white p-6">
      <div><h2 className="text-xl font-extrabold">Edit akun stok</h2><p className="mt-1 text-sm text-greenroom-muted">Variasi: {editing.product_name ?? 'Produk'} · {editing.option_values.join(' / ') || 'Produk utama'}</p></div>
      <label className="block font-semibold">Email akun<input className={input} type="email" required value={editEmail} onChange={(event) => setEditEmail(event.target.value)} /></label>
      <label className="block font-semibold">Total stok<input className={input} type="number" min={Math.max(1, editing.used_count)} max="9999" required value={editMaxUses} onChange={(event) => setEditMaxUses(event.target.value)} /><span className="mt-1 block text-sm font-normal text-greenroom-muted">Sudah terpakai: {editing.used_count}. Total stok tidak dapat lebih kecil dari angka ini.</span></label>
      <label className="block font-semibold">Prioritas<input className={input} type="number" min="0" max="9999" value={editPriority} onChange={(event) => setEditPriority(event.target.value)} /></label>
      <label className="block font-semibold">Ganti sandi (opsional)<input className={input} type="password" autoComplete="new-password" value={editPassword} onChange={(event) => setEditPassword(event.target.value)} /></label>
      <label className="block font-semibold">Ganti secret authenticator (opsional)<input className={input} type="password" autoComplete="off" value={editTotp} onChange={(event) => setEditTotp(event.target.value)} /></label>
      <p className="text-sm text-greenroom-muted">Kosongkan sandi atau secret untuk mempertahankan nilai yang tersimpan.</p>
      <div className="flex justify-end gap-2"><button className={button} type="button" disabled={busy} onClick={() => setEditing(null)}>Batal</button><button className={primary} type="submit" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan perubahan'}</button></div>
    </form></div>}
    {addingStock && <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4"><form role="dialog" aria-modal="true" aria-label="Tambah stok akun" onSubmit={(event) => void addStock(event)} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6">
      <div><h2 className="text-xl font-extrabold">Tambah stok akun</h2><p className="mt-1 text-sm text-greenroom-muted">{addingStock.email} · stok saat ini {addingStock.max_uses ?? addingStock.used_count}</p></div>
      <label className="block font-semibold">Jumlah tambahan<input className={input} type="number" min="1" max="9999" required value={additionalStock} onChange={(event) => setAdditionalStock(event.target.value)} /></label>
      <p className="text-sm text-greenroom-muted">Stok tambahan akan ditambahkan ke total stok akun ini. Jumlah terpakai tetap sama.</p>
      <div className="flex justify-end gap-2"><button className={button} type="button" disabled={busy} onClick={() => setAddingStock(null)}>Batal</button><button className={primary} type="submit" disabled={busy}>{busy ? 'Menyimpan…' : 'Tambah stok'}</button></div>
    </form></div>}
  </ShopAdminShell>
}
