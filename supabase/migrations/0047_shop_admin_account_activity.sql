begin;

create index if not exists shop_audit_logs_order_action_created_idx
  on public.shop_audit_logs(order_id, action, created_at desc);

create or replace function public.shop_admin_account_activity(
  p_limit integer default 10,
  p_offset integer default 0,
  p_search text default null
) returns table (
  order_id uuid,
  order_code text,
  account_email text,
  buyer_name text,
  buyer_phone text,
  buyer_device text,
  buyer_city text,
  opened_count bigint,
  first_opened_at timestamptz,
  last_opened_at timestamptz,
  otp_count bigint,
  last_otp_at timestamptz,
  total_count bigint
) language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;

  return query
  with activity as (
    select o.id as order_id, o.order_code, a.email as account_email,
      o.buyer_name, o.buyer_phone, o.buyer_device, o.buyer_city,
      coalesce(opens.opened_count, 0)::bigint as opened_count,
      opens.first_opened_at, opens.last_opened_at,
      coalesce(otp.otp_count, 0)::bigint as otp_count, otp.last_otp_at,
      o.created_at
    from public.shop_orders o
    left join public.shop_accounts a on a.id = o.account_id
    left join lateral (
      select count(*)::bigint as opened_count, min(l.created_at) as first_opened_at,
        max(l.created_at) as last_opened_at
      from public.shop_audit_logs l
      where l.order_id = o.id and l.action = 'buyer_account_opened'
    ) opens on true
    left join lateral (
      select count(*)::bigint as otp_count, max(l.created_at) as last_otp_at
      from public.shop_audit_logs l
      where l.order_id = o.id and l.action = 'totp_code_delivered'
    ) otp on true
    where o.buyer_id is not null
      and (
        nullif(btrim(p_search), '') is null
        or o.order_code ilike '%' || btrim(p_search) || '%'
        or coalesce(a.email, '') ilike '%' || btrim(p_search) || '%'
        or coalesce(o.buyer_name, '') ilike '%' || btrim(p_search) || '%'
        or coalesce(o.buyer_phone, '') ilike '%' || btrim(p_search) || '%'
      )
  )
  select activity.order_id, activity.order_code, activity.account_email,
    activity.buyer_name, activity.buyer_phone, activity.buyer_device, activity.buyer_city,
    activity.opened_count, activity.first_opened_at, activity.last_opened_at,
    activity.otp_count, activity.last_otp_at, count(*) over ()
  from activity
  order by coalesce(activity.last_opened_at, activity.last_otp_at, activity.created_at) desc
  limit least(greatest(coalesce(p_limit, 10), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.shop_admin_account_activity(integer,integer,text) from public, anon;
grant execute on function public.shop_admin_account_activity(integer,integer,text) to authenticated;

commit;
