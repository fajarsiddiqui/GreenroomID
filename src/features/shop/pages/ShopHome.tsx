import { useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { getShopSupabase } from '../lib/supabase'
import type { VariationAxis } from '../lib/variations'
import ShopGallery from './ShopGallery'
import type { GalleryItem } from './ShopGallery'
import { imageUrl } from '../lib/shopImages'
import type { ShopImage } from '../lib/shopImages'

type Variant = { id: string; price: number | null; stock_count: number; option_values: string[] }
type Product = {
  id: string
  name: string | null
  category: string | null
  description: string | null
  terms: string | null
  image_url: string | null
  variation_axes: VariationAxis[]
  variants: Variant[]
}

const queryClient = new QueryClient()
const priceFormatter = new Intl.NumberFormat('id-ID')
function variantLabel(variant: Variant) { return variant.option_values.join(' · ') || 'Produk utama' }

async function fetchProducts(): Promise<Product[]> {
  const client = getShopSupabase()
  const { data, error } = await client
    .from('shop_products')
    .select('id, name, category, description, terms, image_url, variation_axes, variants:shop_variants(id, price, option_values)')
    .eq('is_active', true)
    .eq('variants.is_active', true)
    .order('sort_order')

  if (error) throw error
  const { data: stock, error: stockError } = await client.rpc('shop_variant_stock')
  if (stockError) throw stockError
  const availableUnits = new Map(((stock ?? []) as { variant_id: string; stock_available: number }[]).map((row) => [row.variant_id, Number(row.stock_available)]))
  return ((data ?? []) as Product[]).map((product) => ({ ...product, variants: product.variants.map((variant) => ({ ...variant, stock_count: availableUnits.get(variant.id) ?? 0 })) }))
}
async function fetchImages(productIds: string[]): Promise<ShopImage[]> {
  if (!productIds.length) return []
  const { data, error } = await getShopSupabase().from('shop_images')
    .select('id,product_id,variant_id,path,sort_order').in('product_id', productIds).order('sort_order')
  if (error) throw error
  return data as ShopImage[]
}

function ProductCard({ product, images }: { product: Product; images: ShopImage[] }) {
  const navigate = useNavigate()
  const firstVariant = product.variants[0]
  const [selectedValues, setSelectedValues] = useState(firstVariant?.option_values ?? [])
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [openTextPanel, setOpenTextPanel] = useState<'description' | 'terms' | null>(null)
  const selectedVariant = product.variants.find((variant) =>
    variant.option_values.every((value, index) => value === selectedValues[index]))
  const soldOut = product.variants.length > 0 && product.variants.every((variant) => variant.stock_count === 0)
  const selectedInStock = !!selectedVariant && selectedVariant.stock_count > 0
  const productImages = images.filter((image) => !image.variant_id).sort((a, b) => a.sort_order - b.sort_order)
  const variantImages = images.filter((image) => image.variant_id && product.variants.some((variant) => variant.id === image.variant_id))
    .sort((a, b) => {
      const left = product.variants.find((variant) => variant.id === a.variant_id)!
      const right = product.variants.find((variant) => variant.id === b.variant_id)!
      return variantLabel(left).localeCompare(variantLabel(right), 'id')
    })
  const gallery: GalleryItem[] = [...productImages.map((image) => ({ url: imageUrl(image.path), caption: 'Foto produk', alt: product.name ?? 'Produk' })),
    ...(productImages.length === 0 && product.image_url ? [{ url: product.image_url.startsWith('http') ? product.image_url : imageUrl(product.image_url), caption: 'Foto produk', alt: product.name ?? 'Produk' }] : []),
    ...variantImages.map((image) => {
      const variant = product.variants.find((row) => row.id === image.variant_id)!
      const caption = variantLabel(variant)
      return { url: imageUrl(image.path), caption, alt: `${product.name ?? 'Produk'} ${caption}`, variantId: variant.id }
    })]
  const selectedImage = variantImages.find((image) => image.variant_id === selectedVariant?.id)
  const currentUrl = selectedImage ? imageUrl(selectedImage.path) : productImages[0] ? imageUrl(productImages[0].path) : product.image_url ? (product.image_url.startsWith('http') ? product.image_url : imageUrl(product.image_url)) : null
  const currentAlt = `${product.name ?? 'Produk'}${selectedVariant?.option_values.length ? ` ${selectedVariant.option_values.join(' · ')}` : ''}`
  const toggleClass = (selected: boolean) =>
    `min-h-9 min-w-9 rounded-greenroom-control border px-2.5 py-1.5 text-xs font-semibold ${selected
      ? 'border-greenroom-primary bg-greenroom-tint text-greenroom-ink'
      : 'border-greenroom-input-border bg-white text-greenroom-muted'}`

  return (
    <article className="grid grid-cols-[84px_minmax(0,1fr)] gap-3 rounded-greenroom-card border border-greenroom-border bg-white p-3 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-4 sm:p-4">
      <div className="space-y-2">
        <button type="button" disabled={!gallery.length} onClick={() => setGalleryOpen(true)} className="aspect-[4/5] w-full overflow-hidden rounded-greenroom-control bg-greenroom-tint text-xs text-greenroom-muted disabled:cursor-default" aria-label={`Lihat gambar ${product.name ?? 'produk'}`}>
          {currentUrl && failedUrl !== currentUrl ? <img key={currentUrl} src={currentUrl} alt={currentAlt} loading="lazy" onError={() => setFailedUrl(currentUrl)} className="h-full w-full object-contain" />
            : <span className="px-1">Gambar belum tersedia</span>}
        </button>
        {gallery.length > 0 && <button type="button" className="min-h-8 w-full rounded-greenroom-control border border-greenroom-input-border bg-white px-1 text-xs font-semibold text-greenroom-ink" onClick={() => setGalleryOpen(true)}>Foto ({gallery.length})</button>}
      </div>
      <div className="flex min-w-0 flex-col gap-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {product.category && <p className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-greenroom-primary sm:text-xs">{product.category}</p>}
            <h2 className="break-words text-base font-extrabold leading-snug text-greenroom-ink sm:text-lg">{product.name || 'Produk'}</h2>
          </div>
          {soldOut && <span className="shrink-0 rounded-full bg-greenroom-danger-bg px-2 py-1 text-xs font-semibold text-greenroom-danger">Habis</span>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {product.description && <ProductTextTooltip id="description" title="Keterangan Produk" content={product.description} open={openTextPanel === 'description'} onOpenChange={setOpenTextPanel} />}
          {product.terms && <ProductTextTooltip id="terms" title="Ketentuan Produk" content={product.terms} open={openTextPanel === 'terms'} onOpenChange={setOpenTextPanel} align="right" />}
        </div>
        {product.variation_axes.map((axis, index) => <div key={axis.name} role="group" aria-label={`${axis.name} ${product.name ?? 'produk'}`}>
          <p className="mb-1.5 text-xs font-semibold text-greenroom-ink sm:text-sm">{axis.name}</p>
          <div className="flex flex-wrap gap-1.5">{axis.options.map((option) => <button key={option} type="button"
            className={toggleClass(selectedValues[index] === option)} aria-pressed={selectedValues[index] === option}
            onClick={() => setSelectedValues((current) => current.map((value, position) => position === index ? option : value))}>{option}</button>)}</div>
        </div>)}
        <div className="mt-auto flex flex-wrap items-end justify-between gap-x-3 gap-y-2 border-t border-greenroom-border pt-2.5">
          <div className="min-w-0">
            <span className="block text-[10px] text-greenroom-muted sm:text-xs">Harga</span>
            <strong className="block text-base leading-tight text-greenroom-ink sm:text-lg">
              {selectedVariant?.price != null ? `Rp ${priceFormatter.format(selectedVariant.price)}` : 'Tanya admin untuk harga'}
            </strong>
            {selectedVariant?.stock_count != null && <p className="mt-1 text-[10px] text-greenroom-muted sm:text-xs">Stok variasi ini: {selectedVariant.stock_count}</p>}
          </div>
          {selectedInStock && selectedVariant?.price != null ?
            <button type="button" onClick={() => navigate(`/shop/beli/${selectedVariant.id}`)} className="inline-flex min-h-10 min-w-24 flex-1 items-center justify-center rounded-greenroom-control bg-greenroom-primary px-4 text-sm font-bold text-white hover:bg-greenroom-primary-hover sm:flex-none">Beli</button>
            : <button type="button" disabled className="min-h-10 min-w-24 flex-1 cursor-not-allowed rounded-greenroom-control bg-greenroom-bg px-4 text-sm font-bold text-greenroom-muted sm:flex-none">{selectedInStock ? 'Harga belum tersedia' : 'Habis'}</button>}
        </div>
      </div>
      {galleryOpen && <ShopGallery items={gallery} onClose={() => setGalleryOpen(false)} onSelect={(id) => {
        const variant = product.variants.find((row) => row.id === id)
        if (variant) setSelectedValues(variant.option_values)
        setGalleryOpen(false)
      }} />}
    </article>
  )
}

type ProductTextPanel = 'description' | 'terms'

function ProductTextTooltip({ id, title, content, open, onOpenChange, align = 'left' }: {
  id: ProductTextPanel
  title: string
  content: string
  open: boolean
  onOpenChange: (panel: ProductTextPanel | null) => void
  align?: 'left' | 'right'
}) {
  const holdTimer = useRef<number | null>(null)
  const held = useRef(false)
  const lastPointerType = useRef<string | null>(null)
  const tooltipId = `shop-product-${id}-tooltip`

  function startPress(event: PointerEvent<HTMLButtonElement>) {
    lastPointerType.current = event.pointerType
    if (event.pointerType !== 'touch') return
    held.current = false
    holdTimer.current = window.setTimeout(() => {
      held.current = true
      onOpenChange(id)
    }, 450)
  }

  function clearPress() {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current)
    holdTimer.current = null
  }

  return (
    <div className="relative min-w-0" onPointerEnter={(event) => { if (event.pointerType === 'mouse') onOpenChange(id) }} onPointerLeave={(event) => { if (event.pointerType === 'mouse') onOpenChange(null) }}>
      <button type="button" aria-expanded={open} aria-controls={open ? tooltipId : undefined} aria-describedby={open ? tooltipId : undefined}
        onPointerDown={startPress} onPointerUp={clearPress} onPointerCancel={clearPress}
        onClick={() => {
          if (held.current) { held.current = false; return }
          if (lastPointerType.current === 'touch') onOpenChange(open ? null : id)
        }}
        onFocus={() => onOpenChange(id)} onBlur={() => onOpenChange(null)}
        className={`flex min-h-9 w-full min-w-0 items-center rounded-greenroom-control border px-2.5 py-1.5 text-left text-xs font-bold ${open ? 'border-greenroom-primary bg-greenroom-tint text-greenroom-ink' : 'border-greenroom-border bg-white text-greenroom-ink'}`}>
        <span className="truncate">{title}</span>
      </button>
      {open && <div id={tooltipId} role="tooltip" className={`absolute top-full z-30 mt-2 max-h-[55vh] w-[min(90vw,22rem)] overflow-y-auto rounded-greenroom-card border border-greenroom-border bg-white p-3 text-left shadow-xl ${align === 'right' ? 'right-0' : 'left-0'}`}>
        <p className="mb-1.5 text-xs font-bold text-greenroom-ink">{title}</p>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-greenroom-muted">{content}</p>
      </div>}
    </div>
  )
}

function Catalog() {
  const { data: products, isPending, isError } = useQuery({
    queryKey: ['shop-products'],
    queryFn: fetchProducts
  })
  const images = useQuery({ queryKey: ['shop-images'], queryFn: () => fetchImages(products?.map((product) => product.id) ?? []), enabled: !!products })

  return (
    <main className="min-h-screen bg-greenroom-bg px-5 py-10 font-greenroom-sans text-greenroom-ink">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-extrabold">Pilih produk</h1>
          <Link to="/shop/akun" className="inline-flex min-h-11 items-center justify-center rounded-greenroom-control border border-greenroom-input-border bg-white px-4 font-bold text-greenroom-ink">Akun Anda</Link>
        </div>
        <p className="mt-2 mb-8 max-w-2xl text-greenroom-muted">Pilih variasi produk yang ingin dibeli.</p>
        {(isError || images.isError) && <p role="alert" className="text-greenroom-danger">Gagal memuat produk</p>}
        {isPending && (
          <div className="grid gap-4 lg:grid-cols-2" aria-label="Memuat produk">
            {[0, 1].map((item) => (
              <div key={item} className="h-56 animate-pulse rounded-greenroom-card bg-greenroom-border" />
            ))}
          </div>
        )}
        {products && (
          <div className="grid gap-4 lg:grid-cols-2">
            {products.map((product) => <ProductCard key={product.id} product={product} images={images.data?.filter((image) => image.product_id === product.id) ?? []} />)}
          </div>
        )}
      </div>
    </main>
  )
}

export default function ShopHome() {
  return (
    <QueryClientProvider client={queryClient}>
      <Catalog />
    </QueryClientProvider>
  )
}
