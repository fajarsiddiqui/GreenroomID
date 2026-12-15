import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'

type Candidate = {
  id: string; email: string; variant_id: string | null; checkout_stock: boolean; is_active: boolean; is_test: boolean
  order_count: number; active_access_count: number; proof_count: number
}

const button = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-greenroom-input-border bg-white px-4 font-bold text-greenroom-ink disabled:opacity-50'
const dangerButton = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-red-700 bg-red-700 px-4 font-bold text-white hover:bg-red-800 disabled:opacity-50'
const modeButton = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-emerald-700 bg-emerald-700 px-4 font-bold text-white hover:bg-emerald-800'
const input = 'min-h-11 w-full rounded-xl border border-greenroom-input-border bg-white px-3 text-greenroom-ink'
const number = (value: number) => new Intl.NumberFormat('id-ID').format(value)

export default function AdminDataUji() {
  const [enabled, setEnabled] = useState(false)
  const [search, setSearch] = useState('')
  const [accounts, setAccounts] = useState<Candidate[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    const { data, error: rpcError } = await supabase.rpc('shop_admin_list_test_cleanup_accounts', { p_search: search.trim() || null })
    setLoading(false)
    if (rpcError) { setError('Gagal memuat daftar akun. Muat ulang halaman atau hubungi admin teknis.'); return }
    setAccounts((data ?? []) as Candidate[])
  }, [search])

  useEffect(() => { void load() }, [load])

  async function mark(account: Candidate, next: boolean) {
    const action = next ? 'Tandai sebagai data uji' : 'Batalkan tanda data uji'
    const warning = next
      ? `Tandai ${account.email} sebagai akun uji? Akun akan dinonaktifkan agar tidak dipakai untuk order baru. ${number(account.order_count)} order terkait akan ikut masuk cakupan pembersihan setelah kamu meninjau ulang.`
      : `Batalkan tanda data uji untuk ${account.email}? Akun tetap nonaktif; statusnya bisa diaktifkan kembali dari menu akun.`
    if (!window.confirm(warning)) return
    setBusyId(account.id); setError(''); setSuccess('')
    const { data, error: rpcError } = await supabase.rpc('shop_admin_mark_test_account', { p_account_id: account.id, p_is_test: next })
    setBusyId('')
    if (rpcError) { setError('Tanda data uji gagal disimpan. Coba muat ulang.'); return }
    setSuccess(next ? `Akun ditandai sebagai data uji. Order terkait: ${number(Number(data ?? 0))}.` : 'Tanda data uji dibatalkan. Akun tetap nonaktif.')
    await load()
  }

  async function cleanup(account: Candidate) {
    setBusyId(account.id); setError(''); setSuccess('')
    const { data: preview, error: previewError } = await supabase.rpc('shop_admin_preview_test_account_cleanup', { p_account_id: account.id })
    if (previewError || !preview) {
      setBusyId(''); setError('Tidak bisa memuat ringkasan dampak. Tidak ada data yang dihapus.'); return
    }
    const codes = (Array.isArray(preview.orders) ? preview.orders : [])
      .map((order: { code?: unknown }) => typeof order.code === 'string' ? order.code : '')
      .filter(Boolean)
    const codesSummary = codes.length ? `\nOrder: ${codes.slice(0, 12).join(', ')}${codes.length > 12 ? ', …' : ''}` : ''
    const confirmed = window.confirm(
      `Bersihkan data uji untuk ${account.email}?\n\n` +
      `Order diarsipkan dan dianonimkan: ${number(Number(preview.order_count ?? 0))}${codesSummary}\n` +
      `Akses aktif yang dicabut: ${number(Number(preview.active_access_count ?? 0))}\n` +
      `Bukti/file yang dihapus: ${number(Number(preview.proof_count ?? 0))}\n\n` +
      'Akun dan password buyer yang tidak dipakai order lain akan dihapus. Log audit tidak dihapus; order uji akan disembunyikan dari daftar operasional. Lanjutkan?'
    )
    if (!confirmed) { setBusyId(''); return }
    const { data, error: functionError } = await supabase.functions.invoke('shop-admin-clean-test-account', { body: { account_id: account.id } })
    setBusyId('')
    if (functionError) {
      const response = (functionError as { context?: Response }).context
      let code = ''
      if (response instanceof Response) { try { code = ((await response.json()) as { error?: string }).error ?? '' } catch { /* no response body */ } }
      setError(code === 'proof_delete_failed'
        ? 'File bukti belum bisa dihapus. Data akun belum dibersihkan; coba lagi.'
        : 'Pembersihan gagal. Data akun belum selesai dibersihkan; muat ulang dan coba lagi.')
      return
    }
    setSuccess(`Pembersihan selesai. ${number(Number(data?.orders_archived ?? 0))} order diarsipkan, ${number(Number(data?.active_access_revoked ?? 0))} akses dicabut, dan ${number(Number(data?.storage_objects_removed ?? 0))} file dihapus.`)
    await load()
  }

  const visibleAccounts = enabled ? accounts : accounts.filter((account) => account.is_test)

  return <ShopAdminShell>
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div><h1 className="text-3xl font-extrabold">Pembersihan data uji</h1>
        <p className="mt-2 max-w-3xl text-greenroom-muted">Tandai akun pengujian dulu. Sebelum dibersihkan, kamu akan melihat jumlah order, akses aktif, dan bukti yang terdampak.</p></div>
      <button type="button" className={enabled ? dangerButton : modeButton} onClick={() => { setEnabled(!enabled); setSuccess(''); setError('') }}>
        {enabled ? 'Matikan mode bersih-bersih' : 'Aktifkan mode bersih-bersih'}
      </button>
    </header>

    <section className="mb-5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
      <strong>Log audit tetap disimpan.</strong> Saat pembersihan, akses terkait dicabut, kredensial akun dihapus, buyer yang tidak punya order lain dihapus, dan data pembeli pada order uji dianonimkan. Riwayat order disimpan sebagai arsip dan disembunyikan dari daftar operasional.
    </section>

    {error && <p role="alert" className="mb-4 rounded-xl border border-red-300 bg-red-50 p-3 text-red-800">{error}</p>}
    {success && <p role="status" className="mb-4 rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-emerald-900">{success}</p>}

    <div className="mb-4 flex flex-wrap items-end gap-3">
      <label className="min-w-[240px] flex-1 text-sm font-bold">Cari email akun
        <input className={`${input} mt-1`} value={search} onChange={(event) => setSearch(event.target.value)} maxLength={120} placeholder="Ketik email akun" />
      </label>
      <button type="button" className={button} onClick={() => void load()} disabled={loading}>Muat ulang</button>
    </div>

    {!enabled && <p className="mb-3 text-sm text-greenroom-muted">Mode nonaktif. Daftar di bawah hanya menampilkan akun yang sudah ditandai sebagai data uji.</p>}
    <div className="overflow-x-auto rounded-2xl border border-greenroom-border bg-white">
      <table className="w-full min-w-[850px] text-left text-sm">
        <thead className="bg-greenroom-tint text-greenroom-muted"><tr>
          {['Akun', 'Jenis stok', 'Status', 'Order terkait', 'Akses aktif', 'Bukti', 'Aksi'].map((heading) => <th key={heading} className="p-3">{heading}</th>)}
        </tr></thead>
        <tbody>{visibleAccounts.map((account) => <tr key={account.id} className="border-t border-greenroom-border align-top">
          <td className="break-all p-3 font-semibold">{account.email}</td>
          <td className="p-3">{account.checkout_stock ? 'Stok katalog' : 'Akun lama'}</td>
          <td className="p-3">{account.is_test ? 'Data uji' : account.is_active ? 'Aktif' : 'Nonaktif'}</td>
          <td className="p-3">{number(Number(account.order_count))}</td>
          <td className="p-3">{number(Number(account.active_access_count))}</td>
          <td className="p-3">{number(Number(account.proof_count))}</td>
          <td className="p-3"><div className="flex flex-wrap gap-2">
            {!account.is_test
              ? <button type="button" className={button} disabled={!enabled || !!busyId} onClick={() => void mark(account, true)}>Tandai data uji</button>
              : <>
                <button type="button" className={button} disabled={!enabled || !!busyId} onClick={() => void mark(account, false)}>Batalkan tanda</button>
                <button type="button" className={dangerButton} disabled={!enabled || !!busyId} onClick={() => void cleanup(account)}>{busyId === account.id ? 'Memproses…' : 'Tinjau & bersihkan'}</button>
              </>}
          </div></td>
        </tr>)}</tbody>
      </table>
      {loading && <p role="status" className="p-4 text-greenroom-muted">Memuat akun…</p>}
      {!loading && visibleAccounts.length === 0 && <p className="p-4 text-greenroom-muted">{enabled ? 'Tidak ada akun yang cocok dengan pencarian.' : 'Belum ada akun ditandai sebagai data uji.'}</p>}
    </div>
  </ShopAdminShell>
}
