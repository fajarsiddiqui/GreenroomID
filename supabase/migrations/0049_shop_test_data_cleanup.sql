begin;

alter table public.shop_accounts add column if not exists is_test boolean not null default false;
alter table public.shop_orders add column if not exists test_data_cleaned_at timestamptz;
create index if not exists shop_accounts_test_idx on public.shop_accounts(is_test) where is_test;
create index if not exists shop_orders_test_cleaned_idx on public.shop_orders(test_data_cleaned_at) where test_data_cleaned_at is not null;

create or replace function public.shop_admin_list_test_cleanup_accounts(p_search text default null)
returns table (
  id uuid, email text, variant_id uuid, checkout_stock boolean, is_active boolean, is_test boolean,
  order_count bigint, active_access_count bigint, proof_count bigint
) language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query
  select a.id, a.email, a.variant_id, a.checkout_stock, a.is_active, a.is_test,
    coalesce(o.order_count, 0), coalesce(o.active_access_count, 0), coalesce(o.proof_count, 0)
  from public.shop_accounts a
  left join lateral (
    select count(*)::bigint as order_count,
      count(*) filter (where x.access_status = 'active' and x.access_expires_at > now()
        and x.account_revoked_at is null)::bigint as active_access_count,
      count(distinct path)::bigint as proof_count
    from public.shop_orders x
    left join lateral (
      select x.proof_path as path where x.proof_path is not null
      union select p.proof_path from public.shop_payment_proofs p where p.order_id = x.id and p.proof_path is not null
      union select r.proof_path from public.shop_receipt_assessments r where r.order_id = x.id and r.proof_path is not null
    ) paths on true
    where x.account_id = a.id and x.test_data_cleaned_at is null
  ) o on true
  where (nullif(btrim(p_search), '') is null or a.email ilike '%' || btrim(p_search) || '%')
  order by a.is_test desc, a.created_at desc, a.id;
end;
$$;

create or replace function public.shop_admin_mark_test_account(p_account_id uuid, p_is_test boolean)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_account public.shop_accounts%rowtype; v_orders bigint;
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if p_account_id is null or p_is_test is null then raise exception 'invalid_input'; end if;
  select * into v_account from public.shop_accounts where id = p_account_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_account.is_test = p_is_test then raise exception 'not_changed'; end if;
  update public.shop_accounts set is_test = p_is_test,
    is_active = case when p_is_test then false else is_active end,
    is_available = case when p_is_test then false else is_available end
    where id = p_account_id;
  select count(*) into v_orders from public.shop_orders where account_id = p_account_id and test_data_cleaned_at is null;
  insert into public.shop_audit_logs(actor, action, detail)
    values ('admin', case when p_is_test then 'test_account_marked' else 'test_account_unmarked' end,
      jsonb_build_object('account_id', p_account_id, 'linked_orders', v_orders, 'admin_id', auth.uid()));
  return v_orders;
end;
$$;

create or replace function public.shop_admin_preview_test_account_cleanup(p_account_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_account public.shop_accounts%rowtype; v_result jsonb;
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  select * into v_account from public.shop_accounts where id = p_account_id and is_test for update;
  if not found then raise exception 'test_account_required'; end if;
  select jsonb_build_object(
    'account_id', v_account.id,
    'email', v_account.email,
    'orders', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'code', o.order_code) order by o.created_at)
      from public.shop_orders o where o.account_id = p_account_id and o.test_data_cleaned_at is null), '[]'::jsonb),
    'order_count', count(distinct o.id),
    'active_access_count', count(distinct o.id) filter (where o.access_status = 'active'
      and o.access_expires_at > now() and o.account_revoked_at is null),
    'proof_paths', coalesce((select jsonb_agg(distinct so.name) from storage.objects so
      where so.bucket_id = 'proofs' and exists (
        select 1 from public.shop_orders x where x.account_id = p_account_id
          and x.test_data_cleaned_at is null and so.name like x.id::text || '/%'
      )), '[]'::jsonb),
    'proof_count', (select count(distinct path) from (
      select x.proof_path as path from public.shop_orders x where x.account_id = p_account_id and x.test_data_cleaned_at is null
      union select p.proof_path from public.shop_payment_proofs p join public.shop_orders x on x.id = p.order_id
        where x.account_id = p_account_id and x.test_data_cleaned_at is null
      union select r.proof_path from public.shop_receipt_assessments r join public.shop_orders x on x.id = r.order_id
        where x.account_id = p_account_id and x.test_data_cleaned_at is null
    ) paths where path is not null)
  ) into v_result
  from public.shop_orders o
  where o.account_id = p_account_id and o.test_data_cleaned_at is null;
  if v_result is null then
    v_result := jsonb_build_object('account_id', v_account.id, 'email', v_account.email, 'orders', '[]'::jsonb,
      'order_count', 0, 'active_access_count', 0, 'proof_count', 0, 'proof_paths', '[]'::jsonb);
  end if;
  return v_result;
end;
$$;

create or replace function public.shop_admin_cleanup_test_account(p_account_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_account public.shop_accounts%rowtype;
  v_order_ids uuid[];
  v_buyer_ids uuid[];
  v_order_codes text[];
  v_orders bigint;
  v_active bigint;
  v_proofs bigint;
  v_now timestamptz := clock_timestamp();
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  select * into v_account from public.shop_accounts where id = p_account_id and is_test for update;
  if not found then raise exception 'test_account_required'; end if;

  select coalesce(array_agg(o.id), '{}'::uuid[]), coalesce(array_agg(o.buyer_id) filter (where o.buyer_id is not null), '{}'::uuid[]),
    coalesce(array_agg(o.order_code), '{}'::text[]), count(*)::bigint,
    count(*) filter (where o.access_status = 'active' and o.access_expires_at > v_now and o.account_revoked_at is null)::bigint
    into v_order_ids, v_buyer_ids, v_order_codes, v_orders, v_active
    from public.shop_orders o where o.account_id = p_account_id and o.test_data_cleaned_at is null;
  select count(distinct path)::bigint into v_proofs from (
    select o.proof_path as path from public.shop_orders o where o.id = any(v_order_ids)
    union select p.proof_path from public.shop_payment_proofs p where p.order_id = any(v_order_ids)
    union select r.proof_path from public.shop_receipt_assessments r where r.order_id = any(v_order_ids)
  ) paths where path is not null;

  delete from public.shop_otp_reissues where account_id = p_account_id or delivery_order_id = any(v_order_ids);
  delete from public.shop_order_access_links where order_id = any(v_order_ids);
  delete from public.shop_receipt_assessments where order_id = any(v_order_ids);
  delete from public.shop_payment_proofs where order_id = any(v_order_ids);
  update public.shop_orders set
    test_data_cleaned_at = v_now,
    account_id = null,
    account_revoked_at = coalesce(account_revoked_at, v_now),
    access_status = 'revoked',
    buyer_id = null,
    buyer_name = 'Data uji dihapus',
    buyer_phone = '620000000000',
    buyer_city = 'Data uji dihapus',
    buyer_device = 'Data uji dihapus',
    proof_path = null,
    admin_note = null
    where id = any(v_order_ids);
  delete from public.shop_buyers b where b.id = any(v_buyer_ids)
    and not exists (select 1 from public.shop_orders o where o.buyer_id = b.id);
  delete from public.shop_accounts where id = p_account_id;
  insert into public.shop_audit_logs(actor, action, detail)
    values ('admin', 'test_data_cleanup_completed', jsonb_build_object(
      'account_id', p_account_id, 'order_codes', to_jsonb(v_order_codes), 'orders_archived', v_orders,
      'active_access_revoked', v_active, 'proof_records_removed', v_proofs, 'admin_id', auth.uid()));
  return jsonb_build_object('orders_archived', v_orders, 'active_access_revoked', v_active,
    'proof_records_removed', v_proofs, 'account_email', v_account.email);
end;
$$;

revoke all on function public.shop_admin_list_test_cleanup_accounts(text),
  public.shop_admin_mark_test_account(uuid,boolean), public.shop_admin_preview_test_account_cleanup(uuid),
  public.shop_admin_cleanup_test_account(uuid) from public, anon, authenticated;
grant execute on function public.shop_admin_list_test_cleanup_accounts(text),
  public.shop_admin_mark_test_account(uuid,boolean), public.shop_admin_preview_test_account_cleanup(uuid),
  public.shop_admin_cleanup_test_account(uuid) to authenticated;

create or replace function public.shop_admin_list_catalog_stock_accounts()
returns table (id uuid, variant_id uuid, product_name text, option_values text[], email text,
  priority int, is_active boolean, created_at timestamptz, has_password boolean, has_totp boolean,
  max_uses int, used_count int)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select a.id, a.variant_id, p.name, coalesce(v.option_values, array[]::text[]),
    a.email, a.priority, a.is_active, a.created_at,
    a.password_enc <> '' and a.password_enc <> 'PLACEHOLDER', coalesce(a.totp_secret_enc <> '', false),
    a.max_uses, a.used_count
  from public.shop_accounts a join public.shop_variants v on v.id = a.variant_id
    join public.shop_products p on p.id = v.product_id
  where a.checkout_stock and not a.is_test order by a.priority, a.created_at, a.id;
end;
$$;

create or replace function public.shop_admin_page_accounts_filtered(p_limit int, p_offset int, p_filters jsonb)
returns table (id uuid, variant_id uuid, email text, priority int, is_active boolean,
  created_at timestamptz, has_password boolean, has_totp boolean, total_count bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select a.id, a.variant_id, a.email, a.priority, a.is_active, a.created_at,
    a.password_enc <> '' and a.password_enc <> 'PLACEHOLDER', coalesce(a.totp_secret_enc <> '', false), count(*) over ()
  from public.shop_accounts a
  left join (select o.account_id, count(*) as created, count(o.credentials_viewed_at) as opened
    from public.shop_orders o where o.delivery_link and o.test_data_cleaned_at is null group by o.account_id) u on u.account_id = a.id
  where not a.is_test
    and (coalesce(p_filters->>'email', '') = '' or lower(a.email) = lower(p_filters->>'email'))
    and (coalesce(p_filters->>'created', '') = '' or coalesce(u.created, 0)::text = p_filters->>'created')
    and (coalesce(p_filters->>'opened', '') = '' or coalesce(u.opened, 0)::text = p_filters->>'opened')
    and (coalesce(p_filters->>'status', '') = '' or (case when a.is_active then 'Aktif' else 'Nonaktif' end) = p_filters->>'status')
    and (coalesce(p_filters->>'password', '') = '' or (case when a.password_enc <> '' and a.password_enc <> 'PLACEHOLDER' then 'Tersedia' else 'Tidak tersedia' end) = p_filters->>'password')
    and (coalesce(p_filters->>'totp', '') = '' or (case when coalesce(a.totp_secret_enc <> '', false) then 'Tersedia' else 'Tidak tersedia' end) = p_filters->>'totp')
  order by a.priority, a.created_at, a.id
  limit least(greatest(coalesce(p_limit, 10), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

create or replace function public.shop_admin_account_activity(p_limit integer default 10, p_offset integer default 0, p_search text default null)
returns table (order_id uuid, order_code text, account_email text, buyer_name text, buyer_phone text,
  buyer_device text, buyer_city text, opened_count bigint, first_opened_at timestamptz,
  last_opened_at timestamptz, otp_count bigint, last_otp_at timestamptz, total_count bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query with activity as (
    select o.id as order_id, o.order_code, a.email as account_email, o.buyer_name, o.buyer_phone,
      o.buyer_device, o.buyer_city, coalesce(opens.opened_count, 0)::bigint as opened_count,
      opens.first_opened_at, opens.last_opened_at, coalesce(otp.otp_count, 0)::bigint as otp_count,
      otp.last_otp_at, o.created_at
    from public.shop_orders o left join public.shop_accounts a on a.id = o.account_id
    left join lateral (select count(*)::bigint as opened_count, min(l.created_at) as first_opened_at,
      max(l.created_at) as last_opened_at from public.shop_audit_logs l
      where l.order_id = o.id and l.action = 'buyer_account_opened') opens on true
    left join lateral (select count(*)::bigint as otp_count, max(l.created_at) as last_otp_at
      from public.shop_audit_logs l where l.order_id = o.id and l.action = 'totp_code_delivered') otp on true
    where o.buyer_id is not null and o.test_data_cleaned_at is null and
      (nullif(btrim(p_search), '') is null or o.order_code ilike '%' || btrim(p_search) || '%'
        or coalesce(a.email, '') ilike '%' || btrim(p_search) || '%'
        or coalesce(o.buyer_name, '') ilike '%' || btrim(p_search) || '%'
        or coalesce(o.buyer_phone, '') ilike '%' || btrim(p_search) || '%')
  )
  select activity.order_id, activity.order_code, activity.account_email, activity.buyer_name,
    activity.buyer_phone, activity.buyer_device, activity.buyer_city, activity.opened_count,
    activity.first_opened_at, activity.last_opened_at, activity.otp_count, activity.last_otp_at, count(*) over ()
  from activity order by coalesce(activity.last_opened_at, activity.last_otp_at, activity.created_at) desc
  limit least(greatest(coalesce(p_limit, 10), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

create or replace function public.shop_admin_totp_log_filtered(p_limit int, p_offset int, p_filters jsonb)
returns table (id uuid, order_code text, account_email text, buyer_name text, buyer_phone text,
  buyer_device text, buyer_city text, taken_at timestamptz, total_count bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select l.id, o.order_code, a.email, o.buyer_name, o.buyer_phone, o.buyer_device,
    o.buyer_city, l.created_at, count(*) over ()
  from public.shop_audit_logs l join public.shop_orders o on o.id = l.order_id
    left join public.shop_accounts a on a.id = o.account_id
  where l.action = 'totp_code_delivered' and o.test_data_cleaned_at is null
    and (coalesce(p_filters->>'date', '') = '' or (l.created_at at time zone 'Asia/Jakarta')::date::text >= p_filters->>'date')
    and (coalesce(p_filters->>'date_to', '') = '' or (l.created_at at time zone 'Asia/Jakarta')::date::text <= p_filters->>'date_to')
    and o.order_code ilike '%' || coalesce(p_filters->>'code', '') || '%'
    and (coalesce(p_filters->>'email', '') = '' or lower(coalesce(a.email, '')) = lower(p_filters->>'email'))
    and coalesce(o.buyer_name, '') ilike '%' || coalesce(p_filters->>'name', '') || '%'
    and coalesce(o.buyer_phone, '') ilike '%' || coalesce(p_filters->>'phone', '') || '%'
    and coalesce(o.buyer_device, '') ilike '%' || coalesce(p_filters->>'device', '') || '%'
    and coalesce(o.buyer_city, '') ilike '%' || coalesce(p_filters->>'city', '') || '%'
  order by l.created_at desc, l.id desc
  limit least(greatest(coalesce(p_limit, 10), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

create or replace function public.shop_admin_list_receipt_orders()
returns table (order_id uuid,order_code text,created_at timestamptz,buyer_name text,buyer_phone text,buyer_id uuid,
  buyer_city text,buyer_device text,paid_at timestamptz,method_name text,product_name text,option_values text[],price integer,
  status text,receipt_status text,money_status text,access_status text,access_expires_at timestamptz,proof_path text,
  extraction jsonb,receipt_reason text,model_id text,prompt_tokens integer,completion_tokens integer,billed_usd numeric,backend_notes text[])
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select o.id,o.order_code,o.created_at,o.buyer_name,o.buyer_phone,o.buyer_id,o.buyer_city,o.buyer_device,
    o.paid_at,o.method_name,p.name,coalesce(v.option_values,o.option_values_snapshot),o.price,o.status,o.receipt_status,o.money_status,
    case when o.access_status='active' and o.access_expires_at<=now() then 'expired' else o.access_status end,
    o.access_expires_at,o.proof_path,a.extraction,a.reason,a.model_id,a.prompt_tokens,a.completion_tokens,a.billed_usd,
    coalesce(a.backend_notes,'{}'::text[])
  from public.shop_orders o left join public.shop_variants v on v.id=o.variant_id
  left join public.shop_products p on p.id=v.product_id
  left join lateral (select x.* from public.shop_receipt_assessments x where x.order_id=o.id order by x.submitted_at desc limit 1) a on true
  where o.buyer_id is not null and o.test_data_cleaned_at is null order by o.created_at desc limit 500;
end;
$$;

create or replace function public.shop_admin_list_orders(p_status text)
returns table (order_id uuid, order_code text, buyer_name text, buyer_phone text, created_at timestamptz,
  paid_at timestamptz, status text, proof_path text, product_name text, account_type text, duration_days int,
  option_values text[], price int, buyer_city text, method_name text)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if p_status not in ('waiting_verification', 'verified', 'rejected') then raise exception 'invalid_status'; end if;
  return query select o.id,o.order_code,o.buyer_name,o.buyer_phone,o.created_at,o.paid_at,o.status,o.proof_path,
    coalesce(p.name,o.product_name_snapshot),coalesce(v.account_type,o.account_type_snapshot),
    coalesce(v.duration_days,o.duration_days_snapshot),coalesce(v.option_values,o.option_values_snapshot),o.price,o.buyer_city,o.method_name
  from public.shop_orders o left join public.shop_variants v on v.id=o.variant_id
  left join public.shop_products p on p.id=v.product_id
  where o.status=p_status and o.test_data_cleaned_at is null order by o.created_at desc;
end;
$$;

create or replace function public.shop_admin_list_feedback_filtered(p_limit int, p_offset int, p_filters jsonb)
returns table (id uuid, buyer_name text, account_email text, submitted_at timestamptz, rating text, comment text, total_count bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select l.id,o.buyer_name,a.email,l.created_at,l.detail->>'rating',l.detail->>'comment',count(*) over ()
  from public.shop_audit_logs l join public.shop_orders o on o.id=l.order_id and o.delivery_link
    left join public.shop_accounts a on a.id=o.account_id
  where l.action='delivery_feedback_submitted' and o.test_data_cleaned_at is null
    and coalesce(o.buyer_name,'') ilike '%'||coalesce(p_filters->>'name','')||'%'
    and (coalesce(p_filters->>'email','')='' or lower(coalesce(a.email,'Akun dihapus'))=lower(p_filters->>'email'))
    and (coalesce(p_filters->>'date','')='' or (l.created_at at time zone 'Asia/Jakarta')::date::text>=p_filters->>'date')
    and (coalesce(p_filters->>'date_to','')='' or (l.created_at at time zone 'Asia/Jakarta')::date::text<=p_filters->>'date_to')
    and (coalesce(p_filters->>'rating','')='' or l.detail->>'rating'=p_filters->>'rating')
    and coalesce(l.detail->>'comment','') ilike '%'||coalesce(p_filters->>'comment','')||'%'
  order by l.created_at desc,l.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_page_delivery_links_filtered(p_limit int, p_offset int, p_filters jsonb)
returns table (id uuid, order_code text, account_email text, created_at timestamptz, expires_at timestamptz,
  buyer_name text, credentials_viewed_at timestamptz, delivery_cancelled_at timestamptz, recipient_name text, total_count bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select o.id,o.order_code,a.email,o.created_at,o.expires_at,o.buyer_name,o.credentials_viewed_at,
    o.delivery_cancelled_at,o.recipient_name,count(*) over ()
  from public.shop_orders o left join public.shop_accounts a on a.id=o.account_id
  where o.delivery_link and o.test_data_cleaned_at is null
    and o.order_code ilike '%'||coalesce(p_filters->>'code','')||'%'
    and (coalesce(p_filters->>'email','')='' or lower(coalesce(a.email,'Akun dihapus'))=lower(p_filters->>'email'))
    and coalesce(o.recipient_name,'') ilike '%'||coalesce(p_filters->>'recipient','')||'%'
    and (coalesce(p_filters->>'date','')='' or (o.created_at at time zone 'Asia/Jakarta')::date::text>=p_filters->>'date')
    and (coalesce(p_filters->>'date_to','')='' or (o.created_at at time zone 'Asia/Jakarta')::date::text<=p_filters->>'date_to')
    and (coalesce(p_filters->>'status','')='' or case when o.delivery_cancelled_at is not null then 'Dibatalkan'
      when o.credentials_viewed_at is not null then 'Sudah dibuka' when o.expires_at<=now() then 'Kedaluwarsa'
      when o.buyer_name is not null then 'Identitas terisi' else 'Belum dipakai' end=p_filters->>'status')
  order by o.created_at desc,o.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

commit;
