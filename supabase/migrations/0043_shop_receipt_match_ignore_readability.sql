begin;

create or replace function public.shop_complete_receipt_assessment(
  p_assessment_id uuid, p_extraction jsonb, p_transaction_at timestamptz,
  p_model_id text, p_request_id text, p_prompt_tokens integer, p_completion_tokens integer,
  p_billed_usd numeric, p_service_error text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_attempt public.shop_receipt_assessments%rowtype; v_order public.shop_orders%rowtype;
  v_method public.shop_payment_methods%rowtype; v_state text; v_reason text;
  v_merchant text; v_expected text; v_alias text; v_amount bigint; v_success text;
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
    v_success := lower(coalesce(p_extraction->>'transaction_status','unknown'));
    begin v_amount := (p_extraction->>'payment_amount_idr')::bigint; exception when others then v_amount := null; end;
    if v_success = 'unknown' or v_amount is null or p_transaction_at is null then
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

with old_flags as (
  update public.shop_receipt_assessments
  set state='needs_review',reason='receipt_ambiguous'
  where state='needs_reupload'
  returning id,order_id
), updated_orders as (
  update public.shop_orders o set receipt_status='needs_review'
  from old_flags a where o.id=a.order_id
  returning o.id,a.id as assessment_id
)
insert into public.shop_audit_logs(order_id,actor,action,detail)
select id,'system','receipt_reviewed',jsonb_build_object(
  'assessment_id',assessment_id,'reason','legacy_readability_flag_to_manual_review'
) from updated_orders;

commit;
