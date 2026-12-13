begin;

-- Public catalog fields are optional; existing records keep their values.
alter table public.shop_products
  alter column name drop not null,
  add column category text;

-- A product may have no option groups. Price and display stock are configured
-- independently for each option combination; NULL means "not specified".
alter table public.shop_variants
  alter column price drop not null,
  alter column account_type set default 'sharing',
  alter column duration_days set default 30,
  add column stock_count integer,
  drop constraint shop_option_values_valid,
  add constraint shop_option_values_valid check (
    cardinality(option_values) between 0 and 2
    and array_position(option_values, null) is null
  ),
  add constraint shop_variants_stock_count_valid check (stock_count is null or stock_count >= 0);

create function public.shop_admin_save_catalog(
  p_product_id uuid,
  p_name text,
  p_category text,
  p_description text,
  p_terms text,
  p_sort_order integer,
  p_is_active boolean,
  p_variation_axes jsonb,
  p_variants jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_product_id uuid := p_product_id;
  v_variant public.shop_variants%rowtype;
  v_item jsonb;
  v_values text[];
  v_price integer;
  v_stock integer;
  v_index integer;
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if p_variation_axes is null or jsonb_typeof(p_variation_axes) <> 'array'
    or jsonb_array_length(p_variation_axes) > 2
    or p_variants is null or jsonb_typeof(p_variants) <> 'array'
    or jsonb_array_length(p_variants) = 0 then raise exception 'invalid_catalog'; end if;

  if v_product_id is null then
    insert into public.shop_products(name, category, description, terms, sort_order, is_active, variation_axes)
    values (nullif(btrim(p_name), ''), nullif(btrim(p_category), ''),
      nullif(btrim(p_description), ''), nullif(btrim(p_terms), ''),
      coalesce(p_sort_order, 0), coalesce(p_is_active, false), p_variation_axes)
    returning id into v_product_id;
  else
    update public.shop_products set name = nullif(btrim(p_name), ''),
      category = nullif(btrim(p_category), ''), description = nullif(btrim(p_description), ''),
      terms = nullif(btrim(p_terms), ''), sort_order = coalesce(p_sort_order, 0),
      is_active = coalesce(p_is_active, false), variation_axes = p_variation_axes
    where id = v_product_id;
    if not found then raise exception 'not_found'; end if;
  end if;

  for v_variant in select * from public.shop_variants where product_id = v_product_id for update loop
    if not exists (
      select 1 from jsonb_array_elements(p_variants) item
      where array(select jsonb_array_elements_text(item.value->'option_values')) = v_variant.option_values
    ) then delete from public.shop_variants where id = v_variant.id; end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_variants) loop
    if jsonb_typeof(v_item->'option_values') <> 'array' then raise exception 'invalid_catalog'; end if;
    v_values := array(select jsonb_array_elements_text(v_item->'option_values'));
    if cardinality(v_values) <> jsonb_array_length(p_variation_axes) then raise exception 'invalid_catalog'; end if;
    for v_index in 1..cardinality(v_values) loop
      if not exists (
        select 1 from jsonb_array_elements(p_variation_axes->(v_index - 1)->'options') opt
        where opt.value #>> '{}' = v_values[v_index]
      ) then raise exception 'invalid_catalog'; end if;
    end loop;
    v_price := nullif(v_item->>'price', '')::integer;
    v_stock := nullif(v_item->>'stock_count', '')::integer;
    if v_price is not null and v_price < 0 then raise exception 'invalid_catalog'; end if;
    insert into public.shop_variants(product_id, account_type, duration_days, option_values, price, stock_count, is_active)
    values (v_product_id, 'sharing', 30, v_values, v_price, v_stock, coalesce((v_item->>'is_active')::boolean, true))
    on conflict (product_id, option_values) do update set
      price = excluded.price, stock_count = excluded.stock_count, is_active = excluded.is_active;
  end loop;
  return v_product_id;
end;
$$;

revoke all on function public.shop_admin_save_catalog(uuid, text, text, text, text, integer, boolean, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.shop_admin_save_catalog(uuid, text, text, text, text, integer, boolean, jsonb, jsonb)
  to authenticated;

commit;
