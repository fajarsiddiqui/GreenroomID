import { lazy } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AdminGuard from './components/AdminGuard'

const ShopDelivery = lazy(() => import('./pages/ShopDelivery'))
const ShopOtpUlang = lazy(() => import('./pages/ShopOtpUlang'))
const ShopHome = lazy(() => import('./pages/ShopHome'))
const ShopOrder = lazy(() => import('./pages/ShopOrder'))
const ShopResult = lazy(() => import('./pages/ShopResult'))
const ShopProof = lazy(() => import('./pages/ShopProof'))
const ShopBuyerPortal = lazy(() => import('./pages/ShopBuyerPortal'))
const AdminKatalog = lazy(() => import('./pages/admin/AdminKatalog'))
const AdminAkun = lazy(() => import('./pages/admin/AdminAkun'))
const AdminLog = lazy(() => import('./pages/admin/AdminLog'))
const AdminPenilaian = lazy(() => import('./pages/admin/AdminPenilaian'))
const AdminOtpUlang = lazy(() => import('./pages/admin/AdminOtpUlang'))
const AdminKodeOtp = lazy(() => import('./pages/admin/AdminKodeOtp'))
const AdminPembayaran = lazy(() => import('./pages/admin/AdminPembayaran'))
const AdminStokAkun = lazy(() => import('./pages/admin/AdminStokAkun'))
const AdminPesanan = lazy(() => import('./pages/admin/AdminPesanan'))
const AdminDataUji = lazy(() => import('./pages/admin/AdminDataUji'))

export default function ShopRoutes() {
  return (
    <Routes>
      <Route index element={<ShopHome />} />
      <Route path="beli/:varianId" element={<ShopOrder />} />
      <Route path="order/:kode" element={<ShopResult />} />
      <Route path="order/:kode/bukti" element={<ShopProof />} />
      <Route path="akun" element={<ShopBuyerPortal />} />
      <Route path="akun/:orderId" element={<ShopBuyerPortal />} />
      <Route path="akses/:orderId" element={<ShopBuyerPortal accessLink />} />
      <Route path="ambil/:id" element={<ShopDelivery />} />
      <Route path="otp-ulang/:id" element={<ShopOtpUlang />} />
      <Route path="admin" element={<AdminGuard />}>
        <Route path="produk" element={<AdminKatalog />} />
        <Route path="stok-akun" element={<AdminStokAkun />} />
        <Route path="pesanan" element={<AdminPesanan />} />
        <Route path="metode-pembayaran" element={<AdminPembayaran />} />
        <Route path="akun" element={<AdminAkun />} />
        <Route path="data-uji" element={<AdminDataUji />} />
        <Route path="kode-otp" element={<AdminKodeOtp />} />
        <Route path="log" element={<AdminLog />} />
        <Route path="penilaian" element={<AdminPenilaian />} />
        <Route path="otp-ulang" element={<AdminOtpUlang />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
