begin;

-- Old account records and their orders stay intact; only their catalog links are removed.
update public.shop_accounts
set variant_id = null
where not checkout_stock and variant_id is not null;

-- Public stock is the remaining quantity across active checkout accounts for a variation.
drop function public.shop_variant_stock();
create function public.shop_variant_stock()
returns table(variant_id uuid, stock_available bigint)
language sql security definer set search_path = '' as $$
  select v.id, coalesce((
    select sum(greatest(a.max_uses - a.used_count, 0))
    from public.shop_accounts a
    where a.variant_id = v.id and a.checkout_stock and a.is_active
      and a.max_uses is not null
  ), 0)::bigint
  from public.shop_variants v
  join public.shop_products p on p.id = v.product_id
  where v.is_active and p.is_active;
$$;
revoke all on function public.shop_variant_stock() from public, anon, authenticated;
grant execute on function public.shop_variant_stock() to anon, authenticated;

create table public.shop_payment_proofs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.shop_orders(id) on delete cascade,
  account_id uuid,
  variant_id uuid,
  order_code text not null,
  expected_amount int not null check (expected_amount >= 0),
  declared_amount int not null check (declared_amount >= 0),
  currency text not null default 'IDR' check (currency = 'IDR'),
  payment_method_id uuid,
  payment_method_name text not null,
  proof_path text,
  buyer_name text,
  buyer_phone text,
  buyer_city text,
  buyer_device text,
  ip_hash text,
  submitted_at timestamptz not null,
  proof_deleted_at timestamptz,
  anonymized_at timestamptz
);
create index shop_payment_proofs_account_submitted_idx
  on public.shop_payment_proofs(account_id, submitted_at desc);
alter table public.shop_payment_proofs enable row level security;
revoke all on public.shop_payment_proofs from public, anon, authenticated;
grant all on public.shop_payment_proofs to service_role;

-- Preserve proof metadata for rows that already had a proof path before this table existed.
insert into public.shop_payment_proofs (
  order_id, account_id, variant_id, order_code, expected_amount, declared_amount,
  currency, payment_method_id, payment_method_name, proof_path,
  buyer_name, buyer_phone, buyer_city, buyer_device, ip_hash, submitted_at,
  proof_deleted_at, anonymized_at
)
select o.id, o.account_id, o.variant_id, o.order_code, o.price, o.price,
  'IDR', o.method_id, coalesce(o.method_name, 'QRIS'), o.proof_path,
  o.buyer_name, o.buyer_phone, o.buyer_city, o.buyer_device, o.ip_hash,
  coalesce(o.paid_at, o.updated_at, o.created_at), o.proof_deleted_at, o.anonymized_at
from public.shop_orders o
where o.proof_path is not null
on conflict (order_id) do nothing;

create or replace function public.shop_record_proof_upload(
  p_order_id uuid, p_token_hash text, p_proof_path text, p_method_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_order public.shop_orders%rowtype;
  v_method_name text;
  v_submitted_at timestamptz := now();
begin
  select o.* into v_order from public.shop_orders o
    where o.id = p_order_id and o.token_hash = p_token_hash for update;
  if not found then raise exception 'unauthorized'; end if;
  if v_order.status = 'expired' or (v_order.status = 'draft' and v_order.expires_at <= v_submitted_at) then
    raise exception 'order_expired';
  end if;
  if v_order.status <> 'draft' or v_order.proof_path is not null then raise exception 'invalid_status'; end if;
  select m.name into v_method_name from public.shop_payment_methods m
    where m.id = p_method_id and m.kind = 'qris' and m.is_active for share;
  if not found then raise exception 'invalid_method'; end if;
  if p_proof_path is null or p_proof_path not like p_order_id::text || '/%'
    or length(p_proof_path) <= length(p_order_id::text) + 1
    or position('..' in p_proof_path) > 0 then raise exception 'invalid_path'; end if;

  insert into public.shop_payment_proofs (
    order_id, account_id, variant_id, order_code, expected_amount, declared_amount,
    currency, payment_method_id, payment_method_name, proof_path,
    buyer_name, buyer_phone, buyer_city, buyer_device, ip_hash, submitted_at
  ) values (
    v_order.id, v_order.account_id, v_order.variant_id, v_order.order_code,
    v_order.price, v_order.price, 'IDR', p_method_id, v_method_name, p_proof_path,
    v_order.buyer_name, v_order.buyer_phone, v_order.buyer_city, v_order.buyer_device,
    v_order.ip_hash, v_submitted_at
  );
  update public.shop_orders set proof_path = p_proof_path, status = 'waiting_verification',
    paid_at = v_submitted_at, method_id = p_method_id, method_name = v_method_name where id = p_order_id;
  insert into public.shop_audit_logs(order_id, actor, action, detail)
    values (p_order_id, 'system', 'proof_uploaded', jsonb_build_object(
      'path', p_proof_path, 'method_name', v_method_name, 'expected_amount', v_order.price,
      'declared_amount', v_order.price, 'account_id', v_order.account_id));
end;
$$;
revoke all on function public.shop_record_proof_upload(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.shop_record_proof_upload(uuid, text, text, uuid) to service_role;

create or replace function public.shop_retention_anonymize()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_cutoff timestamptz := now() - interval '90 days';
  v_orders integer := 0;
  v_proofs integer := 0;
  v_totp_secrets integer := 0;
begin
  update public.shop_orders o set buyer_name = null, buyer_phone = null,
    buyer_city = null, anonymized_at = now()
  where o.status in ('verified', 'rejected', 'expired')
    and coalesce(o.verified_at, o.updated_at, o.created_at) < v_cutoff
    and o.anonymized_at is null;
  get diagnostics v_orders = row_count;

  update public.shop_payment_proofs pp set buyer_name = null, buyer_phone = null,
    buyer_city = null, anonymized_at = now()
  from public.shop_orders o
  where pp.order_id = o.id and pp.anonymized_at is null
    and o.status in ('verified', 'rejected', 'expired')
    and coalesce(o.verified_at, o.updated_at, o.created_at) < v_cutoff;
  get diagnostics v_proofs = row_count;

  update public.shop_accounts a set totp_secret_enc = null
  where a.totp_secret_enc is not null
    and a.max_uses is not null and a.used_count >= a.max_uses
    and exists (select 1 from public.shop_variants v
      where v.id = a.variant_id and v.account_type = 'private')
    and exists (select 1 from public.shop_orders o where o.account_id = a.id)
    and not exists (select 1 from public.shop_orders o where o.account_id = a.id
      and (o.status not in ('verified', 'rejected', 'expired')
        or coalesce(o.verified_at, o.updated_at, o.created_at) is null
        or coalesce(o.verified_at, o.updated_at, o.created_at) >= v_cutoff));
  get diagnostics v_totp_secrets = row_count;

  insert into public.shop_audit_logs(actor, action, detail)
  values ('system', 'retention_anonymized',
    jsonb_build_object('orders', v_orders, 'payment_proofs', v_proofs, 'totp_secrets', v_totp_secrets));
end;
$$;
revoke execute on function public.shop_retention_anonymize() from public, anon, authenticated;
grant execute on function public.shop_retention_anonymize() to service_role;

commit;
