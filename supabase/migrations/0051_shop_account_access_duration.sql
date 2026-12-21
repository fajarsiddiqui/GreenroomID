begin;

drop function public.shop_admin_page_accounts_filtered(int,int,jsonb);
create function public.shop_admin_page_accounts_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,variant_id uuid,email text,priority int,is_active boolean,created_at timestamptz,
  has_password boolean,has_totp boolean,latest_link_duration text,access_started_at timestamptz,
  access_expires_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select a.id,a.variant_id,a.email,a.priority,a.is_active,a.created_at,
    a.password_enc <> '' and a.password_enc <> 'PLACEHOLDER',coalesce(a.totp_secret_enc <> '',false),
    latest.link_duration,latest.access_started_at,latest.access_expires_at,count(*) over ()
  from public.shop_accounts a
  left join public.shop_variants v on v.id=a.variant_id
  left join public.shop_products p on p.id=v.product_id
  left join lateral (select count(*) as created,count(o.credentials_viewed_at) as opened from public.shop_orders o
    where o.account_id=a.id and o.delivery_link and o.test_data_cleaned_at is null) u on true
  left join lateral (select case when o.duration_days_snapshot is not null then o.duration_days_snapshot::text || ' hari'
      else nullif(array_to_string(o.option_values_snapshot,' · '),'') end as link_duration,
      o.access_started_at,o.access_expires_at from public.shop_orders o
    where o.account_id=a.id and o.delivery_link and o.test_data_cleaned_at is null
    order by coalesce(o.access_started_at,o.credentials_viewed_at,o.created_at) desc,o.id desc limit 1) latest on true
  where not a.is_test and (v_q is null or concat_ws(' ',a.email,p.name,p.category,array_to_string(v.option_values,' '),
      a.priority::text,case when a.is_active then 'aktif' else 'nonaktif' end,latest.link_duration,
      to_char(latest.access_started_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
      to_char(latest.access_expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),u.created::text,u.opened::text,
      to_char(a.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%')
  order by a.priority,a.created_at,a.id
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;
revoke all on function public.shop_admin_page_accounts_filtered(int,int,jsonb) from public,anon,authenticated;
grant execute on function public.shop_admin_page_accounts_filtered(int,int,jsonb) to authenticated;

drop function public.shop_admin_totp_log_filtered(int,int,jsonb);
create function public.shop_admin_totp_log_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,order_code text,account_email text,buyer_name text,buyer_phone text,buyer_device text,
  buyer_city text,taken_at timestamptz,link_duration text,access_started_at timestamptz,
  access_expires_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select l.id,o.order_code,a.email,o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,l.created_at,
    case when o.duration_days_snapshot is not null then o.duration_days_snapshot::text || ' hari'
      else nullif(array_to_string(o.option_values_snapshot,' · '),'') end,
    o.access_started_at,o.access_expires_at,count(*) over ()
  from public.shop_audit_logs l join public.shop_orders o on o.id=l.order_id
    left join public.shop_accounts a on a.id=o.account_id
  where l.action='totp_code_delivered' and o.test_data_cleaned_at is null and
    (v_q is null or concat_ws(' ',o.order_code,a.email,o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,
      l.actor,l.action,l.detail::text,to_char(l.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI:SS'),
      o.duration_days_snapshot::text,array_to_string(o.option_values_snapshot,' '),
      to_char(o.access_started_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
      to_char(o.access_expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%')
  order by l.created_at desc,l.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;
revoke all on function public.shop_admin_totp_log_filtered(int,int,jsonb) from public,anon,authenticated;
grant execute on function public.shop_admin_totp_log_filtered(int,int,jsonb) to authenticated;

commit;
