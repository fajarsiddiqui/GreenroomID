import { useEffect, useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'

type Method = { id: string; name: string; kind: 'bank' | 'ewallet' | 'qris'; account_number: string | null;
  account_name: string; logo_url: string | null; qris_image_path: string | null; sort_order: number; is_active: boolean; merchant_name: string; merchant_aliases: string[] }
type Form = Omit<Method, 'id'>
const client = new QueryClient()
const base = 'inline-flex min-h-11 items-center justify-center rounded-greenroom-control border px-4 font-bold disabled:opacity-50'
const primary = `${base} border-greenroom-primary bg-greenroom-primary text-white hover:bg-greenroom-primary-hover`
const secondary = `${base} border-greenroom-input-border bg-white text-greenroom-ink hover:bg-greenroom-bg`
const input = 'min-h-11 w-full rounded-greenroom-control border border-greenroom-input-border bg-white px-3 text-greenroom-ink'
const blank: Form = { name: 'QRIS', kind: 'qris', account_number: null, account_name: 'QRIS', logo_url: '', qris_image_path: null, sort_order: 0, is_active: true, merchant_name: 'GreenroomID', merchant_aliases: [] }
async function listMethods() {
  const { data, error } = await supabase.from('shop_payment_methods')
    .select('id,name,kind,account_number,account_name,logo_url,qris_image_path,sort_order,is_active,merchant_name,merchant_aliases').eq('kind', 'qris').order('sort_order')
  if (error) throw error
  return data as Method[]
}
function Page() {
  const queryClient = useQueryClient()
  const methods = useQuery({ queryKey: ['shop-admin-payment-methods'], queryFn: listMethods })
  const [editing, setEditing] = useState<Method | 'new' | null>(null)
  const [form, setForm] = useState<Form>(blank)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [qrisFile, setQrisFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    if (!qrisFile) return
    const url = URL.createObjectURL(qrisFile)
    setPreview(url)
    return () => { URL.revokeObjectURL(url); setPreview(null) }
  }, [qrisFile])
  function open(method: Method | 'new') {
    setEditing(method); setError(''); setQrisFile(null)
    setForm(method === 'new' ? { ...blank } : { name: method.name, kind: 'qris', account_number: null,
      account_name: method.account_name, logo_url: method.logo_url, qris_image_path: method.qris_image_path,
      sort_order: method.sort_order, is_active: method.is_active, merchant_name: method.merchant_name || 'GreenroomID', merchant_aliases: method.merchant_aliases ?? [] })
  }
  async function save() {
    if (!form.name.trim() || !form.merchant_name.trim() || !qrisFile && !form.qris_image_path
      || !Number.isInteger(form.sort_order)) { setError('Periksa nama, nomor akun, URL logo, dan urutan.'); return }
    setBusy(true); setError('')
    const id = editing === 'new' ? crypto.randomUUID() : (editing as Method).id
    let newPath: string | null = null
    if (qrisFile) {
      const extension = qrisFile.type === 'image/jpeg' ? 'jpg' : qrisFile.type === 'image/png' ? 'png' : 'webp'
      newPath = `qris/${id}/${crypto.randomUUID()}.${extension}`
      const uploaded = await supabase.storage.from('shop-images').upload(newPath, qrisFile, { contentType: qrisFile.type })
      if (uploaded.error) { setBusy(false); setError('Gagal mengunggah gambar QRIS.'); return }
    }
    const oldPath = editing === 'new' ? null : (editing as Method).qris_image_path
    const values = { ...form, id, name: form.name.trim(), kind: 'qris' as const, account_name: 'QRIS',
      account_number: null, qris_image_path: newPath ?? form.qris_image_path, is_active: true, logo_url: null }
    const result = editing === 'new'
      ? await supabase.from('shop_payment_methods').insert(values)
      : await supabase.from('shop_payment_methods').update(values).eq('id', id)
    setBusy(false)
    if (result.error) { if (newPath) await supabase.storage.from('shop-images').remove([newPath]); setError('Gagal menyimpan metode pembayaran.'); return }
    const disabled = await supabase.from('shop_payment_methods').update({ is_active: false }).neq('id', id).eq('is_active', true)
    if (disabled.error) setError('QRIS tersimpan, tetapi metode pembayaran lain gagal dinonaktifkan.')
    if (oldPath && oldPath !== values.qris_image_path) {
      const removed = await supabase.storage.from('shop-images').remove([oldPath])
      if (removed.error) setError('Metode tersimpan, tetapi gambar lama gagal dibersihkan.')
    }
    setEditing(null)
    await queryClient.invalidateQueries({ queryKey: ['shop-admin-payment-methods'] })
  }
  return <ShopAdminShell>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-extrabold">Metode Pembayaran</h1><p className="mt-2 text-greenroom-muted">QRIS statis yang ditampilkan pada checkout pelanggan.</p></div>
      {!methods.data?.length && <button type="button" className={primary} onClick={() => open('new')}>Atur QRIS</button>}</div>
    {methods.isPending && <p role="status">Memuat metode pembayaran…</p>}
    {methods.isError && <p role="alert" className="text-greenroom-danger">Gagal memuat metode pembayaran. <button type="button" className={secondary} onClick={() => void methods.refetch()}>Coba lagi</button></p>}
    <div className="overflow-x-auto rounded-greenroom-card border border-greenroom-border bg-white"><table className="w-full min-w-[720px] text-left text-sm">
      <thead className="bg-greenroom-tint text-greenroom-muted"><tr>{['Nama', 'Metode', 'QRIS', 'Status', 'Aksi'].map((heading) => <th key={heading} className="p-4">{heading}</th>)}</tr></thead>
      <tbody>{methods.data?.map((method) => <tr key={method.id} className="border-t border-greenroom-border">
        <td className="p-4">{method.name}</td><td className="p-4">QRIS statis</td>
        <td className="p-4">{method.qris_image_path ? <img src={supabase.storage.from('shop-images').getPublicUrl(method.qris_image_path).data.publicUrl} alt={`QRIS ${method.name}`} className="h-14 w-14 object-contain" /> : 'Gambar tidak tersedia'}</td>
        <td className="p-4">{method.is_active ? 'Aktif' : 'Nonaktif'}</td>
        <td className="p-4"><button type="button" className={secondary} onClick={() => open(method)}>Edit</button></td>
      </tr>)}</tbody></table>{methods.data?.length === 0 && <p className="p-5 text-greenroom-muted">Belum ada metode pembayaran.</p>}</div>
    {editing && <div className="fixed inset-0 z-50 flex items-center justify-center bg-greenroom-ink/60 p-4"><section role="dialog" aria-modal="true" aria-label="Form metode pembayaran" className="w-full max-w-lg space-y-3 rounded-greenroom-card bg-white p-6">
      <h2 className="text-xl font-bold">{editing === 'new' ? 'Tambah metode' : 'Edit metode'}</h2>
      <label className="block font-bold">Nama<input className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <p className="text-sm text-greenroom-muted">Metode pembayaran pelanggan: QRIS statis</p>
      <label className="block font-bold">Nama merchant pada struk<input className={input} maxLength={120} value={form.merchant_name} onChange={(e) => setForm({ ...form, merchant_name: e.target.value })} /></label>
      <label className="block font-bold">Alias merchant<input className={input} placeholder="Contoh: Greenroom ID, GreenroomID" value={form.merchant_aliases.join(', ')} onChange={(e) => setForm({ ...form, merchant_aliases: e.target.value.split(',').map((value) => value.trim()).filter(Boolean) })} /><span className="mt-1 block text-xs font-normal text-greenroom-muted">Pisahkan dengan koma. Nama aplikasi pembayaran/pengakuisisi tidak perlu dimasukkan.</span></label>
      <div className="space-y-2"><p className="font-bold">Gambar QRIS</p>
        {(preview || form.qris_image_path) && <img src={preview ?? supabase.storage.from('shop-images').getPublicUrl(form.qris_image_path!).data.publicUrl} alt="Pratinjau QRIS" className="max-h-48 w-full object-contain" />}
        <label className={`${secondary} cursor-pointer`}>{preview || form.qris_image_path ? 'Ganti gambar' : 'Pilih gambar'}<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => {
          const file = e.target.files?.[0]; e.target.value = ''
          if (!file) return
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setError('Pilih gambar JPG, PNG, atau WebP.'); return }
          if (file.size > 2097152) { setError('Gambar QRIS maksimal 2 MB.'); return }
          setError(''); setQrisFile(file)
        }} /></label>
        {(qrisFile || form.qris_image_path) && <button type="button" className={secondary} onClick={() => { setQrisFile(null); setForm({ ...form, qris_image_path: null }) }}>Hapus gambar</button>}
      </div>
      <label className="block font-bold">Urutan<input type="number" className={input} value={form.sort_order} onChange={(e) => setForm({ ...form, sort_order: Number(e.target.value) })} /></label>
      <label className="flex min-h-11 items-center gap-2 font-bold"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} />Aktif</label>
      {error && <p role="alert" className="text-greenroom-danger">{error}</p>}
      <div className="flex justify-end gap-2"><button type="button" className={secondary} onClick={() => setEditing(null)}>Batal</button><button type="button" disabled={busy} className={primary} onClick={() => void save()}>Simpan</button></div>
    </section></div>}
  </ShopAdminShell>
}
export default function AdminPembayaran() { return <QueryClientProvider client={client}><Page /></QueryClientProvider> }
