# DECISIONS.md — locked decisions (override PRD where different)

## D25. Admin Shop account and delivery-link expiry (supersedes D20–D24 where different)
Admin Shop accounts are entered without product, variant, access duration, user count, or stock. Existing accounts and their historical product/variant links remain stored and appear in one account list. An active account may have multiple unviewed delivery links concurrently; creating a link does not reserve a slot. Each link still has its own 32-byte secret token stored only as a hash, binds recipient identity, reveals credentials at most once, and may be cancelled before reveal. The expiry entered when creating a paired account/OTP link applies to both links and is recorded as the account access window; an empty expiry means no calendar limit. An expired URL remains routable and shows an expired page, while the server blocks identity binding, credential reveal, and new TOTP delivery. Changing the paired expiry in admin updates both links. Cancelling the OTP Ulang link alone does not cancel the account link. Credentials already revealed or copied cannot be recalled. After reveal, the in-memory grant may be used to request the one available TOTP code while the access window remains active. Refreshing or closing the page loses the grant. The TOTP code itself remains valid only for its 30-second window. Feedback may be submitted while the grant remains in the open page. Encryption and immutable audit logging continue to apply.

## D24. Admin OTP reissue links (new exception to D20–D21)
Admin Shop adds an OTP Ulang menu. An admin may create a 30-day secret link only for an account with a configured TOTP secret and at least one delivery link whose credentials were viewed. This does not reserve stock or change the original access period. Only the token hash is stored; the link is shown to admin once and may be cancelled before code delivery. The recipient binds the same name, optional WhatsApp, device family/OS, and city identity as the delivery form; a separate session claim prevents another browser holding only the link from taking over. The server generates the next TOTP window and delivers at most one code per link. The link never reveals email, password, or TOTP secret. Code delivery and its server timestamp are recorded atomically in immutable audit logs; the Admin Log shows the bound identity, account, OTP ulang label, and WIB time. Admin can create another link for the same eligible account when needed.

## D20. Admin delivery links (supersedes public checkout and recovery decisions)
The public catalog and checkout routes are disabled. Admin selects an available account and creates a 32-byte secret link. The server reserves one use, stores only its token hash, and expires an unviewed link after 30 days. Admin can cancel an unviewed link; both actions are audited. The first identity submission binds name, WhatsApp number, device, and city and returns a separate claim kept in sessionStorage until reveal; another browser holding only the link cannot reveal the account. Credentials reveal consumes the link once. TOTP remains server-generated and audited, and requires an in-memory grant returned with the reveal; the grant expires after one hour. Closing or refreshing the page after reveal loses access. Existing historical orders retain their stored data.

## D21. Shop admin after public checkout retirement
The admin Shop navigation contains only Akun and Log. Akun shows the per-account usage and delivery-link counts; Log shows each delivered OTP with the bound buyer identity and the server audit timestamp. OTP delivery fails if its immutable audit row cannot be written. The former payment-proof Edge Functions are retired; account management, credential reveal, TOTP, and retention functions remain.

## D22. Delivery form and feedback
The delivery form requires name, device family and operating system, and city; WhatsApp is optional. Device choices are Komputer/Desktop (Windows, Mac, Linux) or HP (Android, iOS). Product terms are not shown on the delivery page. After finishing, the buyer may rate the experience or skip it. Ratings are keren, bagus, biasa aja, cukup, and kurang; cukup and kurang show an optional comment field. Feedback is accepted once with the in-memory delivery grant and stored in immutable audit logs. The rating page provides the configured admin WhatsApp contact.

## D23. Delivery and admin presentation
Device family and operating system are chosen with cards; operating system choices appear only after device family selection. Email and password have copy buttons inside their cards. The OTP waiting message says when the code will appear. The admin WhatsApp action is on the rating page. The admin account table omits reserved-slot usage and opens account actions in a compact dialog. A separate Penilaian page lists buyer name, account email, feedback timestamp, rating, and comment using an admin-only RPC.

## D1. Rejected orders and slots
Reject releases the slot (PRD A-05). The buyer button "Back to payment" calls `retry_payment(order_id, token)`, which atomically re-reserves a slot of the SAME variant, sets status back to `draft`, and restarts the 30-minute window. If no slot is left, show "Habis" and return to catalog.

## D2. Buyer status updates = polling, not Realtime
Buyers have no table access (RLS), so Realtime is not usable for them. The waiting page polls `get_order_status` every 3 seconds (meets the 3 s requirement). Admin panel uses Supabase Realtime.

## D3. What is RPC and what is an Edge Function
- Postgres RPC: `create_order`, `retry_payment`, `get_order_status`, `submit_payment`, `release_account`, admin verify/reject.
- Edge Functions (service role): `reveal_credentials`, `issue_next_totp`, `notify-admin`, `admin-reveal-secret`, `proof-signed-url`.
Reason: they need decryption keys and server clock logic that must not live in the browser.

## D4. Encryption
Application-level AES-256-GCM in Edge Functions. Key = Supabase secret `ACCOUNT_ENC_KEY`. Database stores ciphertext + nonce only. `accounts.password_enc` and `accounts.totp_secret_enc` are `bytea`/text ciphertext.

## D5. TOTP "next code" behavior (B-11)
Server computes the next 30 s window using SERVER time, waits until that window starts (max 30 s), returns `{code, expires_at}`. `totp_issued_at` is set once. If the HTTP response is lost, the SAME call with the same token may re-return the SAME code while that window has not expired; after expiry it never issues again. First successful call sets `access_started_at` and `access_expires_at`.

## D6. Credentials reveal (B-10)
Result page first shows a "Tampilkan akun" button. Only that click calls `reveal_credentials`, which sets `credentials_viewed_at` and refuses any later call. The "Saya sudah menyimpan" checkbox gates "Selesai".

## D7. Pricing and variant model
Price lives on `variants` (per product). Variant = account_type (sharing/private) x duration_days (1/3/7/14/30). Catalog UI therefore has TWO selectors per product (account type + duration), not one list. Sharing user-limit is described in product `terms` text only (not a field).

## D8. Late orders
`waiting_verification` never auto-expires. After 10 minutes since `paid_at`, show "Terlambat" (admin list + buyer page); buyer gets the Hubungi Admin button. Slot stays held.

## D9. Phone, codes
Phone: 9–13 digits, normalized to `62xxxxxxxxxx`. Order code format `GR-` + 5 chars from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`.

## UI gaps vs PRD (the prototype is NOT final — implement these)
Buyer: variant selectors (type + duration); "Habis" state with disabled Beli; waiting page "Terlambat" state after 10 min; rejected state shows admin reason; "Tampilkan akun" gate; "authenticator page is open" checkbox enabling "Ambil kode"; remove the "Kontrol prototype" box; real order code shown; recover via `/order/:code?t=token`.
Admin: login page; order code + time columns; "Terlambat" flag; 2-step confirm on Verifikasi; reject-reason input (required); proof opens via signed URL; pages for produk / akun / pembayaran / log; sound + title badge on new order.

## Still open (owner to decide before the stage that needs it)
- Refund form (money back vs replacement account) and claim window → needed by Stage 5 (product terms text).
- Data retention: superseded by D16 (90 days).

## D10. Variant-owned stock
Accounts belong to a variant and track max_uses (null = unlimited) / used_count.
Limited accounts precede unlimited backups; allocation uses strict FOR UPDATE ordering within the same variant.
Orders snapshot price at creation/retry; rejection or draft expiry releases the reserved slot exactly once in the status-transition transaction.

## D11. Shop admin account secrets
The admin account functions are `shop-admin-save-account` and `shop-admin-reveal-secret`. Encrypted values use `base64(nonce12 || ciphertext+tag)` with AES-256-GCM.

## D12. Buyer credentials and TOTP window
Buyer functions are `shop-reveal-credentials` and `shop-issue-totp`.
TOTP uses `start` / `code` actions so countdowns use server time.
Repeated `code` calls within the claimed window return the same code.
Order tokens persist in localStorage; credentials and codes are never stored client-side outside React state.

## D14. Proof flow and abuse limits
Proof recording atomically moves draft -> waiting_verification; D8 still applies: waiting never expires and requires a proof.
Create/retry share 6 committed calls/IP/10 min (unknown IP: 40); at most 4 active drafts/IP and 2/normalized phone; create allows 6 orders/phone/24 h.
Service-only shop_rate_check stores transactional counters (failed RPCs roll back increments); IP headers must be supplied by a trusted gateway, raw IPs are never stored.
TOTP uses shop_rate_check: 6 calls/order/minute, sleep <=31 s, one delivery audit/order/window; counters older than one day are purged daily.
Service-only shop_admin_save_account_tx commits encrypted account changes and their audit together, or rolls back both.

## D15. Daily phone cap and retention assumption
Create allows 10 orders per normalized phone in a rolling 24-hour window; this supersedes the six-order cap in D14. Per-IP and active-draft caps in D14 remain unchanged.
Assume 12 months of retention for shop data pending an implemented deletion/anonymization policy; this does not authorize automatic deletion yet.
Refund form and claim window remain pending the owner's decision.

## D16. Shop retention after 90 days
This supersedes D15's 12-month assumption: delete proofs for verified/rejected/expired orders, anonymize buyer name/phone/city, and keep order rows, prices, status, payment method, and dates.
Waiting-verification orders remain untouched. Nullable TOTP ciphertext may be cleared only for consumed private accounts whose orders are all old; password ciphertext stays because the applied column is NOT NULL.

## D32. Public catalog and generic product variations
This decision supersedes D7 for catalog presentation and overrides D20–D21 only for the public product catalog. Admin may publish products with up to two free-form option groups; each combination has its own optional price, display stock, and image. Products and combinations may omit all optional catalog values. Public Shop reads active catalog records. The checkout-disabled clause is superseded by D33. Admin product deletion uses the guarded RPC and preserves eligible historical order snapshots and immutable audit logs.

## D33. QRIS checkout and automatic catalog stock delivery
Public catalog purchases use the reactivated checkout flow: buyers submit identity/device details, reserve one available account linked to their selected catalog variation, see the active static QRIS image and exact saved variation price, and submit a payment declaration. Admin verifies or rejects each payment in Shop > Pesanan. Successful verification enables the existing secure one-time account reveal and TOTP flow. Each new catalog stock account is tied to one active variation, has one checkout use, and is managed from a separate Shop > Stok Akun tab. Only rows explicitly marked as checkout stock are available to the new catalog flow. Legacy linked accounts remain intact and visible in the existing Shop > Akun list, but are excluded from new checkout inventory. Existing immutable audit and encrypted-secret rules continue to apply.

## D34. Shop QRIS configuration
Shop > Metode Pembayaran manages the static QRIS image used by checkout. Only QRIS is offered to buyers. This Shop-specific configuration is separate from general admin settings. The QRIS image is public for display; payment verification remains an explicit admin action before account credentials are revealed.

## D35. Catalog stock account deletion
Adding catalog stock requires an explicit save action. Admin may permanently delete only accounts marked as new catalog checkout stock from Shop > Stok Akun. Deletion writes the existing immutable account deletion audit and revokes access on any linked orders; the UI must confirm this consequence before deletion. Legacy accounts remain protected from this action.

## D36. Checkout buyer identity form
Checkout collects buyer name/initial, optional WhatsApp, city, and device type plus operating system, matching the primary delivery-link identity form. WhatsApp is stored as entered after trimming, accepts any characters up to 100, and is not required. City, name, and device selection remain required.

## D38. Catalog account stock quotas
Each account in Shop > Stok Akun has a finite checkout stock quota (`max_uses`) and a used count. Admin can set the quota when adding an account, edit account metadata and encrypted credentials, and add quota to an existing account. Checkout reserves one use at a time; account quota cannot be reduced below its used count. Every edit and stock adjustment is recorded in immutable audit logs. This supersedes D33's one-use-per-account limit for catalog checkout stock; legacy accounts remain separate.

## D39. Shop test-data cleanup

Admin can temporarily enable Shop > Data Uji, explicitly mark an account as test data, review linked orders, active access, and proof files, then clean it up. Cleanup deletes the account credentials and proof files, revokes linked access, removes receipt/stock-link metadata and buyer credentials when the buyer has no other orders, and anonymizes linked order identities. Order rows are retained as hidden test archives, and immutable audit logs are never edited or deleted. Marking a test account disables it for new use; unmarking it does not reactivate it automatically.

## D39. Catalog stock totals and payment proof records
Public variation stock is calculated from the remaining quota of active checkout accounts attached to that variation; the old manually entered catalog stock count is no longer used. Legacy accounts are detached from catalog variations without deleting account rows, account secrets, orders, OTP history, or audit logs. Shop no longer shows a global refund/terms panel; each product's terms remain authoritative. A submitted QRIS proof creates one private, service-written `shop_payment_proofs` row per order with account/variant/order IDs, expected and buyer-declared amounts, method, proof path, timestamp, hashed IP, and buyer identity/device snapshot. Proof images remain private; admins use short-lived signed URLs. Proof files are deleted and identity snapshots anonymized on the existing 90-day retention schedule, while proof/payment metadata and order history remain.

## D40. Shop AI output activates buyer access
This supersedes D34 where automatic AI matching differs. Use AI readability only as an annotation. Never require a buyer to upload again solely because AI labels an image blurred, cropped, or unreadable. If AI extracts the payment fields, compare merchant, exact amount, success status, and transaction time with the order; matching fields activate access, while missing or mismatched fields go to admin review. Keep money status unreconciled for separate merchant-history reconciliation. If analysis fails or fields are missing, do not request a replacement upload automatically.

## D41. Shop receipt matching by amount
D41 supersedes D40 for automatic receipt matching. Once AI returns an extraction, only the parsed payment amount compared with the exact order price determines automatic access. Merchant, transaction date/time, transaction status, reference, and readability remain visible as AI notes for admin and do not block access. If the amount is missing or differs from the order price, keep access pending for admin review. While analysis is running, the buyer sees a centered loading indicator with the current processing step. Admin order review shows AI extraction notes separately from the backend amount-match result.
