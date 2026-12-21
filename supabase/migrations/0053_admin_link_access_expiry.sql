begin;

-- The expiry entered when creating an admin pair applies to both URLs.
-- Backfill existing paired links so admin account/log views reflect that window.
update public.shop_orders o
set access_started_at = coalesce(o.access_started_at, o.created_at),
    access_expires_at = r.expires_at
from public.shop_otp_reissues r
where r.delivery_order_id = o.id and r.reusable and o.delivery_link
  and r.expires_at is not null;

create or replace function public.shop_admin_create_delivery_pair(
  p_account_id uuid, p_recipient_name text, p_otp_expires_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_delivery jsonb; v_token bytea := extensions.gen_random_bytes(32); v_id uuid;
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if not exists (select 1 from public.shop_accounts where id = p_account_id
    and is_active and nullif(totp_secret_enc, '') is not null) then
    raise exception 'account_not_eligible'; end if;
  if p_otp_expires_at is not null and
    (not isfinite(p_otp_expires_at) or p_otp_expires_at <= clock_timestamp()) then
    raise exception 'invalid_expiry'; end if;
  v_delivery := public.shop_admin_create_delivery_link(p_account_id, p_recipient_name);
  update public.shop_orders set access_started_at = case when p_otp_expires_at is null then access_started_at else created_at end,
    access_expires_at = p_otp_expires_at where id = (v_delivery->>'order_id')::uuid;
  insert into public.shop_otp_reissues(account_id, delivery_order_id, token_hash, reusable, expires_at)
  values (p_account_id, (v_delivery->>'order_id')::uuid,
    encode(extensions.digest(v_token, 'sha256'), 'hex'), true, p_otp_expires_at) returning id into v_id;
  insert into public.shop_audit_logs(order_id, actor, action, detail) values
    ((v_delivery->>'order_id')::uuid, 'admin', 'otp_reissue_link_created',
      jsonb_build_object('reissue_id', v_id, 'account_id', p_account_id,
        'admin_id', auth.uid(), 'paired', true, 'reusable', true, 'expires_at', p_otp_expires_at,
        'account_access_expires_at', p_otp_expires_at));
  return v_delivery || jsonb_build_object('otp_id', v_id, 'otp_token', encode(v_token, 'hex'));
end;
$$;

create or replace function public.shop_admin_update_reusable_otp(
  p_order_id uuid, p_expires_at timestamptz, p_cancel boolean
) returns void language plpgsql security definer set search_path = '' as $$
declare v public.shop_otp_reissues%rowtype;
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if not p_cancel and p_expires_at is not null and
    (not isfinite(p_expires_at) or p_expires_at <= clock_timestamp()) then
    raise exception 'invalid_expiry'; end if;
  select * into v from public.shop_otp_reissues
    where delivery_order_id = p_order_id and reusable for update;
  if not found or v.cancelled_at is not null then raise exception 'unavailable'; end if;
  if p_cancel then
    update public.shop_otp_reissues set cancelled_at = clock_timestamp() where id = v.id;
  else
    update public.shop_otp_reissues set expires_at = p_expires_at where id = v.id;
    update public.shop_orders set access_started_at = case when p_expires_at is null then access_started_at else coalesce(access_started_at, created_at) end,
      access_expires_at = p_expires_at where id = p_order_id and delivery_link;
  end if;
  insert into public.shop_audit_logs(order_id, actor, action, detail) values
    (p_order_id, 'admin', case when p_cancel then 'otp_reissue_link_cancelled' else 'otp_reissue_expiry_updated' end,
      jsonb_build_object('reissue_id', v.id, 'admin_id', auth.uid(),
        'previous_expires_at', v.expires_at, 'expires_at', case when p_cancel then v.expires_at else p_expires_at end,
        'account_access_expires_at', case when p_cancel then v.expires_at else p_expires_at end));
end;
$$;

create or replace function public.shop_delivery_status(p_order_id uuid, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.shop_orders%rowtype;
begin
  select * into v_order from public.shop_orders where id = p_order_id and token_hash = p_token_hash
    and delivery_link;
  if not found then return jsonb_build_object('state', 'invalid'); end if;
  if v_order.access_expires_at is not null and v_order.access_expires_at <= now() then
    return jsonb_build_object('state', 'expired'); end if;
  if v_order.delivery_cancelled_at is not null or v_order.status <> 'verified' or
    v_order.account_revoked_at is not null or v_order.credentials_viewed_at is not null then
    return jsonb_build_object('state', 'unavailable');
  end if;
  return jsonb_build_object('state', case when v_order.delivery_bound_at is null then 'ready' else 'bound' end);
end;
$$;

create or replace function public.shop_delivery_bind(p_order_id uuid, p_token_hash text,
  p_buyer_name text, p_buyer_phone text, p_buyer_device text, p_buyer_city text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.shop_orders%rowtype; v_phone text := nullif(btrim(p_buyer_phone), '');
  v_claim bytea := extensions.gen_random_bytes(32);
begin
  if nullif(btrim(p_buyer_name), '') is null or length(btrim(p_buyer_name)) > 100 or
    nullif(btrim(p_buyer_device), '') is null or length(btrim(p_buyer_device)) > 200 or
    nullif(btrim(p_buyer_city), '') is null or length(btrim(p_buyer_city)) > 100 then
    raise exception 'invalid_identity'; end if;
  if v_phone is not null then
    if v_phone ~ '^08[0-9]{7,11}$' then v_phone := '62' || substr(v_phone, 2); end if;
    if v_phone !~ '^62[0-9]{8,12}$' then raise exception 'invalid_phone'; end if;
  end if;
  select * into v_order from public.shop_orders where id = p_order_id and token_hash = p_token_hash
    and delivery_link for update;
  if not found then return jsonb_build_object('state', 'invalid'); end if;
  if v_order.access_expires_at is not null and v_order.access_expires_at <= now() then
    return jsonb_build_object('state', 'expired'); end if;
  if v_order.delivery_cancelled_at is not null or v_order.status <> 'verified' or
    v_order.account_revoked_at is not null or v_order.credentials_viewed_at is not null then
    return jsonb_build_object('state', 'unavailable'); end if;
  if v_order.delivery_bound_at is not null then return jsonb_build_object('state', 'bound'); end if;
  update public.shop_orders set buyer_name = btrim(p_buyer_name), buyer_phone = v_phone,
    buyer_device = btrim(p_buyer_device), buyer_city = btrim(p_buyer_city), delivery_bound_at = now(),
    delivery_claim_hash = encode(extensions.digest(v_claim, 'sha256'), 'hex') where id = p_order_id;
  insert into public.shop_audit_logs(order_id, actor, action)
    values (p_order_id, 'system', 'delivery_identity_bound');
  return jsonb_build_object('state', 'bound', 'claim', encode(v_claim, 'hex'));
end;
$$;

create or replace function public.shop_admin_page_delivery_links_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,order_code text,account_email text,created_at timestamptz,expires_at timestamptz,
  buyer_name text,credentials_viewed_at timestamptz,delivery_cancelled_at timestamptz,recipient_name text,
  link_duration text,access_started_at timestamptz,access_expires_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select o.id,o.order_code,a.email,o.created_at,o.access_expires_at,o.buyer_name,o.credentials_viewed_at,
    o.delivery_cancelled_at,o.recipient_name,
    case when o.duration_days_snapshot is not null then o.duration_days_snapshot::text || ' hari'
      else nullif(array_to_string(coalesce(o.option_values_snapshot,v.option_values),' · '),'') end,
    o.access_started_at,o.access_expires_at,count(*) over ()
  from public.shop_orders o left join public.shop_accounts a on a.id=o.account_id
    left join public.shop_variants v on v.id=o.variant_id
  where o.delivery_link and o.test_data_cleaned_at is null and (v_q is null or concat_ws(' ',o.order_code,a.email,
    o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,o.recipient_name,
    case when o.delivery_cancelled_at is not null then 'dibatalkan'
      when o.access_expires_at is not null and o.access_expires_at<=now() then 'kedaluwarsa'
      when o.credentials_viewed_at is not null then 'sudah dibuka'
      when o.buyer_name is not null then 'identitas terisi' else 'belum dipakai' end,
    to_char(o.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(o.access_expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    o.duration_days_snapshot::text,array_to_string(coalesce(o.option_values_snapshot,v.option_values),' '),
    to_char(o.access_started_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%')
  order by o.created_at desc,o.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;
revoke all on function public.shop_admin_page_delivery_links_filtered(int,int,jsonb) from public,anon,authenticated;
grant execute on function public.shop_admin_page_delivery_links_filtered(int,int,jsonb) to authenticated;

drop function public.shop_admin_otp_reissue_log_filtered(int,int,jsonb);
create function public.shop_admin_otp_reissue_log_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,account_email text,buyer_name text,buyer_phone text,buyer_device text,
  buyer_city text,taken_at timestamptz,access_started_at timestamptz,access_expires_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select r.id,a.email,r.buyer_name,r.buyer_phone,r.buyer_device,r.buyer_city,l.created_at,
    o.access_started_at,o.access_expires_at,count(*) over ()
  from public.shop_otp_reissues r join public.shop_audit_logs l
    on l.action='otp_reissue_code_delivered' and l.detail->>'reissue_id'=r.id::text
    left join public.shop_accounts a on a.id=r.account_id
    left join public.shop_orders o on o.id=r.delivery_order_id
  where v_q is null or concat_ws(' ',a.email,r.buyer_name,r.buyer_phone,r.buyer_device,r.buyer_city,
    l.action,l.detail::text,to_char(l.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS'),
    to_char(o.access_started_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(o.access_expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%'
  order by l.created_at desc,r.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;
revoke all on function public.shop_admin_otp_reissue_log_filtered(int,int,jsonb) from public,anon,authenticated;
grant execute on function public.shop_admin_otp_reissue_log_filtered(int,int,jsonb) to authenticated;

commit;
