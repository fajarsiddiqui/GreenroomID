begin;

-- Keep legacy catalog accounts in the original Akun feature. Only accounts
-- explicitly marked for the new checkout inventory are hidden from that list.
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
    from public.shop_orders o where o.delivery_link group by o.account_id) u on u.account_id = a.id
  where not a.checkout_stock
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
revoke all on function public.shop_admin_page_accounts_filtered(int, int, jsonb) from public, anon, authenticated;
grant execute on function public.shop_admin_page_accounts_filtered(int, int, jsonb) to authenticated;

commit;
