import { useState } from 'react'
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
    `min-h-11 min-w-11 rounded-greenroom-control border px-3 py-2 text-sm font-semibold ${selected
      ? 'border-greenroom-primary bg-greenroom-tint text-greenroom-ink'
      : 'border-greenroom-input-border bg-white text-greenroom-muted'}`

  return (
    <article className="flex flex-col gap-4 rounded-greenroom-card border border-greenroom-border bg-white p-4">
      <button type="button" disabled={!gallery.length} onClick={() => setGalleryOpen(true)} className="aspect-[4/5] w-full overflow-hidden rounded-greenroom-control bg-greenroom-tint text-greenroom-muted disabled:cursor-default" aria-label={`Lihat gambar ${product.name ?? 'produk'}`}>
        {currentUrl && failedUrl !== currentUrl ? <img key={currentUrl} src={currentUrl} alt={currentAlt} loading="lazy" onError={() => setFailedUrl(currentUrl)} className="h-full w-full object-contain" />
          : <span>Gambar belum tersedia</span>}
      </button>
      {gallery.length > 0 && <button type="button" className="min-h-11 self-start rounded-greenroom-control border border-greenroom-input-border bg-white px-3 font-bold text-greenroom-ink" onClick={() => setGalleryOpen(true)}>Lihat semua gambar ({gallery.length})</button>}
      <div className="flex items-start justify-between gap-3">
        <div>
          {product.category && <p className="mb-1 text-xs font-bold uppercase tracking-wide text-greenroom-primary">{product.category}</p>}
          <h2 className="text-lg font-extrabold text-greenroom-ink">{product.name || 'Produk'}</h2>
        </div>
        {soldOut && <span className="rounded-full bg-greenroom-danger-bg px-3 py-1 text-sm font-semibold text-greenroom-danger">Habis</span>}
      </div>
      <ProductTextDrawer title="Keterangan Produk" content={product.description} />
      <ProductTextDrawer title="Ketentuan Produk" content={product.terms} />
      {product.variation_axes.map((axis, index) => <div key={axis.name} role="group" aria-label={`${axis.name} ${product.name ?? 'produk'}`}>
        <p className="mb-2 text-sm font-semibold text-greenroom-ink">{axis.name}</p>
        <div className="flex flex-wrap gap-2">{axis.options.map((option) => <button key={option} type="button"
          className={toggleClass(selectedValues[index] === option)} aria-pressed={selectedValues[index] === option}
          onClick={() => setSelectedValues((current) => current.map((value, position) => position === index ? option : value))}>{option}</button>)}</div>
      </div>)}
      <div className="mt-auto flex items-baseline justify-between gap-2">
        <span className="text-sm text-greenroom-muted">Harga</span>
        <strong className="text-xl text-greenroom-ink">
          {selectedVariant?.price != null ? `Rp ${priceFormatter.format(selectedVariant.price)}` : 'Tanya admin untuk harga'}
        </strong>
      </div>
      {selectedVariant?.stock_count != null && <p className="text-sm text-greenroom-muted">Stok variasi ini: {selectedVariant.stock_count}</p>}
      {selectedInStock && selectedVariant?.price != null ?
        <button type="button" onClick={() => navigate(`/shop/beli/${selectedVariant.id}`)} className="inline-flex min-h-11 w-full items-center justify-center rounded-greenroom-control bg-greenroom-primary px-5 font-bold text-white hover:bg-greenroom-primary-hover">Beli</button>
        : <button type="button" disabled className="min-h-11 w-full cursor-not-allowed rounded-greenroom-control bg-greenroom-bg px-5 font-bold text-greenroom-muted">{selectedInStock ? 'Harga belum tersedia' : 'Habis'}</button>}
      {galleryOpen && <ShopGallery items={gallery} onClose={() => setGalleryOpen(false)} onSelect={(id) => {
        const variant = product.variants.find((row) => row.id === id)
        if (variant) setSelectedValues(variant.option_values)
        setGalleryOpen(false)
      }} />}
    </article>
  )
}

function ProductTextDrawer({ title, content }: { title: string; content: string | null }) {
  if (!content) return null
  return (
    <details className="rounded-greenroom-card border border-greenroom-border bg-white">
      <summary className="min-h-12 cursor-pointer px-4 py-3 font-bold text-greenroom-ink">
        {title}
      </summary>
      <div className="border-t border-greenroom-border px-4 py-3 text-sm leading-relaxed text-greenroom-muted">
        <p className="whitespace-pre-wrap">{content}</p>
      </div>
    </details>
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
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-label="Memuat produk">
            {[0, 1, 2].map((item) => (
              <div key={item} className="h-96 animate-pulse rounded-greenroom-card bg-greenroom-border" />
            ))}
          </div>
        )}
        {products && (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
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
