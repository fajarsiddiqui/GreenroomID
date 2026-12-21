import { useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { supabase } from '../../../../supabase'
import ShopAdminShell from '../../components/ShopAdminShell'
import AccountFilter from '../../components/AccountFilter'

type OtpEntry = { id: string; order_code: string; account_email: string | null;
  buyer_name: string | null; buyer_phone: string | null; buyer_device: string | null;
  buyer_city: string | null; taken_at: string; link_duration: string | null; access_started_at: string | null;
  access_expires_at: string | null; total_count: number }
type ReissueEntry = { id: string; account_email: string | null; buyer_name: string | null;
  buyer_phone: string | null; buyer_device: string | null; buyer_city: string | null;
  taken_at: string; access_started_at: string | null; access_expires_at: string | null; total_count: number }
type ActivityEntry = { order_id: string; order_code: string; account_email: string | null;
  buyer_name: string | null; buyer_phone: string | null; buyer_device: string | null; buyer_city: string | null;
  opened_count: number; first_opened_at: string | null; last_opened_at: string | null;
  otp_count: number; last_otp_at: string | null; total_count: number }
const client = new QueryClient()
const pageSize = 10
const button = 'inline-flex min-h-11 items-center justify-center rounded-greenroom-control border border-greenroom-input-border bg-white px-4 font-bold text-greenroom-ink disabled:opacity-50'
const activeTabButton = 'inline-flex min-h-11 items-center justify-center rounded-greenroom-control border border-greenroom-primary bg-greenroom-primary px-4 font-bold text-white'
function Page() {
  const [activeTab, setActiveTab] = useState<'logs' | 'activity'>('logs')
  const [otpPage, setOtpPage] = useState(0)
  const [reissuePage, setReissuePage] = useState(0)
  const [activityPage, setActivityPage] = useState(0)
  const [activitySearch, setActivitySearch] = useState('')
  const [otpAccount, setOtpAccount] = useState('')
  const [reissueAccount, setReissueAccount] = useState('')
  const reissueLogs = useQuery({ queryKey: ['shop-admin-otp-reissue-log', reissuePage, reissueAccount], queryFn: async () => {
    const { data, error } = await supabase.rpc('shop_admin_otp_reissue_log_filtered', { p_limit: pageSize, p_offset: reissuePage * pageSize, p_filters: { q: reissueAccount } })
    if (error) throw error
    return (data ?? []) as ReissueEntry[]
  }, enabled: activeTab === 'logs' })
  const otpLogs = useQuery({ queryKey: ['shop-admin-totp-log', otpPage, otpAccount], queryFn: async () => {
    const { data, error } = await supabase.rpc('shop_admin_totp_log_filtered', { p_limit: pageSize, p_offset: otpPage * pageSize, p_filters: { q: otpAccount } })
    if (error) throw error
    return (data ?? []) as OtpEntry[]
  }, enabled: activeTab === 'logs' })
  const activityLogs = useQuery({ queryKey: ['shop-admin-account-activity', activityPage, activitySearch], queryFn: async () => {
    const { data, error } = await supabase.rpc('shop_admin_account_activity', {
      p_limit: pageSize, p_offset: activityPage * pageSize, p_search: activitySearch,
    })
    if (error) throw error
    return (data ?? []) as ActivityEntry[]
  }, enabled: activeTab === 'activity' })
  const time = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  const formatTime = (value: string | null) => value ? `${time.format(new Date(value))} WIB` : '—'
  const formatAccess = (entry: { link_duration?: string | null; access_started_at: string | null; access_expires_at: string | null }) => {
    const durationLabel = (milliseconds: number) => milliseconds >= 86400000
      ? `${Math.ceil(milliseconds / 86400000)} hari`
      : milliseconds >= 3600000 ? `${Math.ceil(milliseconds / 3600000)} jam` : `${Math.max(1, Math.ceil(milliseconds / 60000))} menit`
    const date = (value: Date) => `${new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).format(value)} WIB`
    if (!entry.access_started_at) return entry.access_expires_at ? `Kedaluwarsa ${date(new Date(entry.access_expires_at))}` : entry.link_duration ? `${entry.link_duration} · Belum dimulai` : 'Belum ada durasi tersimpan'
    const start = new Date(entry.access_started_at)
    const end = entry.access_expires_at ? new Date(entry.access_expires_at) : null
    const label = end ? durationLabel(end.getTime() - start.getTime()) : entry.link_duration ?? 'Akses'
    const range = `${date(start)} – ${end ? date(end) : 'Tanpa batas'}`
    if (!end) return `${label} · ${range} · Tidak kedaluwarsa`
    const remaining = end.getTime() - Date.now()
    if (remaining <= 0) return `${label} · ${range} · Kedaluwarsa`
    return `${label} · tersisa ${durationLabel(remaining)} · ${range}`
  }
  return <ShopAdminShell>
    <div className="space-y-6">
      <h1 className="text-3xl font-extrabold">Aktivitas Shop</h1>
      <div role="tablist" aria-label="Jenis log Shop" className="flex flex-wrap gap-2">
        <button role="tab" aria-selected={activeTab === 'logs'} type="button" className={activeTab === 'logs' ? activeTabButton : button} onClick={() => setActiveTab('logs')}>Log OTP</button>
        <button role="tab" aria-selected={activeTab === 'activity'} type="button" className={activeTab === 'activity' ? activeTabButton : button} onClick={() => setActiveTab('activity')}>Aktivitas akun</button>
      </div>

      {activeTab === 'activity' ? <section className="space-y-4">
        <div><h2 className="text-xl font-bold">Ringkasan aktivitas akun</h2><p className="mt-1 text-sm text-greenroom-muted">Pengambilan OTP dihitung dari kode yang berhasil dikirim. Riwayat waktu lengkap tersedia di tab Log OTP.</p></div>
        <input aria-label="Cari kode order, akun, nama, atau WhatsApp" className="min-h-11 w-full max-w-md rounded-xl border border-greenroom-input-border bg-white px-3 text-greenroom-ink" placeholder="Cari order, akun, nama, WhatsApp" value={activitySearch} onChange={(event) => { setActivityPage(0); setActivitySearch(event.target.value) }} />
        {activityLogs.isPending && <p role="status">Memuat aktivitas akun…</p>}
        {activityLogs.isError && <p role="alert" className="text-greenroom-danger">Gagal memuat aktivitas akun. <button type="button" className={button} onClick={() => void activityLogs.refetch()}>Coba lagi</button></p>}
        <div className="overflow-x-auto rounded-greenroom-card border border-greenroom-border bg-white"><table className="w-full min-w-[1000px] text-left text-sm">
          <thead className="bg-greenroom-tint text-greenroom-muted"><tr>{['Order / buyer', 'Akun', 'Pernah dibuka', 'Pengambilan OTP'].map((heading) => <th key={heading} className="p-4">{heading}</th>)}</tr></thead>
          <tbody>{activityLogs.data?.map((entry) => <tr key={entry.order_id} className="border-t border-greenroom-border align-top">
            <td className="p-4"><strong>{entry.order_code}</strong><p className="mt-1">{entry.buyer_name ?? '—'}</p><p className="text-xs text-greenroom-muted">{entry.buyer_phone ?? '—'} · {entry.buyer_device ?? '—'} · {entry.buyer_city ?? '—'}</p></td>
            <td className="p-4">{entry.account_email ?? 'Belum terhubung'}</td>
            <td className="p-4">{entry.opened_count > 0 ? <><strong>Ya · {entry.opened_count} kali</strong><p className="mt-1 text-xs text-greenroom-muted">Pertama: {formatTime(entry.first_opened_at)}</p><p className="text-xs text-greenroom-muted">Terakhir: {formatTime(entry.last_opened_at)}</p></> : 'Belum pernah dibuka'}</td>
            <td className="p-4">{entry.otp_count > 0 ? <><strong>{entry.otp_count} kali</strong><p className="mt-1 text-xs text-greenroom-muted">Terakhir: {formatTime(entry.last_otp_at)}</p></> : 'Belum ada pengambilan OTP'}</td>
          </tr>)}</tbody>
        </table>{!activityLogs.isPending && activityLogs.data?.length === 0 && <p className="p-4 text-greenroom-muted">Tidak ada aktivitas akun yang sesuai.</p>}</div>
        <div className="flex items-center gap-3"><button type="button" className={button} disabled={activityPage === 0 || activityLogs.isPending} onClick={() => setActivityPage(activityPage - 1)}>Sebelumnya</button>
          <span className="text-greenroom-muted">Halaman {activityPage + 1} · Total {activityLogs.data?.[0]?.total_count ?? 0}</span>
          <button type="button" className={button} disabled={activityLogs.isPending || (activityPage + 1) * pageSize >= (activityLogs.data?.[0]?.total_count ?? 0)} onClick={() => setActivityPage(activityPage + 1)}>Selanjutnya</button></div>
      </section> : <>
        <section className="space-y-4">
          <h2 className="text-xl font-bold">Log pengambilan OTP</h2>
          {otpLogs.isPending && <p role="status">Memuat log OTP…</p>}
          {otpLogs.isError && <p role="alert" className="text-greenroom-danger">Gagal memuat log OTP. <button type="button" className={button} onClick={() => void otpLogs.refetch()}>Coba lagi</button></p>}
          <div className="mb-3"><AccountFilter value={otpAccount} onChange={(value) => { setOtpPage(0); setOtpAccount(value) }} /></div><div className="overflow-x-auto rounded-greenroom-card border border-greenroom-border bg-white"><table className="w-full min-w-[1150px] text-left text-sm">
            <thead className="bg-greenroom-tint text-greenroom-muted"><tr>{['Waktu pengambilan (WIB)', 'Kode', 'Akun', 'Nama', 'WhatsApp', 'Perangkat', 'Kota/kabupaten', 'Masa aktif / sisa waktu'].map((heading) => <th key={heading} className="p-4">{heading}</th>)}</tr></thead>
            <tbody>{otpLogs.data?.map((entry) => <tr key={entry.id} className="border-t border-greenroom-border"><td className="whitespace-nowrap p-4" title={entry.taken_at}>{time.format(new Date(entry.taken_at))} WIB</td>
              <td className="p-4">{entry.order_code}</td><td className="p-4">{entry.account_email ?? '—'}</td><td className="p-4">{entry.buyer_name ?? '—'}</td><td className="p-4">{entry.buyer_phone ?? '—'}</td><td className="p-4">{entry.buyer_device ?? '—'}</td><td className="p-4">{entry.buyer_city ?? '—'}</td><td className="min-w-64 p-4">{formatAccess(entry)}</td></tr>)}</tbody>
          </table>{otpLogs.data?.length === 0 && <p className="p-4 text-greenroom-muted">Tidak ada log OTP sesuai filter.</p>}</div>
          <div className="flex items-center gap-3"><button type="button" className={button} disabled={otpPage === 0 || otpLogs.isPending} onClick={() => setOtpPage(otpPage - 1)}>Sebelumnya</button>
            <span className="text-greenroom-muted">Halaman {otpPage + 1} · Total {otpLogs.data?.[0]?.total_count ?? 0}</span>
            <button type="button" className={button} disabled={otpLogs.isPending || (otpPage + 1) * pageSize >= (otpLogs.data?.[0]?.total_count ?? 0)} onClick={() => setOtpPage(otpPage + 1)}>Selanjutnya</button></div>
        </section>
        <section className="mt-10 space-y-4">
          <h2 className="text-xl font-bold">Pengambilan OTP ulang</h2>
          {reissueLogs.isPending && <p role="status">Memuat log OTP ulang…</p>}
          {reissueLogs.isError && <p role="alert" className="text-greenroom-danger">Gagal memuat log OTP ulang. <button type="button" className={button} onClick={() => void reissueLogs.refetch()}>Coba lagi</button></p>}
          <div className="mb-3"><AccountFilter value={reissueAccount} onChange={(value) => { setReissuePage(0); setReissueAccount(value) }} /></div><div className="overflow-x-auto rounded-greenroom-card border border-greenroom-border bg-white"><table className="w-full min-w-[1150px] text-left text-sm">
            <thead className="bg-greenroom-tint text-greenroom-muted"><tr>{['Waktu pengambilan (WIB)', 'Jenis', 'Akun', 'Nama', 'WhatsApp', 'Perangkat', 'Kota/kabupaten', 'Masa aktif akses'].map((heading) => <th key={heading} className="p-4">{heading}</th>)}</tr></thead>
            <tbody>{reissueLogs.data?.map((entry) => <tr key={entry.id} className="border-t border-greenroom-border"><td className="whitespace-nowrap p-4" title={entry.taken_at}>{time.format(new Date(entry.taken_at))} WIB</td>
              <td className="p-4">OTP ulang</td><td className="p-4">{entry.account_email ?? 'Akun dihapus'}</td><td className="p-4">{entry.buyer_name ?? '—'}</td><td className="p-4">{entry.buyer_phone ?? '—'}</td><td className="p-4">{entry.buyer_device ?? '—'}</td><td className="p-4">{entry.buyer_city ?? '—'}</td><td className="min-w-64 p-4">{formatAccess(entry)}</td></tr>)}</tbody>
          </table>{reissueLogs.data?.length === 0 && <p className="p-4 text-greenroom-muted">Tidak ada log OTP ulang sesuai filter.</p>}</div>
          <div className="flex items-center gap-3"><button type="button" className={button} disabled={reissuePage === 0 || reissueLogs.isPending} onClick={() => setReissuePage(reissuePage - 1)}>Sebelumnya</button>
            <span className="text-greenroom-muted">Halaman {reissuePage + 1} · Total {reissueLogs.data?.[0]?.total_count ?? 0}</span>
            <button type="button" className={button} disabled={reissueLogs.isPending || (reissuePage + 1) * pageSize >= (reissueLogs.data?.[0]?.total_count ?? 0)} onClick={() => setReissuePage(reissuePage + 1)}>Selanjutnya</button></div>
        </section>
      </>}
    </div>
  </ShopAdminShell>
}
export default function AdminLog() { return <QueryClientProvider client={client}><Page /></QueryClientProvider> }
