export default function AccountFilter({ value, onChange, placeholder = 'Cari di semua kolom' }: {
  value: string
  onChange: (search: string) => void
  placeholder?: string
}) {
  return <input aria-label="Cari di semua kolom" className="mt-2 min-h-10 w-full min-w-44 rounded border border-greenroom-input-border bg-white px-3 text-xs text-greenroom-ink placeholder:text-greenroom-muted"
    type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
}
