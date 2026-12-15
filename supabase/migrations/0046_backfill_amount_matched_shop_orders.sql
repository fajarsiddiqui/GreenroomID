begin;

-- Identical receipt files are not proof of reuse: multiple buyers can receive
-- identical payment confirmations. Keep the digest as metadata, without uniqueness.
alter table public.shop_receipt_assessments
  drop constraint if exists shop_receipt_assessments_image_sha256_key;

create or replace function public.shop_register_receipt_attempt(
  p_order_id uuid, p_token_hash text, p_proof_path text, p_method_id uuid,
  p_image_sha256 text, p_buyer_ip_hash text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_order public.shop_orders%rowtype;
  v_method public.shop_payment_methods%rowtype;
  v_attempt_id uuid;
  v_now timestamptz := now();
  v_count integer;
begin
  if p_image_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid_digest'; end if;
  select * into v_order from public.shop_orders o
  where o.id = p_order_id and o.token_hash = p_token_hash for update;
  if not found then raise exception 'unauthorized'; end if;
  if v_order.status = 'expired' or (v_order.status = 'draft' and v_order.expires_at <= v_now) then
    raise exception 'order_expired';
  end if;
  if v_order.buyer_id is null or v_order.access_status = 'revoked' then raise exception 'invalid_order'; end if;
  if v_order.status not in ('draft','waiting_verification')
    or v_order.receipt_status not in ('not_submitted','needs_reupload') then
    raise exception 'invalid_status';
  end if;
  if p_proof_path is null or p_proof_path not like p_order_id::text || '/%'
    or position('..' in p_proof_path) > 0 then raise exception 'invalid_path'; end if;

  select * into v_method from public.shop_payment_methods m
  where m.id = p_method_id and m.kind = 'qris' and m.is_active for share;
  if not found then raise exception 'invalid_method'; end if;

  select count(*) into v_count from public.shop_receipt_assessments a where a.order_id = p_order_id;
  if v_count >= 3 then return jsonb_build_object('state','attempt_limit'); end if;

  insert into public.shop_receipt_assessments(order_id,image_sha256,proof_path)
  values (p_order_id,p_image_sha256,p_proof_path) returning id into v_attempt_id;

  insert into public.shop_payment_proofs(
    order_id,account_id,variant_id,order_code,expected_amount,declared_amount,currency,
    payment_method_id,payment_method_name,proof_path,buyer_name,buyer_phone,buyer_city,buyer_device,ip_hash,submitted_at
  ) values (
    v_order.id,v_order.account_id,v_order.variant_id,v_order.order_code,v_order.price,v_order.price,'IDR',
    v_method.id,v_method.name,p_proof_path,v_order.buyer_name,v_order.buyer_phone,v_order.buyer_city,v_order.buyer_device,
    coalesce(p_buyer_ip_hash,v_order.ip_hash),v_now
  ) on conflict (order_id) do update set proof_path=excluded.proof_path,submitted_at=excluded.submitted_at,
    payment_method_id=excluded.payment_method_id,payment_method_name=excluded.payment_method_name;

  update public.shop_orders set proof_path=p_proof_path,status='waiting_verification',paid_at=null,
    method_id=v_method.id,method_name=v_method.name,receipt_status='processing'
  where id=p_order_id;

  insert into public.shop_audit_logs(order_id,actor,action,detail)
  values (p_order_id,'system','proof_uploaded',
    jsonb_build_object('path',p_proof_path,'assessment_id',v_attempt_id,'method_name',v_method.name));

  return jsonb_build_object('state','claimed','assessment_id',v_attempt_id);
end;
$$;
revoke all on function public.shop_register_receipt_attempt(uuid,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.shop_register_receipt_attempt(uuid,text,text,uuid,text,text) to service_role;

do $$
declare
  v_receipt record;
begin
  for v_receipt in
    select latest.*
    from (
      select distinct on (o.id)
        o.id as order_id,
        o.price,
        o.status as order_status,
        o.access_status,
        a.id as assessment_id,
        a.state as assessment_state,
        a.reason as previous_reason,
        a.extraction->>'merchant_name' as merchant_name,
        a.extraction->>'payment_amount_idr' as payment_amount
      from public.shop_orders o
      join public.shop_receipt_assessments a on a.order_id = o.id
      where o.buyer_id is not null
      order by o.id, a.submitted_at desc
    ) latest
    where latest.access_status in ('pending', 'inactive')
      and latest.assessment_state in ('mismatch', 'needs_review', 'needs_reupload', 'processing')
      and latest.payment_amount ~ '^[0-9]+$'
      and latest.payment_amount::numeric = latest.price::numeric
  loop
    update public.shop_receipt_assessments
    set state = 'matched', reason = null,
        backend_notes = array_append(
          coalesce(backend_notes, '{}'::text[]),
          format('Pemulihan aturan nominal: %s cocok dengan harga pesanan. Merchant%s hanya catatan dan tidak menahan akses.',
            v_receipt.payment_amount,
            case when nullif(v_receipt.merchant_name, '') is null then ' tidak terbaca' else format(' %s', v_receipt.merchant_name) end)
        ),
        analyzed_at = coalesce(analyzed_at, now())
    where id = v_receipt.assessment_id;

    update public.shop_orders
    set receipt_status = 'matched',
        status = case when v_receipt.order_status in ('draft', 'waiting_verification') then 'verified' else status end,
        paid_at = coalesce(paid_at, now()),
        verified_at = coalesce(verified_at, now()),
        access_status = 'active',
        money_status = case when money_status in ('pending', 'unreconciled') then 'unreconciled' else money_status end
    where id = v_receipt.order_id;

    insert into public.shop_audit_logs(order_id, actor, action, detail)
    values (v_receipt.order_id, 'system', 'receipt_amount_backfill',
      jsonb_build_object(
        'assessment_id', v_receipt.assessment_id,
        'previous_reason', v_receipt.previous_reason,
        'payment_amount_idr', v_receipt.payment_amount,
        'order_price', v_receipt.price,
        'merchant_name', v_receipt.merchant_name
      ));
  end loop;
end;
$$;

commit;
