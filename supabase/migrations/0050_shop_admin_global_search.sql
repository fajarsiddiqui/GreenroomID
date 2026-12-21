begin;

create or replace function public.shop_admin_page_accounts_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,variant_id uuid,email text,priority int,is_active boolean,created_at timestamptz,
  has_password boolean,has_totp boolean,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select a.id,a.variant_id,a.email,a.priority,a.is_active,a.created_at,
    a.password_enc <> '' and a.password_enc <> 'PLACEHOLDER',coalesce(a.totp_secret_enc <> '',false),count(*) over ()
  from public.shop_accounts a
  left join public.shop_variants v on v.id=a.variant_id
  left join public.shop_products p on p.id=v.product_id
  left join lateral (select count(*) as created,count(o.credentials_viewed_at) as opened from public.shop_orders o
    where o.account_id=a.id and o.delivery_link and o.test_data_cleaned_at is null) u on true
  where not a.is_test and (v_q is null or concat_ws(' ',a.email,p.name,p.category,array_to_string(v.option_values,' '),
      a.priority::text,case when a.is_active then 'aktif' else 'nonaktif' end,
      case when a.password_enc<>'' and a.password_enc<>'PLACEHOLDER' then 'sandi tersedia' else 'sandi tidak tersedia' end,
      case when coalesce(a.totp_secret_enc<>'',false) then 'authenticator tersedia' else 'authenticator tidak tersedia' end,
      u.created::text,u.opened::text,to_char(a.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%')
  order by a.priority,a.created_at,a.id
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_page_delivery_links_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,order_code text,account_email text,created_at timestamptz,expires_at timestamptz,
  buyer_name text,credentials_viewed_at timestamptz,delivery_cancelled_at timestamptz,recipient_name text,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select o.id,o.order_code,a.email,o.created_at,o.expires_at,o.buyer_name,o.credentials_viewed_at,
    o.delivery_cancelled_at,o.recipient_name,count(*) over ()
  from public.shop_orders o left join public.shop_accounts a on a.id=o.account_id
  where o.delivery_link and o.test_data_cleaned_at is null and (v_q is null or concat_ws(' ',o.order_code,a.email,
    o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,o.recipient_name,
    case when o.delivery_cancelled_at is not null then 'dibatalkan' when o.credentials_viewed_at is not null then 'sudah dibuka'
      when o.expires_at<=now() then 'kedaluwarsa' when o.buyer_name is not null then 'identitas terisi' else 'belum dipakai' end,
    to_char(o.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(o.expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%')
  order by o.created_at desc,o.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_page_otp_reissues_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,account_email text,created_at timestamptz,expires_at timestamptz,bound_at timestamptz,
  taken_at timestamptz,cancelled_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select r.id,a.email,r.created_at,r.expires_at,r.bound_at,r.taken_at,r.cancelled_at,count(*) over ()
  from public.shop_otp_reissues r left join public.shop_accounts a on a.id=r.account_id
  where v_q is null or concat_ws(' ',a.email,r.buyer_name,r.buyer_phone,r.buyer_device,r.buyer_city,
    case when r.taken_at is not null then 'diambil' when r.expires_at<=now() then 'kedaluwarsa'
      when r.cancelled_at is not null then 'dibatalkan' when r.bound_at is not null then 'identitas terisi' else 'belum dipakai' end,
    to_char(r.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(r.expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(r.taken_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%'
  order by r.created_at desc,r.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_totp_log_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,order_code text,account_email text,buyer_name text,buyer_phone text,
  buyer_device text,buyer_city text,taken_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select l.id,o.order_code,a.email,o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,l.created_at,count(*) over ()
  from public.shop_audit_logs l join public.shop_orders o on o.id=l.order_id
    left join public.shop_accounts a on a.id=o.account_id
  where l.action='totp_code_delivered' and o.test_data_cleaned_at is null and
    (v_q is null or concat_ws(' ',o.order_code,a.email,o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,
      l.actor,l.action,l.detail::text,to_char(l.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS')) ilike '%'||v_q||'%')
  order by l.created_at desc,l.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_otp_reissue_log_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,account_email text,buyer_name text,buyer_phone text,buyer_device text,
  buyer_city text,taken_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select r.id,a.email,r.buyer_name,r.buyer_phone,r.buyer_device,r.buyer_city,l.created_at,count(*) over ()
  from public.shop_otp_reissues r join public.shop_audit_logs l
    on l.action='otp_reissue_code_delivered' and l.detail->>'reissue_id'=r.id::text
    left join public.shop_accounts a on a.id=r.account_id
  where v_q is null or concat_ws(' ',a.email,r.buyer_name,r.buyer_phone,r.buyer_device,r.buyer_city,
    l.action,l.detail::text,to_char(l.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS')) ilike '%'||v_q||'%'
  order by l.created_at desc,r.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_list_feedback_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,buyer_name text,account_email text,submitted_at timestamptz,rating text,comment text,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select l.id,o.buyer_name,a.email,l.created_at,l.detail->>'rating',l.detail->>'comment',count(*) over ()
  from public.shop_audit_logs l join public.shop_orders o on o.id=l.order_id and o.delivery_link
    left join public.shop_accounts a on a.id=o.account_id
  where l.action='delivery_feedback_submitted' and o.test_data_cleaned_at is null and
    (v_q is null or concat_ws(' ',o.order_code,o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,
      a.email,l.detail->>'rating',l.detail->>'comment',l.detail::text,
      to_char(l.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS')) ilike '%'||v_q||'%')
  order by l.created_at desc,l.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_account_activity(p_limit integer default 10,p_offset integer default 0,p_search text default null)
returns table (order_id uuid,order_code text,account_email text,buyer_name text,buyer_phone text,buyer_device text,buyer_city text,
  opened_count bigint,first_opened_at timestamptz,last_opened_at timestamptz,otp_count bigint,last_otp_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_search,'')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query with activity as (
    select o.id as order_id,o.order_code,a.email as account_email,o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,
      coalesce(opens.opened_count,0)::bigint as opened_count,opens.first_opened_at,opens.last_opened_at,
      coalesce(otp.otp_count,0)::bigint as otp_count,otp.last_otp_at,o.created_at
    from public.shop_orders o left join public.shop_accounts a on a.id=o.account_id
    left join lateral (select count(*)::bigint as opened_count,min(l.created_at) as first_opened_at,max(l.created_at) as last_opened_at
      from public.shop_audit_logs l where l.order_id=o.id and l.action='buyer_account_opened') opens on true
    left join lateral (select count(*)::bigint as otp_count,max(l.created_at) as last_otp_at
      from public.shop_audit_logs l where l.order_id=o.id and l.action='totp_code_delivered') otp on true
    where o.buyer_id is not null and o.test_data_cleaned_at is null and (v_q is null or concat_ws(' ',o.order_code,a.email,
      o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,opens.opened_count::text,otp.otp_count::text,
      to_char(opens.first_opened_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS'),
      to_char(opens.last_opened_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS'),
      to_char(otp.last_otp_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS')) ilike '%'||v_q||'%')
  ) select activity.order_id,activity.order_code,activity.account_email,activity.buyer_name,activity.buyer_phone,
    activity.buyer_device,activity.buyer_city,activity.opened_count,activity.first_opened_at,activity.last_opened_at,
    activity.otp_count,activity.last_otp_at,count(*) over () from activity
  order by coalesce(activity.last_opened_at,activity.last_otp_at,activity.created_at) desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;

create or replace function public.shop_admin_list_test_cleanup_accounts(p_search text default null)
returns table (id uuid,email text,variant_id uuid,checkout_stock boolean,is_active boolean,is_test boolean,
  order_count bigint,active_access_count bigint,proof_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_search,'')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select a.id,a.email,a.variant_id,a.checkout_stock,a.is_active,a.is_test,
    coalesce(o.order_count,0),coalesce(o.active_access_count,0),coalesce(o.proof_count,0)
  from public.shop_accounts a left join public.shop_variants v on v.id=a.variant_id
    left join public.shop_products p on p.id=v.product_id
  left join lateral (select count(*)::bigint as order_count,
      count(*) filter(where x.access_status='active' and x.access_expires_at>now() and x.account_revoked_at is null)::bigint as active_access_count,
      count(distinct path)::bigint as proof_count
    from public.shop_orders x left join lateral (
      select x.proof_path as path where x.proof_path is not null
      union select sp.proof_path from public.shop_payment_proofs sp where sp.order_id=x.id and sp.proof_path is not null
      union select ra.proof_path from public.shop_receipt_assessments ra where ra.order_id=x.id and ra.proof_path is not null
    ) paths on true where x.account_id=a.id and x.test_data_cleaned_at is null) o on true
  where v_q is null or concat_ws(' ',a.email,p.name,p.category,array_to_string(v.option_values,' '),
    case when a.checkout_stock then 'stok katalog' else 'akun lama' end,case when a.is_test then 'data uji' else '' end,
    case when a.is_active then 'aktif' else 'nonaktif' end,o.order_count::text,o.active_access_count::text,o.proof_count::text) ilike '%'||v_q||'%'
  order by a.is_test desc,a.created_at desc,a.id;
end;
$$;

commit;
