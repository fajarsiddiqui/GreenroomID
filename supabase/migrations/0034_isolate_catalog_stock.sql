begin;

-- Keep legacy linked accounts intact, but out of the new catalog stock pool.
alter table public.shop_accounts
  add column checkout_stock boolean not null default false,
  add constraint shop_accounts_checkout_stock_variant_check
    check (not checkout_stock or variant_id is not null);

create or replace function public.shop_admin_save_account_tx(
  p_admin_id uuid, p_account_id uuid, p_variant_id uuid, p_email text,
  p_password_enc text, p_totp_enc text, p_max_uses int, p_priority int, p_changed_fields text[]
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_account public.shop_accounts%rowtype;
begin
  if p_admin_id is null or nullif(btrim(p_email), '') is null
    or p_changed_fields is null
    or not (p_changed_fields <@ array['email', 'max_uses', 'priority', 'password_enc', 'totp_secret_enc']::text[])
    or p_priority is null or p_priority not between 0 and 9999
  then raise exception 'invalid_input'; end if;
  if p_account_id is null then
    if nullif(p_password_enc, '') is null then raise exception 'invalid_input'; end if;
    if p_variant_id is not null then
      perform 1 from public.shop_variants v join public.shop_products p on p.id = v.product_id
        where v.id = p_variant_id and v.is_active and p.is_active for share of v, p;
      if not found then raise exception 'invalid_variant'; end if;
    end if;
    insert into public.shop_accounts(variant_id, checkout_stock, email, password_enc, totp_secret_enc, max_uses, priority)
      values (p_variant_id, p_variant_id is not null, btrim(p_email), p_password_enc, p_totp_enc,
        case when p_variant_id is not null then 1 else p_max_uses end, p_priority)
      returning id into v_id;
  else
    select * into v_account from public.shop_accounts where id = p_account_id for update;
    if not found then raise exception 'not_found'; end if;
    if p_variant_id is distinct from v_account.variant_id then raise exception 'variant_locked'; end if;
    if p_max_uses is not null and p_max_uses < v_account.used_count then raise exception 'stock_below_used'; end if;
    update public.shop_accounts set email = btrim(p_email), max_uses = p_max_uses, priority = p_priority,
      password_enc = coalesce(p_password_enc, password_enc), totp_secret_enc = coalesce(p_totp_enc, totp_secret_enc)
      where id = p_account_id returning id into v_id;
  end if;
  insert into public.shop_audit_logs(actor, action, detail) values ('admin',
    case when p_account_id is null then 'account_created' else 'account_credentials_updated' end,
    jsonb_build_object('account_id', v_id, 'admin_id', p_admin_id, 'changed_fields', to_jsonb(p_changed_fields),
      'variant_id', p_variant_id, 'checkout_stock', p_variant_id is not null));
  return v_id;
end;
$$;
revoke all on function public.shop_admin_save_account_tx(uuid, uuid, uuid, text, text, text, int, int, text[])
  from public, anon, authenticated;
grant execute on function public.shop_admin_save_account_tx(uuid, uuid, uuid, text, text, text, int, int, text[])
  to service_role;

create or replace function public.shop_take_slot(p_variant_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_account_id uuid;
begin
  select a.id into v_account_id from public.shop_accounts a
  where a.variant_id = p_variant_id and a.checkout_stock and a.is_active
    and (a.max_uses is null or a.used_count < a.max_uses)
  order by (a.max_uses is null) asc, a.priority asc, a.created_at asc
  limit 1 for update;
  if not found then raise exception 'no_stock'; end if;
  update public.shop_accounts set used_count = used_count + 1 where id = v_account_id;
  return v_account_id;
end;
$$;

create or replace function public.shop_variant_stock()
returns table(variant_id uuid, in_stock boolean)
language sql security definer set search_path = '' as $$
  select v.id, exists (
    select 1 from public.shop_accounts a
    where a.variant_id = v.id and a.checkout_stock and a.is_active
      and (a.max_uses is null or a.used_count < a.max_uses)
  ) from public.shop_variants v where v.is_active;
$$;

create function public.shop_admin_list_catalog_stock_accounts()
returns table (id uuid, variant_id uuid, product_name text, option_values text[],
  email text, priority int, is_active boolean, created_at timestamptz,
  has_password boolean, has_totp boolean)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query select a.id, a.variant_id, p.name, coalesce(v.option_values, array[]::text[]),
    a.email, a.priority, a.is_active, a.created_at,
    a.password_enc <> '' and a.password_enc <> 'PLACEHOLDER',
    coalesce(a.totp_secret_enc <> '', false)
  from public.shop_accounts a
  join public.shop_variants v on v.id = a.variant_id
  join public.shop_products p on p.id = v.product_id
  where a.checkout_stock
  order by a.priority, a.created_at, a.id;
end;
$$;
revoke all on function public.shop_admin_list_catalog_stock_accounts() from public, anon, authenticated;
grant execute on function public.shop_admin_list_catalog_stock_accounts() to authenticated;

commit;
