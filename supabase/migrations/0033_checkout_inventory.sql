begin;

-- Restore product-linked stock account creation for the public checkout flow.
-- Existing D25 accounts remain unlinked; only new entries from Shop > Stok Akun
-- are allocated to a catalog variant.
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
    insert into public.shop_accounts(variant_id, email, password_enc, totp_secret_enc, max_uses, priority)
      values (p_variant_id, btrim(p_email), p_password_enc, p_totp_enc,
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
      'variant_id', p_variant_id));
  return v_id;
end;
$$;
revoke all on function public.shop_admin_save_account_tx(uuid, uuid, uuid, text, text, text, int, int, text[])
  from public, anon, authenticated;
grant execute on function public.shop_admin_save_account_tx(uuid, uuid, uuid, text, text, text, int, int, text[])
  to service_role;

-- Keep catalog stock out of the existing manual-link account list.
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
  where a.variant_id is null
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
