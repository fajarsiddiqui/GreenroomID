begin;

alter table public.shop_receipt_assessments
  add column if not exists analysis_started_at timestamptz;

create or replace function public.shop_claim_receipt_analysis(p_assessment_id uuid,p_claim text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.shop_receipt_assessments
    set request_id='claimed:'||p_claim,analysis_started_at=clock_timestamp()
    where id=p_assessment_id and state='processing' and request_id is null;
  return found;
end;
$$;
revoke all on function public.shop_claim_receipt_analysis(uuid,text) from public,anon,authenticated;
grant execute on function public.shop_claim_receipt_analysis(uuid,text) to service_role;

create or replace function public.shop_recover_stale_receipt_assessments(p_stale_minutes integer default 2)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_attempt record; v_count integer:=0;
begin
  if p_stale_minutes < 1 or p_stale_minutes > 60 then raise exception 'invalid_stale_window'; end if;
  for v_attempt in
    select id from public.shop_receipt_assessments
    where state='processing' and request_id like 'claimed:%'
      and coalesce(analysis_started_at,submitted_at) < clock_timestamp() - make_interval(mins=>p_stale_minutes)
    for update skip locked
  loop
    perform public.shop_complete_receipt_assessment(
      v_attempt.id,null,null,null,null,null,null,null,'analysis_timeout'
    );
    update public.shop_receipt_assessments set reason='analysis_timeout'
      where id=v_attempt.id and state='needs_review';
    v_count:=v_count+1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.shop_recover_stale_receipt_assessments(integer) from public,anon,authenticated;
grant execute on function public.shop_recover_stale_receipt_assessments(integer) to service_role;

create or replace function public.shop_complete_receipt_assessment(
  p_assessment_id uuid, p_extraction jsonb, p_transaction_at timestamptz,
  p_model_id text, p_request_id text, p_prompt_tokens integer, p_completion_tokens integer,
  p_billed_usd numeric, p_service_error text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_attempt public.shop_receipt_assessments%rowtype; v_order public.shop_orders%rowtype;
  v_method public.shop_payment_methods%rowtype; v_state text; v_reason text;
  v_merchant text; v_expected text; v_alias text; v_readability text;
  v_amount bigint; v_success text;
begin
  select * into v_attempt from public.shop_receipt_assessments a where a.id=p_assessment_id for update;
  if not found then raise exception 'assessment_not_found'; end if;
  if v_attempt.state <> 'processing' then
    return jsonb_build_object('receipt_status',v_attempt.state,'reason',v_attempt.reason,
      'access_status',(select o.access_status from public.shop_orders o where o.id=v_attempt.order_id));
  end if;
  select * into v_order from public.shop_orders o where o.id=v_attempt.order_id for update;
  select * into v_method from public.shop_payment_methods m where m.id=v_order.method_id;
  v_state := 'needs_review'; v_reason := coalesce(p_service_error,'analysis_unavailable');
  if p_service_error is null and p_extraction is not null then
    v_merchant := coalesce(p_extraction->>'merchant_name','');
    v_expected := lower(regexp_replace(v_method.merchant_name,'[^[:alnum:]]','','g'));
    v_alias := lower(regexp_replace(v_merchant,'[^[:alnum:]]','','g'));
    v_readability := lower(coalesce(p_extraction->>'readability','unknown'));
    v_success := lower(coalesce(p_extraction->>'transaction_status','unknown'));
    begin v_amount := (p_extraction->>'payment_amount_idr')::bigint; exception when others then v_amount := null; end;
    if v_readability in ('blurred','cropped','unreadable') then
      v_state := 'needs_reupload'; v_reason := 'image_unreadable';
    elsif v_readability <> 'legible' or v_success = 'unknown' or v_amount is null or p_transaction_at is null then
      v_state := 'needs_review'; v_reason := 'receipt_ambiguous';
    elsif v_success <> 'success' then
      v_state := 'mismatch'; v_reason := 'payment_not_successful';
    elsif not (v_alias = v_expected or exists (
      select 1 from unnest(v_method.merchant_aliases) a where lower(regexp_replace(a,'[^[:alnum:]]','','g')) = v_alias
    )) then
      v_state := 'mismatch'; v_reason := 'merchant_mismatch';
    elsif v_amount <> v_order.price then
      v_state := 'mismatch'; v_reason := 'amount_mismatch';
    elsif p_transaction_at < v_order.created_at or p_transaction_at > v_order.created_at + interval '30 minutes' then
      v_state := 'mismatch'; v_reason := 'transaction_time_outside_window';
    else
      v_state := 'matched'; v_reason := null;
    end if;
  end if;
  update public.shop_receipt_assessments set state=v_state,reason=v_reason,extraction=p_extraction,
    model_id=p_model_id,request_id=coalesce(p_request_id,request_id),prompt_tokens=p_prompt_tokens,
    completion_tokens=p_completion_tokens,billed_usd=p_billed_usd,analyzed_at=now()
    where id=p_assessment_id;
  update public.shop_orders set receipt_status=v_state,
    status=case when v_state='matched' then 'verified' when v_order.status in ('draft','waiting_verification') then 'waiting_verification' else v_order.status end,
    paid_at=case when v_state='matched' then p_transaction_at else paid_at end,
    verified_at=case when v_state='matched' then now() else verified_at end,
    access_status=case when v_state='matched' then 'active' else access_status end,
    money_status=case when v_state='matched' then 'unreconciled' else money_status end
    where id=v_order.id;
  insert into public.shop_audit_logs(order_id,actor,action,detail)
    values (v_order.id,'system',case when v_state='matched' then 'receipt_matched' else 'receipt_reviewed' end,
      jsonb_build_object('assessment_id',p_assessment_id,'state',v_state,'reason',v_reason,'model_id',p_model_id,
        'request_id',p_request_id,'prompt_tokens',p_prompt_tokens,'completion_tokens',p_completion_tokens,'billed_usd',p_billed_usd));
  return jsonb_build_object('receipt_status',v_state,'reason',v_reason,'access_status',case when v_state='matched' then 'active' else v_order.access_status end);
end;
$$;
revoke all on function public.shop_complete_receipt_assessment(uuid,jsonb,timestamptz,text,text,integer,integer,numeric,text) from public,anon,authenticated;
grant execute on function public.shop_complete_receipt_assessment(uuid,jsonb,timestamptz,text,text,integer,integer,numeric,text) to service_role;

create or replace function public.shop_admin_list_receipt_orders()
returns table (
  order_id uuid,order_code text,created_at timestamptz,buyer_name text,buyer_phone text,buyer_id uuid,
  buyer_city text,buyer_device text,paid_at timestamptz,method_name text,
  product_name text,option_values text[],price integer,status text,receipt_status text,money_status text,
  access_status text,access_expires_at timestamptz,proof_path text,extraction jsonb,receipt_reason text,
  model_id text,prompt_tokens integer,completion_tokens integer,billed_usd numeric
) language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  perform public.shop_recover_stale_receipt_assessments(2);
  return query select o.id,o.order_code,o.created_at,o.buyer_name,o.buyer_phone,o.buyer_id,o.buyer_city,o.buyer_device,o.paid_at,o.method_name,
    p.name,coalesce(v.option_values,o.option_values_snapshot),o.price,o.status,o.receipt_status,o.money_status,
    case when o.access_status='active' and o.access_expires_at<=now() then 'expired' else o.access_status end,
    o.access_expires_at,o.proof_path,a.extraction,a.reason,a.model_id,a.prompt_tokens,a.completion_tokens,a.billed_usd
  from public.shop_orders o left join public.shop_variants v on v.id=o.variant_id
  left join public.shop_products p on p.id=v.product_id
  left join lateral (select x.* from public.shop_receipt_assessments x where x.order_id=o.id order by x.submitted_at desc limit 1) a on true
  where o.buyer_id is not null order by o.created_at desc limit 500;
end;
$$;
revoke all on function public.shop_admin_list_receipt_orders() from public,anon;
grant execute on function public.shop_admin_list_receipt_orders() to authenticated;

commit;
