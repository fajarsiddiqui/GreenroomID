begin;

alter table public.shop_receipt_assessments
  add column if not exists backend_notes text[] not null default '{}';

create or replace function public.shop_complete_receipt_assessment(
  p_assessment_id uuid, p_extraction jsonb, p_transaction_at timestamptz,
  p_model_id text, p_request_id text, p_prompt_tokens integer, p_completion_tokens integer,
  p_billed_usd numeric, p_service_error text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_attempt public.shop_receipt_assessments%rowtype;
  v_order public.shop_orders%rowtype;
  v_method public.shop_payment_methods%rowtype;
  v_state text := 'needs_review';
  v_reason text := coalesce(p_service_error, 'analysis_unavailable');
  v_amount numeric;
  v_backend_notes text[] := '{}';
  v_merchant text;
  v_expected text;
  v_alias text;
  v_success text;
  v_readability text;
begin
  select * into v_attempt
  from public.shop_receipt_assessments a
  where a.id = p_assessment_id
  for update;
  if not found then raise exception 'assessment_not_found'; end if;

  if v_attempt.state <> 'processing' then
    return jsonb_build_object(
      'receipt_status', v_attempt.state,
      'reason', v_attempt.reason,
      'access_status', (select o.access_status from public.shop_orders o where o.id = v_attempt.order_id)
    );
  end if;

  select * into v_order from public.shop_orders o where o.id = v_attempt.order_id for update;
  select * into v_method from public.shop_payment_methods m where m.id = v_order.method_id;
  if p_service_error is null and p_extraction is not null then
    v_merchant := coalesce(p_extraction->>'merchant_name', '');
    v_expected := lower(regexp_replace(coalesce(v_method.merchant_name, ''), '[^[:alnum:]]', '', 'g'));
    v_alias := lower(regexp_replace(v_merchant, '[^[:alnum:]]', '', 'g'));
    v_success := lower(coalesce(p_extraction->>'transaction_status', 'unknown'));
    v_readability := lower(coalesce(p_extraction->>'readability', 'unknown'));
    begin
      v_amount := (p_extraction->>'payment_amount_idr')::bigint;
    exception when others then
      v_amount := null;
    end;

    if v_amount is null then
      v_state := 'needs_review';
      v_reason := 'amount_unreadable';
      v_backend_notes := array_append(v_backend_notes, 'Nominal tidak terbaca AI; akses menunggu admin.');
    elsif v_amount <> v_order.price then
      v_state := 'mismatch';
      v_reason := 'amount_mismatch';
      v_backend_notes := array_append(v_backend_notes, format('Nominal berbeda: AI membaca %s, harga order %s.', v_amount, v_order.price));
    else
      v_state := 'matched';
      v_reason := null;
      v_backend_notes := array_append(v_backend_notes, format('Nominal cocok dengan harga order %s; akses diaktifkan otomatis.', v_order.price));
    end if;

    if v_merchant = '' then
      v_backend_notes := array_append(v_backend_notes, 'Nama merchant tidak terbaca AI; dicatat saja dan tidak menahan akses.');
    elsif v_expected = '' then
      v_backend_notes := array_append(v_backend_notes, format('Merchant AI: %s; merchant acuan belum diatur.', v_merchant));
    elsif v_alias <> v_expected and not exists (
      select 1 from unnest(v_method.merchant_aliases) a
      where lower(regexp_replace(a, '[^[:alnum:]]', '', 'g')) = v_alias
    ) then
      v_backend_notes := array_append(v_backend_notes, format('Nama merchant berbeda: AI membaca %s, setelan Shop %s; dicatat saja dan tidak menahan akses.', v_merchant, v_method.merchant_name));
    else
      v_backend_notes := array_append(v_backend_notes, format('Merchant %s cocok dengan setelan Shop.', v_merchant));
    end if;

    if p_transaction_at is null then
      v_backend_notes := array_append(v_backend_notes, 'Tanggal/jam transaksi tidak terbaca AI; dicatat saja dan tidak menahan akses.');
    elsif p_transaction_at < v_order.created_at or p_transaction_at > v_order.created_at + interval '30 minutes' then
      v_backend_notes := array_append(v_backend_notes, 'Waktu transaksi berada di luar rentang order; dicatat saja dan tidak menahan akses.');
    else
      v_backend_notes := array_append(v_backend_notes, 'Waktu transaksi berada dalam rentang order.');
    end if;

    if v_success <> 'success' then
      v_backend_notes := array_append(v_backend_notes, format('Status pada struk: %s; dicatat saja dan tidak menahan akses.', v_success));
    end if;

    if v_readability in ('blurred', 'cropped', 'unreadable') then
      v_backend_notes := array_append(v_backend_notes, format('AI menandai gambar %s; hasil nominal tetap dipakai jika terbaca.', v_readability));
    elsif v_readability = 'unknown' then
      v_backend_notes := array_append(v_backend_notes, 'Keterbacaan tidak diketahui AI; dicatat saja.');
    end if;
  else
    v_backend_notes := array_append(v_backend_notes, format('Analisis tidak menghasilkan data: %s.', coalesce(p_service_error, 'hasil AI kosong')));
  end if;

  update public.shop_receipt_assessments
  set state = v_state, reason = v_reason, extraction = p_extraction,
      model_id = p_model_id, request_id = coalesce(p_request_id, request_id),
      prompt_tokens = p_prompt_tokens, completion_tokens = p_completion_tokens,
      billed_usd = p_billed_usd, backend_notes = v_backend_notes, analyzed_at = now()
  where id = p_assessment_id;

  update public.shop_orders
  set receipt_status = v_state,
      status = case when v_state = 'matched' then 'verified'
        when v_order.status in ('draft', 'waiting_verification') then 'waiting_verification'
        else v_order.status end,
      paid_at = case when v_state = 'matched' then coalesce(p_transaction_at, now()) else paid_at end,
      verified_at = case when v_state = 'matched' then now() else verified_at end,
      access_status = case when v_state = 'matched' then 'active' else access_status end,
      money_status = case when v_state = 'matched' then 'unreconciled' else money_status end
  where id = v_order.id;

  insert into public.shop_audit_logs(order_id, actor, action, detail)
  values (v_order.id, 'system', case when v_state = 'matched' then 'receipt_matched' else 'receipt_reviewed' end,
    jsonb_build_object('assessment_id', p_assessment_id, 'state', v_state, 'reason', v_reason,
      'model_id', p_model_id, 'request_id', p_request_id, 'prompt_tokens', p_prompt_tokens,
      'completion_tokens', p_completion_tokens, 'billed_usd', p_billed_usd));

  return jsonb_build_object('receipt_status', v_state, 'reason', v_reason,
    'access_status', case when v_state = 'matched' then 'active' else v_order.access_status end);
end;
$$;

revoke all on function public.shop_complete_receipt_assessment(uuid,jsonb,timestamptz,text,text,integer,integer,numeric,text) from public, anon, authenticated;
grant execute on function public.shop_complete_receipt_assessment(uuid,jsonb,timestamptz,text,text,integer,integer,numeric,text) to service_role;

drop function public.shop_admin_list_receipt_orders();
create function public.shop_admin_list_receipt_orders()
returns table (
  order_id uuid,order_code text,created_at timestamptz,buyer_name text,buyer_phone text,buyer_id uuid,
  buyer_city text,buyer_device text,paid_at timestamptz,method_name text,
  product_name text,option_values text[],price integer,status text,receipt_status text,money_status text,
  access_status text,access_expires_at timestamptz,proof_path text,extraction jsonb,receipt_reason text,
  model_id text,prompt_tokens integer,completion_tokens integer,billed_usd numeric,backend_notes text[]
) language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  return query
  select o.id,o.order_code,o.created_at,o.buyer_name,o.buyer_phone,o.buyer_id,o.buyer_city,o.buyer_device,o.paid_at,o.method_name,
    p.name,coalesce(v.option_values,o.option_values_snapshot),o.price,o.status,o.receipt_status,o.money_status,
    case when o.access_status='active' and o.access_expires_at<=now() then 'expired' else o.access_status end,
    o.access_expires_at,o.proof_path,a.extraction,a.reason,a.model_id,a.prompt_tokens,a.completion_tokens,a.billed_usd,
    coalesce(a.backend_notes,'{}'::text[])
  from public.shop_orders o
  left join public.shop_variants v on v.id=o.variant_id
  left join public.shop_products p on p.id=v.product_id
  left join lateral (select x.* from public.shop_receipt_assessments x where x.order_id=o.id order by x.submitted_at desc limit 1) a on true
  where o.buyer_id is not null
  order by o.created_at desc
  limit 500;
end;
$$;
revoke all on function public.shop_admin_list_receipt_orders() from public,anon;
grant execute on function public.shop_admin_list_receipt_orders() to authenticated;

commit;
