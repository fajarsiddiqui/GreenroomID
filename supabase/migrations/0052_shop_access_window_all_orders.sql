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
  from public.shop_accounts a left join public.shop_variants v on v.id=a.variant_id
  left join public.shop_products p on p.id=v.product_id
  left join lateral (select count(*) as created,count(o.credentials_viewed_at) as opened from public.shop_orders o
    where o.account_id=a.id and o.delivery_link and o.test_data_cleaned_at is null) u on true
  left join lateral (select case when o.duration_days_snapshot is not null then o.duration_days_snapshot::text || ' hari'
      else nullif(array_to_string(coalesce(o.option_values_snapshot,ov.option_values),' · '),'') end as link_duration,
      o.access_started_at,o.access_expires_at from public.shop_orders o
      left join public.shop_variants ov on ov.id=o.variant_id
    where o.account_id=a.id and o.test_data_cleaned_at is null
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

drop function public.shop_admin_page_delivery_links_filtered(int,int,jsonb);
create function public.shop_admin_page_delivery_links_filtered(p_limit int,p_offset int,p_filters jsonb)
returns table (id uuid,order_code text,account_email text,created_at timestamptz,expires_at timestamptz,
  buyer_name text,credentials_viewed_at timestamptz,delivery_cancelled_at timestamptz,recipient_name text,
  link_duration text,access_started_at timestamptz,access_expires_at timestamptz,total_count bigint)
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(coalesce(p_filters->>'q','')), '');
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select o.id,o.order_code,a.email,o.created_at,o.expires_at,o.buyer_name,o.credentials_viewed_at,
    o.delivery_cancelled_at,o.recipient_name,
    case when o.duration_days_snapshot is not null then o.duration_days_snapshot::text || ' hari'
      else nullif(array_to_string(coalesce(o.option_values_snapshot,v.option_values),' · '),'') end,
    o.access_started_at,o.access_expires_at,count(*) over ()
  from public.shop_orders o left join public.shop_accounts a on a.id=o.account_id
    left join public.shop_variants v on v.id=o.variant_id
  where o.delivery_link and o.test_data_cleaned_at is null and (v_q is null or concat_ws(' ',o.order_code,a.email,
    o.buyer_name,o.buyer_phone,o.buyer_device,o.buyer_city,o.recipient_name,
    case when o.delivery_cancelled_at is not null then 'dibatalkan' when o.credentials_viewed_at is not null then 'sudah dibuka'
      when o.expires_at<=now() then 'kedaluwarsa' when o.buyer_name is not null then 'identitas terisi' else 'belum dipakai' end,
    to_char(o.created_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(o.expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    o.duration_days_snapshot::text,array_to_string(coalesce(o.option_values_snapshot,v.option_values),' '),
    to_char(o.access_started_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI'),
    to_char(o.access_expires_at at time zone 'Asia/Jakarta','YYYY-MM-DD HH24:MI')) ilike '%'||v_q||'%')
  order by o.created_at desc,o.id desc
  limit least(greatest(coalesce(p_limit,10),1),100) offset greatest(coalesce(p_offset,0),0);
end;
$$;
revoke all on function public.shop_admin_page_delivery_links_filtered(int,int,jsonb) from public,anon,authenticated;
grant execute on function public.shop_admin_page_delivery_links_filtered(int,int,jsonb) to authenticated;

commit;
