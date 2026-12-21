import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'
import { combinations } from '../../lib/variations'
import type { VariationAxis } from '../../lib/variations'
import { deleteShopImage, imageAccept, imageUrl, saveShopImage } from '../../lib/shopImages'
import type { ShopImage } from '../../lib/shopImages'

type CatalogProduct = {
  id: string
  name: string | null
  category: string | null
  description: string | null
  terms: string | null
  image_url: string | null
  is_active: boolean
  sort_order: number
  variation_axes: VariationAxis[] | null
  variants: { id: string; price: number | null; option_values: string[] | null; is_active: boolean }[]
}

type VariantDraft = { optionValues: string[]; price: string; isActive: boolean; image: ShopImage | null; file: File | null; previewUrl?: string; removeImage: boolean }

type Draft = {
  name: string
  category: string
  description: string
  terms: string
  variationAxes: VariationAxis[]
  variants: VariantDraft[]
  sortOrder: string
  isVisible: boolean
}

type SectionId = 'info' | 'sales' | 'media' | 'display'

const sections: { id: SectionId; number: string; title: string; description: string }[] = [
  { id: 'info', number: '01', title: 'Informasi Produk', description: 'Nama, kategori, dan penjelasan produk' },
  { id: 'sales', number: '02', title: 'Harga & Pilihan', description: 'Harga dan pilihan produk' },
  { id: 'media', number: '03', title: 'Media', description: 'Gambar produk' },
  { id: 'display', number: '04', title: 'Tampilan Katalog', description: 'Status dan posisi produk' }
]

const emptyDraft = (): Draft => ({
  name: '', category: '', description: '', terms: '', variationAxes: [],
  variants: [{ optionValues: [], price: '', isActive: true, image: null, file: null, removeImage: false }],
  sortOrder: '', isVisible: false
})

const input = 'mt-2 min-h-11 w-full rounded-xl border border-greenroom-input-border bg-white px-3 py-2 text-sm text-greenroom-ink outline-none transition focus:border-greenroom-primary focus:ring-2 focus:ring-greenroom-primary/15'
const button = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-4 py-2 text-sm font-bold text-greenroom-ink transition hover:bg-greenroom-bg disabled:cursor-not-allowed disabled:opacity-50'
const primary = 'inline-flex min-h-11 items-center justify-center rounded-xl bg-greenroom-primary px-5 py-2 text-sm font-bold text-white transition hover:bg-greenroom-primary-hover disabled:cursor-not-allowed disabled:opacity-50'

function money(value: number | null | undefined) {
  return value == null ? 'Harga belum diisi' : `Rp ${new Intl.NumberFormat('id-ID').format(value)}`
}

function productPrice(product: CatalogProduct) {
  const prices = product.variants?.map((variant) => variant.price).filter((price): price is number => price != null) ?? []
  return prices.length ? money(Math.min(...prices)) : 'Harga belum diisi'
}

function variantKey(values: string[]) { return JSON.stringify(values) }

function makeVariantDrafts(axes: VariationAxis[], existing: VariantDraft[] = []): VariantDraft[] {
  const values = axes.length ? combinations(axes) : [[]]
  return values.map((optionValues, index) => {
    const prior = existing.find((variant) => variantKey(variant.optionValues) === variantKey(optionValues))
    const positional = existing[index]?.optionValues.length === optionValues.length ? existing[index] : undefined
    return prior ?? (positional ? { ...positional, optionValues } : { optionValues, price: '', isActive: true, image: null, file: null, removeImage: false })
  })
}

function normalizeAxes(axes: VariationAxis[]): VariationAxis[] {
  return axes.map((axis) => ({
    name: axis.name.trim(),
    options: [...new Map(axis.options.map((option) => option.trim()).filter(Boolean).map((option) => [option.toLocaleLowerCase('id-ID'), option])).values()]
  })).filter((axis) => axis.name && axis.options.length > 0)
}

export default function AdminKatalog() {
  const [products, setProducts] = useState<CatalogProduct[]>([])
  const [images, setImages] = useState<ShopImage[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [section, setSection] = useState<SectionId>('info')
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [editingProduct, setEditingProduct] = useState<CatalogProduct | null>(null)
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [savedMessage, setSavedMessage] = useState('')
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState<'all' | 'visible' | 'hidden'>('all')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const objectUrls = useRef(new Set<string>())

  useEffect(() => {
    let active = true
    async function load() {
      const [productResult, imageResult] = await Promise.all([
        supabase.from('shop_products').select('id,name,category,description,terms,image_url,is_active,sort_order,variation_axes,variants:shop_variants(id,price,option_values,is_active)').order('sort_order'),
        supabase.from('shop_images').select('id,product_id,variant_id,path,sort_order').order('sort_order')
      ])
      if (!active) return
      if (productResult.error || imageResult.error) setLoadError('Gagal memuat katalog. Pastikan migrasi katalog terbaru sudah diterapkan.')
      else {
        setProducts((productResult.data ?? []) as CatalogProduct[])
        setImages((imageResult.data ?? []) as ShopImage[])
      }
      setLoading(false)
    }
    void load()
    return () => { active = false }
  }, [])

  useEffect(() => () => objectUrls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  const query = search.trim().toLocaleLowerCase('id-ID')
  const visibleProducts = products.filter((product) => (filter === 'all' || product.is_active === (filter === 'visible'))
    && (!query || [product.name, product.category, product.description, product.terms, product.is_active ? 'tampil aktif' : 'draft nonaktif',
      ...product.variants.flatMap((variant) => [variant.price, ...(variant.option_values ?? []), variant.is_active ? 'aktif' : 'nonaktif'])]
      .join(' ').toLocaleLowerCase('id-ID').includes(query)))
  const currentIndex = sections.findIndex((item) => item.id === section)
  function catalogImage(product: CatalogProduct) {
    const path = images.find((image) => image.product_id === product.id && !image.variant_id)?.path ?? product.image_url
    return path ? (path.startsWith('http') ? path : imageUrl(path)) : undefined
  }
  const previewImages = useMemo(() => selectedFiles.map((file) => {
    const url = URL.createObjectURL(file)
    objectUrls.current.add(url)
    return { file, url }
  }), [selectedFiles])

  function openNew() {
    setEditingProduct(null)
    setDraft(emptyDraft())
    setSelectedFiles([])
    setSection('info')
    setSavedMessage('')
    setSaveError('')
    setEditorOpen(true)
  }

  function openEdit(product: CatalogProduct) {
    const variantDrafts = (product.variants ?? []).map((variant) => ({
      optionValues: variant.option_values ?? [], price: variant.price == null ? '' : String(variant.price),
      isActive: variant.is_active,
      image: images.find((item) => item.variant_id === variant.id) ?? null, file: null, removeImage: false
    }))
    setEditingProduct(product)
    setDraft({
      name: product.name ?? '', category: product.category ?? '', description: product.description ?? '', terms: product.terms ?? '',
      variationAxes: product.variation_axes ?? [], variants: variantDrafts.length ? variantDrafts : makeVariantDrafts(product.variation_axes ?? []),
      sortOrder: String(product.sort_order ?? ''), isVisible: product.is_active
    })
    setSelectedFiles([])
    setSection('info')
    setSavedMessage('')
    setSaveError('')
    setEditorOpen(true)
  }

  function closeEditor() {
    setEditorOpen(false)
    setSelectedFiles([])
    setNotice('')
  }

  function updateAxis(index: number, patch: Partial<VariationAxis>) {
    setDraft((current) => {
      const variationAxes = current.variationAxes.map((axis, axisIndex) => axisIndex === index ? { ...axis, ...patch } : axis)
      return { ...current, variationAxes, variants: makeVariantDrafts(normalizeAxes(variationAxes), current.variants) }
    })
  }

  function updateVariant(index: number, patch: Partial<VariantDraft>) {
    setDraft((current) => ({ ...current, variants: current.variants.map((variant, row) => row === index ? { ...variant, ...patch } : variant) }))
  }

  async function refreshCatalog() {
    const [productResult, imageResult] = await Promise.all([
      supabase.from('shop_products').select('id,name,category,description,terms,image_url,is_active,sort_order,variation_axes,variants:shop_variants(id,price,option_values,is_active)').order('sort_order'),
      supabase.from('shop_images').select('id,product_id,variant_id,path,sort_order').order('sort_order')
    ])
    if (productResult.error || imageResult.error) throw new Error('Gagal memuat ulang katalog.')
    setProducts((productResult.data ?? []) as CatalogProduct[])
    setImages((imageResult.data ?? []) as ShopImage[])
  }

  async function saveCatalog(forceVisible?: boolean) {
    setBusy(true)
    setSaveError('')
    const isVisible = forceVisible ?? draft.isVisible
    const axes = normalizeAxes(draft.variationAxes)
    const variants = makeVariantDrafts(axes, draft.variants)
    const invalidNumeric = variants.some((variant) =>
      variant.price !== '' && (!Number.isInteger(Number(variant.price)) || Number(variant.price) < 0))
    if (invalidNumeric) {
      setBusy(false)
      setSaveError('Harga harus berupa angka nol atau lebih.')
      return
    }
    if (selectedFiles.some((file) => !imageAccept.split(',').includes(file.type))) {
      setBusy(false)
      setSaveError('Gambar produk harus JPG, PNG, atau WebP.')
      return
    }

    const oldImages = images.filter((image) => image.product_id === editingProduct?.id)
    const { data: productId, error } = await supabase.rpc('shop_admin_save_catalog', {
      p_product_id: editingProduct?.id ?? null,
      p_name: draft.name,
      p_category: draft.category,
      p_description: draft.description,
      p_terms: draft.terms,
      p_sort_order: Number(draft.sortOrder) || 0,
      p_is_active: isVisible,
      p_variation_axes: axes,
      p_variants: variants.map((variant) => ({
        option_values: variant.optionValues,
        price: variant.price === '' ? null : Number(variant.price),
        is_active: variant.isActive
      }))
    })
    if (error || typeof productId !== 'string') {
      setBusy(false)
      setSaveError(error?.code === 'PGRST202' ? 'Migrasi katalog terbaru belum diterapkan di Supabase.'
        : error?.message.includes('account_exists') ? 'Variasi lama masih terhubung ke akun. Lepaskan akun terkait sebelum menghapus variasi itu.'
          : error?.message.includes('active_order') ? 'Variasi lama masih terhubung ke pesanan aktif.'
            : 'Gagal menyimpan produk dan variasinya.')
      return
    }

    const { data: savedVariants, error: variantsError } = await supabase.from('shop_variants')
      .select('id,option_values').eq('product_id', productId)
    if (variantsError) {
      setBusy(false)
      setSaveError('Produk tersimpan, tetapi daftar variasinya gagal dimuat ulang.')
      return
    }
    const variantByKey = new Map((savedVariants ?? []).map((variant) => [variantKey(variant.option_values ?? []), variant.id]))
    try {
      for (const variant of variants) {
        const variantId = variantByKey.get(variantKey(variant.optionValues))
        if (!variantId) continue
        if (variant.file) await saveShopImage(variant.file, productId, variantId, variant.image ?? undefined)
        else if (variant.removeImage && variant.image) await deleteShopImage(variant.image)
      }
      for (const [index, file] of selectedFiles.entries()) {
        await saveShopImage(file, productId, null, undefined, oldImages.filter((image) => !image.variant_id).length + index)
      }
      const { data: nextImages, error: imagesError } = await supabase.from('shop_images')
        .select('id,product_id,variant_id,path,sort_order').eq('product_id', productId)
      if (imagesError) throw new Error('Gambar tersimpan sebagian.')
      const nextPaths = new Set((nextImages ?? []).map((image) => image.path))
      const removedPaths = oldImages.filter((image) => !nextPaths.has(image.path)).map((image) => image.path)
      if (removedPaths.length) await supabase.storage.from('shop-images').remove(removedPaths)
      await refreshCatalog()
      setEditorOpen(false)
      setEditingProduct(null)
      setSelectedFiles([])
      setNotice(isVisible ? 'Produk disimpan dan ditampilkan di Shop publik.' : 'Produk disimpan sebagai draft.')
    } catch {
      setSaveError('Produk tersimpan, tetapi ada gambar yang belum berhasil disimpan.')
    }
    setBusy(false)
  }

  async function deleteCatalogProduct(product: CatalogProduct) {
    const confirmation = window.prompt(`Penghapusan permanen. Ketik nama produk untuk melanjutkan:\n${product.name ?? '(tanpa nama)'}`)
    if (confirmation !== (product.name ?? '(tanpa nama)')) return
    setBusy(true)
    setSaveError('')
    const productImages = images.filter((image) => image.product_id === product.id)
    const { error } = await supabase.rpc('shop_admin_delete_product', { p_product_id: product.id })
    if (error) {
      setSaveError(error.message.includes('account_exists') ? 'Produk masih terhubung ke akun. Lepaskan akun terkait sebelum menghapusnya.'
        : error.message.includes('active_order') ? 'Produk masih terhubung ke pesanan aktif.'
          : 'Produk gagal dihapus permanen.')
      setBusy(false)
      return
    }
    const { error: storageError } = productImages.length
      ? await supabase.storage.from('shop-images').remove(productImages.map((image) => image.path))
      : { error: null }
    setProducts((current) => current.filter((row) => row.id !== product.id))
    setImages((current) => current.filter((image) => image.product_id !== product.id))
    setNotice(storageError ? 'Produk terhapus, tetapi ada berkas gambar yang gagal dibersihkan.' : 'Produk katalog dihapus permanen.')
    setBusy(false)
  }

  function handleFileChange(files: FileList | null) {
    setSelectedFiles(files ? Array.from(files) : [])
  }

  function renderSection() {
    const currentProductImages = editingProduct ? images.filter((image) => image.product_id === editingProduct.id && !image.variant_id) : []
    if (section === 'info') return <div className="space-y-5">
      <Field label="Nama produk"><input className={input} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Contoh: Paket Akses Premium" /></Field>
      <Field label="Kategori"><input className={input} value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })} placeholder="Contoh: Akun digital" /></Field>
      <Field label="Deskripsi"><textarea className={`${input} min-h-28 resize-y`} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} placeholder="Jelaskan produk secara singkat" /></Field>
      <Field label="Ketentuan"><textarea className={`${input} min-h-24 resize-y`} value={draft.terms} onChange={(event) => setDraft({ ...draft, terms: event.target.value })} placeholder="Tambahkan ketentuan jika diperlukan" /></Field>
    </div>

    if (section === 'sales') return <div className="space-y-6">
      <div className="rounded-2xl border border-greenroom-border bg-greenroom-bg/70 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h3 className="font-bold text-greenroom-ink">Pilihan produk</h3><p className="mt-1 text-sm text-greenroom-muted">Buat sampai dua kelompok pilihan. Setiap kombinasi punya harga dan gambar sendiri. Stok mengikuti akun yang ditautkan ke variasi.</p></div>
          <button type="button" className={button} disabled={draft.variationAxes.length >= 2} onClick={() => setDraft((current) => ({ ...current, variationAxes: [...current.variationAxes, { name: '', options: [''] }] }))}>+ Tambah pilihan</button>
        </div>
        {draft.variationAxes.map((axis, index) => <div key={index} className="mt-4 rounded-xl border border-greenroom-border bg-white p-3 sm:p-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label={`Nama pilihan ${index + 1}`}><input className={input} value={axis.name} onChange={(event) => updateAxis(index, { name: event.target.value })} placeholder="Contoh: Masa aktif" /></Field>
            <button type="button" className={`${button} text-greenroom-danger`} onClick={() => setDraft((current) => { const variationAxes = current.variationAxes.filter((_, axisIndex) => axisIndex !== index); return { ...current, variationAxes, variants: makeVariantDrafts(normalizeAxes(variationAxes), current.variants) } })}>Hapus pilihan</button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {axis.options.map((option, optionIndex) => <div key={optionIndex} className="flex items-end gap-2">
              <Field label={`Opsi ${optionIndex + 1}`}><input className={input} value={option} onChange={(event) => updateAxis(index, { options: axis.options.map((value, row) => row === optionIndex ? event.target.value : value) })} placeholder="Contoh: 1 Minggu" /></Field>
              <button type="button" aria-label={`Hapus opsi ${optionIndex + 1}`} className={`${button} px-3 text-greenroom-danger`} onClick={() => updateAxis(index, { options: axis.options.filter((_, row) => row !== optionIndex) })}>×</button>
            </div>)}
          </div>
          <button type="button" className="mt-3 min-h-10 rounded-xl border border-dashed border-greenroom-input-border px-3 text-sm font-bold text-greenroom-primary" onClick={() => updateAxis(index, { options: [...axis.options, ''] })}>+ Tambah opsi</button>
        </div>)}
      </div>
      <div className="space-y-3">
        <div><h3 className="font-bold text-greenroom-ink">Harga &amp; gambar per variasi</h3><p className="mt-1 text-sm text-greenroom-muted">Harga dan gambar bersifat opsional. Jumlah stok dikelola otomatis berdasarkan kuota akun di menu Stok Akun.</p></div>
        {draft.variants.map((variant, index) => <div key={variantKey(variant.optionValues)} className="rounded-2xl border border-greenroom-border bg-white p-4">
          <p className="mb-3 font-bold text-greenroom-ink">{variant.optionValues.filter(Boolean).join(' · ') || 'Produk utama'}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Harga"><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-greenroom-muted">Rp</span><input type="number" min="0" className={`${input} pl-10`} value={variant.price} onChange={(event) => updateVariant(index, { price: event.target.value })} placeholder="Kosongkan jika belum ditentukan" /></div></Field>
            <div className="rounded-xl border border-greenroom-border bg-greenroom-bg p-3 text-sm text-greenroom-muted">Stok akan dihitung dari sisa kuota akun yang terhubung dengan variasi ini.</div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <label className={`${button} cursor-pointer`}>Pilih gambar<input type="file" accept={imageAccept} className="sr-only" onChange={(event) => { const file = event.target.files?.[0] ?? null; const previewUrl = file ? URL.createObjectURL(file) : undefined; if (previewUrl) objectUrls.current.add(previewUrl); updateVariant(index, { file, previewUrl, removeImage: false }) }} /></label>
            {(variant.previewUrl || (variant.image && !variant.removeImage)) && <img src={variant.previewUrl ?? imageUrl(variant.image!.path)} alt={`Gambar ${variant.optionValues.join(' ') || 'produk utama'}`} className="h-16 w-16 rounded-xl border border-greenroom-border object-cover" />}
            {(variant.image || variant.file) && <button type="button" className="text-sm font-bold text-greenroom-danger" onClick={() => updateVariant(index, { file: null, previewUrl: undefined, removeImage: !!variant.image })}>Hapus gambar</button>}
          </div>
        </div>)}
      </div>
    </div>

    if (section === 'media') return <div className="space-y-5">
      <label className="flex min-h-48 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-greenroom-input-border bg-greenroom-bg/70 p-6 text-center transition hover:border-greenroom-primary">
        <span className="mb-2 grid h-12 w-12 place-items-center rounded-2xl bg-white text-2xl text-greenroom-primary">＋</span>
        <strong className="text-greenroom-ink">Tambah gambar produk</strong>
        <span className="mt-1 text-sm text-greenroom-muted">Media tidak wajib. Kamu bisa menambahkan lebih dari satu.</span>
        <input type="file" accept={imageAccept} multiple className="sr-only" onChange={(event) => handleFileChange(event.target.files)} />
      </label>
      {(currentProductImages.length > 0 || previewImages.length > 0 || editingProduct?.image_url) && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{currentProductImages.map((image) => <img key={image.id} src={imageUrl(image.path)} alt="Gambar produk tersimpan" className="aspect-square w-full rounded-xl border border-greenroom-border object-cover" />)}{previewImages.map(({ url }, index) => <img key={url} src={url} alt={`Pratinjau gambar ${index + 1}`} className="aspect-square w-full rounded-xl border border-greenroom-border object-cover" />)}{currentProductImages.length === 0 && previewImages.length === 0 && editingProduct?.image_url && <img src={editingProduct.image_url.startsWith('http') ? editingProduct.image_url : imageUrl(editingProduct.image_url)} alt="Gambar produk" className="aspect-square w-full rounded-xl border border-greenroom-border object-cover" />}</div>}
      {selectedFiles.length > 0 && <p className="text-sm text-greenroom-muted">{selectedFiles.length} berkas dipilih untuk pratinjau.</p>}
    </div>

    return <div className="space-y-5">
      <div className="rounded-2xl border border-greenroom-border bg-white p-4 sm:p-5">
        <div className="flex items-center justify-between gap-4">
          <div><h3 className="font-bold text-greenroom-ink">Tampilkan di katalog</h3><p className="mt-1 text-sm text-greenroom-muted">Produk bisa disembunyikan dan dilanjutkan nanti.</p></div>
          <button type="button" role="switch" aria-checked={draft.isVisible} onClick={() => setDraft({ ...draft, isVisible: !draft.isVisible })} className={`relative h-7 w-12 rounded-full transition ${draft.isVisible ? 'bg-greenroom-primary' : 'bg-gray-300'}`}><span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition ${draft.isVisible ? 'left-6' : 'left-1'}`} /></button>
        </div>
      </div>
      <Field label="Urutan tampil" hint="Angka lebih kecil tampil lebih dulu"><input type="number" className={input} value={draft.sortOrder} onChange={(event) => setDraft({ ...draft, sortOrder: event.target.value })} placeholder="Otomatis" /></Field>
      <div className="rounded-2xl bg-greenroom-tint p-4 text-sm leading-relaxed text-greenroom-muted"><strong className="text-greenroom-ink">Pratinjau perilaku katalog</strong><ul className="mt-2 list-inside list-disc space-y-1"><li>Informasi yang kosong tidak ditampilkan.</li><li>Produk tanpa gambar memakai gambar pengganti.</li><li>Produk tanpa harga dapat menampilkan “Hubungi Admin”.</li></ul></div>
    </div>
  }

  return <ShopAdminShell>
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div><p className="mb-2 text-xs font-extrabold uppercase tracking-[0.16em] text-greenroom-primary">Shop Admin</p><h1 className="text-3xl font-extrabold text-greenroom-ink">Katalog</h1><p className="mt-2 max-w-2xl text-sm text-greenroom-muted">Atur informasi yang muncul di halaman Shop. Semua isian produk bersifat opsional.</p></div>
      <div className="flex flex-wrap gap-2"><Link to="/shop" className={button}>Lihat halaman Shop</Link><button type="button" className={primary} onClick={openNew}>+ Tambah produk</button></div>
    </div>

    {!editorOpen ? <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-greenroom-border bg-white p-4">
        <div><strong className="text-greenroom-ink">Produk katalog</strong><p className="mt-1 text-sm text-greenroom-muted">{products.length} produk</p></div>
        <input aria-label="Cari di semua kolom katalog" className={`${input} mt-0 max-w-md`} type="search" placeholder="Cari produk, kategori, opsi, harga, status…" value={search} onChange={(event) => setSearch(event.target.value)} />
        <div className="flex gap-2">{(['all', 'visible', 'hidden'] as const).map((value) => <button key={value} type="button" onClick={() => setFilter(value)} className={`min-h-10 rounded-xl px-3 text-sm font-bold ${filter === value ? 'bg-greenroom-primary text-white' : 'text-greenroom-muted hover:bg-greenroom-bg'}`}>{value === 'all' ? 'Semua' : value === 'visible' ? 'Tampil' : 'Draft'}</button>)}</div>
      </div>
      {notice && <p role="status" className="mb-4 rounded-xl bg-greenroom-tint p-3 text-sm text-greenroom-ink">{notice}</p>}
      {saveError && <p role="alert" className="mb-4 rounded-xl bg-greenroom-danger-bg p-3 text-sm text-greenroom-danger">{saveError}</p>}
      {loading && <p role="status" className="py-8 text-center text-sm text-greenroom-muted">Memuat katalog…</p>}
      {loadError && <p role="alert" className="rounded-xl bg-greenroom-danger-bg p-4 text-sm text-greenroom-danger">{loadError}</p>}
      {!loading && !loadError && visibleProducts.length === 0 && <div className="rounded-3xl border border-dashed border-greenroom-input-border bg-white px-6 py-14 text-center"><div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-greenroom-tint text-2xl text-greenroom-primary">▧</div><h2 className="text-lg font-bold text-greenroom-ink">Katalog masih kosong</h2><p className="mx-auto mt-2 max-w-md text-sm text-greenroom-muted">Mulai dengan membuat produk. Informasi bisa dilengkapi kapan saja.</p><button type="button" className={`${primary} mt-5`} onClick={openNew}>Tambah produk</button></div>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {visibleProducts.map((product) => <article key={product.id} className="overflow-hidden rounded-2xl border border-greenroom-border bg-white">
          <div className="relative aspect-[16/9] bg-greenroom-tint">{catalogImage(product) && <img src={catalogImage(product)} alt={product.name || 'Gambar produk'} className="h-full w-full object-cover" />}<span className={`absolute left-3 top-3 rounded-full px-2.5 py-1 text-xs font-bold ${product.is_active ? 'bg-greenroom-success-bg text-greenroom-success' : 'bg-gray-100 text-gray-600'}`}>{product.is_active ? 'Tampil' : 'Draft / disembunyikan'}</span></div>
          <div className="space-y-3 p-4"><div><h2 className="font-bold text-greenroom-ink">{product.name || 'Produk tanpa nama'}</h2><p className="mt-1 text-sm text-greenroom-muted">{productPrice(product)}</p></div><p className="line-clamp-2 min-h-10 text-sm text-greenroom-muted">{product.description || 'Belum ada deskripsi'}</p><div className="flex items-center justify-between border-t border-greenroom-border pt-3"><span className="text-xs text-greenroom-muted">{product.variation_axes?.length ? `${product.variation_axes.length} kelompok pilihan` : 'Tanpa pilihan'}</span><div className="flex gap-2"><button type="button" className={button} onClick={() => openEdit(product)}>Edit</button><button type="button" className={`${button} text-greenroom-danger`} disabled={busy} onClick={() => void deleteCatalogProduct(product)}>Hapus permanen</button></div></div></div>
        </article>)}
      </div>
    </> : <div className="grid items-start gap-5 xl:grid-cols-[280px_minmax(0,1fr)]">
      <aside className="rounded-2xl border border-greenroom-border bg-white p-3">
        <div className="px-3 pb-3 pt-2"><p className="text-xs font-extrabold uppercase tracking-[0.14em] text-greenroom-muted">Form Produk</p><p className="mt-1 text-sm text-greenroom-ink">Semua bagian boleh dilewati.</p></div>
        <nav aria-label="Bagian formulir produk" className="space-y-1">{sections.map((item) => <button key={item.id} type="button" onClick={() => setSection(item.id)} className={`flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition ${section === item.id ? 'bg-greenroom-tint text-greenroom-ink' : 'text-greenroom-muted hover:bg-greenroom-bg'}`}><span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl text-xs font-extrabold ${section === item.id ? 'bg-greenroom-primary text-white' : 'bg-greenroom-bg text-greenroom-muted'}`}>{item.number}</span><span><strong className="block text-sm">{item.title}</strong><small className="mt-1 block text-xs leading-relaxed">{item.description}</small></span></button>)}</nav>
        <div className="mt-4 rounded-xl bg-greenroom-bg p-3 text-xs leading-relaxed text-greenroom-muted">Isian kosong tidak menghambat alur. Kamu bisa menyimpan sebagai draft lalu melanjutkan kapan saja.</div>
      </aside>
      <section className="overflow-hidden rounded-2xl border border-greenroom-border bg-white">
        <div className="border-b border-greenroom-border px-5 py-5 sm:px-7"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-extrabold uppercase tracking-[0.14em] text-greenroom-primary">Bagian {sections[currentIndex].number} dari 04</p><h2 className="mt-1 text-2xl font-extrabold text-greenroom-ink">{sections[currentIndex].title}</h2></div><button type="button" className={button} onClick={closeEditor}>Tutup</button></div><div className="mt-4 h-1.5 overflow-hidden rounded-full bg-greenroom-bg"><div className="h-full rounded-full bg-greenroom-primary transition-all" style={{ width: `${((currentIndex + 1) / sections.length) * 100}%` }} /></div></div>
        <div className="px-5 py-6 sm:px-7"><p className="mb-5 text-sm text-greenroom-muted">{sections[currentIndex].description}. Semua isian bersifat opsional.</p>{renderSection()}{saveError && <p role="alert" className="mt-5 rounded-xl bg-greenroom-danger-bg p-3 text-sm text-greenroom-danger">{saveError}</p>}{savedMessage && <p role="status" className="mt-5 rounded-xl bg-greenroom-tint p-3 text-sm text-greenroom-ink">{savedMessage}</p>}</div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-greenroom-border bg-greenroom-bg/60 px-5 py-4 sm:px-7"><button type="button" className={button} onClick={() => currentIndex === 0 ? closeEditor() : setSection(sections[currentIndex - 1].id)}>{currentIndex === 0 ? 'Batal' : 'Sebelumnya'}</button><div className="flex flex-wrap gap-2"><button type="button" className={button} onClick={() => void saveCatalog(false)} disabled={busy}>Simpan draft</button>{currentIndex < sections.length - 1 ? <button type="button" className={primary} onClick={() => setSection(sections[currentIndex + 1].id)}>Lewati / Lanjutkan</button> : <button type="button" className={primary} onClick={() => void saveCatalog()} disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan'}</button>}</div></div>
      </section>
      <p className="xl:col-start-2 text-xs leading-relaxed text-greenroom-muted">Perubahan disimpan ke katalog dan tampil di Shop publik jika statusnya aktif.</p>
    </div>}
  </ShopAdminShell>
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="block text-sm font-bold text-greenroom-ink">{label}<span className="ml-2 text-xs font-medium text-greenroom-muted">Opsional</span>{children}{hint && <small className="mt-1 block font-normal text-greenroom-muted">{hint}</small>}</label>
}

