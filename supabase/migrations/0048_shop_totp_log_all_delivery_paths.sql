create or replace function public.shop_admin_totp_log_filtered(p_limit int, p_offset int, p_filters jsonb)
returns table (id uuid, order_code text, account_email text, buyer_name text,
  buyer_phone text, buyer_device text, buyer_city text, taken_at timestamptz, total_count bigint)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select l.id, o.order_code, a.email, o.buyer_name, o.buyer_phone,
    o.buyer_device, o.buyer_city, l.created_at, count(*) over ()
  from public.shop_audit_logs l join public.shop_orders o on o.id = l.order_id
    left join public.shop_accounts a on a.id = o.account_id
  where l.action = 'totp_code_delivered'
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
