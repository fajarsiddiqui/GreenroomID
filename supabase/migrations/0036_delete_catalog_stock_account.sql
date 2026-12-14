begin;

create function public.shop_admin_delete_catalog_stock_account(p_account_id uuid)
returns int language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  perform 1 from public.shop_accounts
    where id = p_account_id and checkout_stock for update;
  if not found then raise exception 'not_catalog_stock'; end if;
  return public.shop_admin_delete_account(p_account_id);
end;
$$;
revoke all on function public.shop_admin_delete_catalog_stock_account(uuid) from public, anon, authenticated;
grant execute on function public.shop_admin_delete_catalog_stock_account(uuid) to authenticated;

commit;
