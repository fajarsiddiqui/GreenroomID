begin;

create table public.shop_buyers (
  id uuid primary key default gen_random_uuid(),
  whatsapp text not null unique,
  password_enc text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.shop_buyers enable row level security;
revoke all on public.shop_buyers from public, anon, authenticated;
grant all on public.shop_buyers to service_role;

create table public.shop_buyer_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  buyer_id uuid not null references public.shop_buyers(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index shop_buyer_sessions_buyer_idx on public.shop_buyer_sessions(buyer_id, expires_at desc);
alter table public.shop_buyer_sessions enable row level security;
revoke all on public.shop_buyer_sessions from public, anon, authenticated;
grant all on public.shop_buyer_sessions to service_role;

alter table public.shop_orders add column if not exists buyer_id uuid references public.shop_buyers(id);
alter table public.shop_orders add column if not exists receipt_status text not null default 'not_submitted'
  check (receipt_status in ('not_submitted','processing','matched','mismatch','needs_reupload','needs_review'));
alter table public.shop_orders add column if not exists money_status text not null default 'unreconciled'
  check (money_status in ('unreconciled','confirmed','not_found'));
alter table public.shop_orders add column if not exists access_status text not null default 'inactive'
  check (access_status in ('inactive','active','revoked','expired'));
alter table public.shop_orders add column if not exists manual_access_note text;
create index shop_orders_buyer_created_idx on public.shop_orders(buyer_id, created_at desc) where buyer_id is not null;

create or replace function public.get_order_status(p_order_id uuid,p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_result jsonb;
begin
  select jsonb_build_object('status',o.status,'order_code',o.order_code,'buyer_name',o.buyer_name,'variant_id',o.variant_id,
    'paid_at',o.paid_at,'admin_note',o.admin_note,'expires_at',o.expires_at,'access_expires_at',o.access_expires_at,
    'account_revoked_at',o.account_revoked_at,'proof_path',o.proof_path,'price',o.price,
    'receipt_status',o.receipt_status,'receipt_reason',(select a.reason from public.shop_receipt_assessments a where a.order_id=o.id order by a.submitted_at desc limit 1),
    'money_status',o.money_status,'access_status',o.access_status)
  into v_result from public.shop_orders o where o.id=p_order_id and o.token_hash=p_token_hash;
  if not found then raise exception 'unauthorized'; end if;
  return v_result;
end;
$$;
revoke all on function public.get_order_status(uuid,text) from public,anon,authenticated;
grant execute on function public.get_order_status(uuid,text) to anon,authenticated;

alter table public.shop_payment_methods add column if not exists merchant_name text not null default 'GreenroomID';
alter table public.shop_payment_methods add column if not exists merchant_aliases text[] not null default '{}';

create table public.shop_receipt_assessments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.shop_orders(id) on delete cascade,
  image_sha256 text not null unique check (image_sha256 ~ '^[0-9a-f]{64}$'),
  proof_path text,
  state text not null default 'processing'
    check (state in ('processing','matched','mismatch','needs_reupload','needs_review','reused')),
  reason text,
  extraction jsonb,
  model_id text,
  request_id text,
  prompt_tokens integer,
  completion_tokens integer,
  billed_usd numeric(14,8),
  submitted_at timestamptz not null default now(),
  analyzed_at timestamptz,
  proof_deleted_at timestamptz
);
create index shop_receipt_assessments_order_idx on public.shop_receipt_assessments(order_id, submitted_at desc);
alter table public.shop_receipt_assessments enable row level security;
revoke all on public.shop_receipt_assessments from public, anon, authenticated;
grant all on public.shop_receipt_assessments to service_role;

create table public.shop_order_access_links (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.shop_orders(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  source text not null check (source = 'admin_manual'),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index shop_order_access_links_order_idx on public.shop_order_access_links(order_id, created_at desc);
alter table public.shop_order_access_links enable row level security;
revoke all on public.shop_order_access_links from public, anon, authenticated;
grant all on public.shop_order_access_links to service_role;

create or replace function public.shop_create_buyer_order(
  p_buyer_id uuid, p_variant_id uuid, p_buyer_name text, p_buyer_phone text,
  p_buyer_device text, p_buyer_city text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order jsonb; v_id uuid;
begin
  if not exists (select 1 from public.shop_buyers b where b.id = p_buyer_id and b.whatsapp = btrim(p_buyer_phone)) then
    raise exception 'buyer_not_found';
  end if;
  v_order := public.create_order(p_variant_id, p_buyer_name, p_buyer_phone, p_buyer_device, p_buyer_city);
  v_id := (v_order->>'order_id')::uuid;
  update public.shop_orders set buyer_id = p_buyer_id where id = v_id;
  return v_order;
end;
$$;
revoke all on function public.shop_create_buyer_order(uuid,uuid,text,text,text,text) from public, anon, authenticated;
grant execute on function public.shop_create_buyer_order(uuid,uuid,text,text,text,text) to service_role;
-- Keep the legacy public RPC callable for unlinked legacy orders; new Shop checkout uses the buyer Edge Function.
grant execute on function public.create_order(uuid,text,text,text,text) to anon, authenticated, service_role;

create or replace function public.shop_register_receipt_attempt(
  p_order_id uuid, p_token_hash text, p_proof_path text, p_method_id uuid,
  p_image_sha256 text, p_buyer_ip_hash text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_order public.shop_orders%rowtype; v_method public.shop_payment_methods%rowtype;
  v_existing public.shop_receipt_assessments%rowtype; v_attempt_id uuid;
  v_now timestamptz := now(); v_count integer;
begin
  if p_image_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid_digest'; end if;
  select * into v_order from public.shop_orders o where o.id = p_order_id and o.token_hash = p_token_hash for update;
  if not found then raise exception 'unauthorized'; end if;
  if v_order.status = 'expired' or (v_order.status = 'draft' and v_order.expires_at <= v_now) then raise exception 'order_expired'; end if;
  if v_order.buyer_id is null or v_order.access_status = 'revoked' then raise exception 'invalid_order'; end if;
  if v_order.status not in ('draft','waiting_verification') or v_order.receipt_status not in ('not_submitted','needs_reupload') then
    raise exception 'invalid_status';
  end if;
  if p_proof_path is null or p_proof_path not like p_order_id::text || '/%' or position('..' in p_proof_path) > 0 then
    raise exception 'invalid_path';
  end if;
  select * into v_method from public.shop_payment_methods m where m.id = p_method_id and m.kind = 'qris' and m.is_active for share;
  if not found then raise exception 'invalid_method'; end if;
  select * into v_existing from public.shop_receipt_assessments a where a.image_sha256 = p_image_sha256;
  if found then
    if v_existing.order_id = p_order_id then
      return jsonb_build_object('state','duplicate_same_order','assessment_id',v_existing.id,'receipt_status',v_existing.state,'reason',v_existing.reason);
    end if;
    insert into public.shop_audit_logs(order_id,actor,action,detail)
      values (p_order_id,'system','receipt_reused',jsonb_build_object('assessment_id',v_existing.id));
    return jsonb_build_object('state','reused');
  end if;
  select count(*) into v_count from public.shop_receipt_assessments a where a.order_id = p_order_id;
  if v_count >= 3 then return jsonb_build_object('state','attempt_limit'); end if;
  begin
    insert into public.shop_receipt_assessments(order_id,image_sha256,proof_path)
      values (p_order_id,p_image_sha256,p_proof_path) returning id into v_attempt_id;
  exception when unique_violation then
    return jsonb_build_object('state','reused');
  end;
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
    values (p_order_id,'system','proof_uploaded',jsonb_build_object('path',p_proof_path,'assessment_id',v_attempt_id,'method_name',v_method.name));
  return jsonb_build_object('state','claimed','assessment_id',v_attempt_id);
end;
$$;
revoke all on function public.shop_register_receipt_attempt(uuid,text,text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.shop_register_receipt_attempt(uuid,text,text,uuid,text,text) to service_role;

create or replace function public.shop_claim_receipt_analysis(p_assessment_id uuid,p_claim text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.shop_receipt_assessments set request_id='claimed:'||p_claim
    where id=p_assessment_id and state='processing' and request_id is null;
  return found;
end;
$$;
revoke all on function public.shop_claim_receipt_analysis(uuid,text) from public,anon,authenticated;
grant execute on function public.shop_claim_receipt_analysis(uuid,text) to service_role;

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
  select * into v_order from public.shop_orders o where o.id=v_attempt.order_id for update;
  select * into v_method from public.shop_payment_methods m where m.id=v_order.method_id;
  v_state := 'needs_review'; v_reason := 'analysis_unavailable';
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
    model_id=p_model_id,request_id=p_request_id,prompt_tokens=p_prompt_tokens,
    completion_tokens=p_completion_tokens,billed_usd=p_billed_usd,analyzed_at=now()
    where id=p_assessment_id;
  update public.shop_orders set receipt_status=v_state,
    status=case when v_state='matched' then 'verified' else 'waiting_verification' end,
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
revoke all on function public.shop_complete_receipt_assessment(uuid,jsonb,timestamptz,text,text,integer,integer,numeric,text) from public, anon, authenticated;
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

create or replace function public.shop_admin_activate_order_access(p_order_id uuid,p_token_hash text,p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid_token'; end if;
  if nullif(btrim(p_note),'') is null then raise exception 'note_required'; end if;
  perform 1 from public.shop_orders o where o.id=p_order_id and o.buyer_id is not null
    and o.status='waiting_verification' and o.proof_path is not null for update;
  if not found then raise exception 'invalid_status'; end if;
  update public.shop_order_access_links set revoked_at=now() where order_id=p_order_id and revoked_at is null;
  insert into public.shop_order_access_links(order_id,token_hash,source,created_by) values(p_order_id,p_token_hash,'admin_manual',auth.uid());
  update public.shop_orders set status='verified',verified_at=now(),verified_by=auth.uid(),access_status='active',
    manual_access_note=btrim(p_note) where id=p_order_id;
  insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'admin','manual_access_granted',
    jsonb_build_object('admin_id',auth.uid(),'note',btrim(p_note)));
end;
$$;
revoke all on function public.shop_admin_activate_order_access(uuid,text,text) from public,anon;
grant execute on function public.shop_admin_activate_order_access(uuid,text,text) to authenticated;

create or replace function public.shop_admin_set_money_status(p_order_id uuid,p_status text,p_note text,p_reference text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_order public.shop_orders%rowtype;
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if p_status not in ('confirmed','not_found') then raise exception 'invalid_status'; end if;
  select * into v_order from public.shop_orders o where o.id=p_order_id and o.buyer_id is not null for update;
  if not found or v_order.access_status not in ('active','expired','revoked') then raise exception 'invalid_status'; end if;
  update public.shop_orders set money_status=p_status,
    access_status=case when p_status='not_found' and access_status='active' then 'revoked' else access_status end,
    account_revoked_at=case when p_status='not_found' then coalesce(account_revoked_at,now()) else account_revoked_at end
    where id=p_order_id;
  if p_status='not_found' then update public.shop_order_access_links set revoked_at=coalesce(revoked_at,now()) where order_id=p_order_id; end if;
  insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'admin','money_reconciled',
    jsonb_build_object('status',p_status,'note',nullif(btrim(p_note),''),'reference',nullif(btrim(p_reference),''),'admin_id',auth.uid()));
end;
$$;
revoke all on function public.shop_admin_set_money_status(uuid,text,text,text) from public,anon;
grant execute on function public.shop_admin_set_money_status(uuid,text,text,text) to authenticated;

create or replace function public.shop_admin_revoke_order_access(p_order_id uuid,p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if nullif(btrim(p_note),'') is null then raise exception 'note_required'; end if;
  update public.shop_orders set access_status='revoked',account_revoked_at=coalesce(account_revoked_at,now()),manual_access_note=btrim(p_note)
    where id=p_order_id and buyer_id is not null and access_status='active';
  if not found then raise exception 'invalid_status'; end if;
  update public.shop_order_access_links set revoked_at=coalesce(revoked_at,now()) where order_id=p_order_id;
  insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'admin','order_access_revoked',
    jsonb_build_object('note',btrim(p_note),'admin_id',auth.uid()));
end;
$$;
revoke all on function public.shop_admin_revoke_order_access(uuid,text) from public,anon;
grant execute on function public.shop_admin_revoke_order_access(uuid,text) to authenticated;

create or replace function public.shop_buyer_open_order(p_order_id uuid,p_buyer_id uuid,p_link_hash text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.shop_orders%rowtype; v_days integer; v_now timestamptz:=now();
begin
  select * into v_order from public.shop_orders o where o.id=p_order_id for update;
  if not found or v_order.status<>'verified' or v_order.access_status<>'active' or v_order.account_revoked_at is not null then raise exception 'access_unavailable'; end if;
  if p_buyer_id is not null and p_buyer_id<>v_order.buyer_id then raise exception 'access_unavailable'; end if;
  if p_buyer_id is null and not exists(select 1 from public.shop_order_access_links l where l.order_id=p_order_id
    and l.token_hash=p_link_hash and l.revoked_at is null) then raise exception 'access_unavailable'; end if;
  if v_order.access_expires_at is not null and v_order.access_expires_at<=v_now then
    update public.shop_orders set access_status='expired' where id=p_order_id;
    insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'system','order_access_expired','{}'::jsonb);
    return jsonb_build_object('error','access_expired');
  end if;
  if v_order.access_started_at is null then
    select coalesce(v.duration_days,o.duration_days_snapshot) into v_days
      from public.shop_orders o left join public.shop_variants v on v.id=o.variant_id where o.id=p_order_id;
    if v_days is null then raise exception 'duration_unavailable'; end if;
    update public.shop_orders set access_started_at=v_now,access_expires_at=v_now+make_interval(days=>v_days) where id=p_order_id;
    v_order.access_started_at:=v_now; v_order.access_expires_at:=v_now+make_interval(days=>v_days);
  end if;
  insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'system','buyer_account_opened',
    jsonb_build_object('buyer_id',v_order.buyer_id,'access_expires_at',v_order.access_expires_at));
  return jsonb_build_object('account_id',v_order.account_id,'access_expires_at',v_order.access_expires_at,
    'order_code',v_order.order_code,'buyer_id',v_order.buyer_id);
end;
$$;
revoke all on function public.shop_buyer_open_order(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.shop_buyer_open_order(uuid,uuid,text) to service_role;

create or replace function public.shop_buyer_totp_context(p_order_id uuid,p_session_hash text,p_window_start_ms bigint,p_link_hash text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.shop_orders%rowtype; v_buyer uuid; v_received timestamptz:=clock_timestamp(); v_window timestamptz;
begin
  if p_session_hash is not null then
    select s.buyer_id into v_buyer from public.shop_buyer_sessions s where s.token_hash=p_session_hash and s.revoked_at is null and s.expires_at>now();
  end if;
  if v_buyer is not null then
    select * into v_order from public.shop_orders o where o.id=p_order_id and o.buyer_id=v_buyer for update;
  else
    select * into v_order from public.shop_orders o where o.id=p_order_id and exists(select 1 from public.shop_order_access_links l
      where l.order_id=o.id and l.token_hash=p_link_hash and l.revoked_at is null) for update;
    v_buyer:=v_order.buyer_id;
  end if;
  if not found or v_order.status<>'verified' or v_order.access_status<>'active' or v_order.account_revoked_at is not null
    or v_order.access_expires_at is null or v_order.access_expires_at<=now() then raise exception 'access_unavailable'; end if;
  if p_window_start_ms is null or p_window_start_ms>floor(extract(epoch from v_received)*1000)::bigint+30000
    or p_window_start_ms<floor(extract(epoch from v_received)*1000)::bigint-60000
    or p_window_start_ms%30000<>0 then raise exception 'invalid_window'; end if;
  v_window:=to_timestamp(p_window_start_ms/1000.0);
  return jsonb_build_object('account_id',v_order.account_id,'buyer_id',v_buyer,'window_start',v_window,
    'access_expires_at',v_order.access_expires_at,'server_now_ms',floor(extract(epoch from clock_timestamp())*1000)::bigint);
end;
$$;
revoke all on function public.shop_buyer_totp_context(uuid,text,bigint,text) from public,anon,authenticated;
grant execute on function public.shop_buyer_totp_context(uuid,text,bigint,text) to service_role;

create or replace function public.shop_record_buyer_totp_delivery(p_order_id uuid,p_session_hash text,p_window_start_ms bigint,p_link_hash text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_buyer uuid; v_order public.shop_orders%rowtype;
begin
  if p_session_hash is not null then
    select s.buyer_id into v_buyer from public.shop_buyer_sessions s where s.token_hash=p_session_hash and s.revoked_at is null and s.expires_at>now();
  end if;
  if v_buyer is not null then
    select * into v_order from public.shop_orders o where o.id=p_order_id and o.buyer_id=v_buyer for update;
  else
    select * into v_order from public.shop_orders o where o.id=p_order_id and exists(select 1 from public.shop_order_access_links l
      where l.order_id=o.id and l.token_hash=p_link_hash and l.revoked_at is null) for update;
    v_buyer:=v_order.buyer_id;
  end if;
  if not found or v_order.access_status<>'active' or v_order.access_expires_at<=now() or v_order.account_revoked_at is not null then raise exception 'access_unavailable'; end if;
  if p_window_start_ms>floor(extract(epoch from clock_timestamp())*1000)::bigint or p_window_start_ms<floor(extract(epoch from clock_timestamp())*1000)::bigint-30000 then raise exception 'invalid_window'; end if;
  if not exists(select 1 from public.shop_audit_logs l where l.order_id=p_order_id and l.action='totp_code_delivered'
    and l.detail->>'window_start_ms'=p_window_start_ms::text) then
    insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'system','totp_code_delivered',
      jsonb_build_object('window_start_ms',p_window_start_ms,'buyer_id',v_buyer));
  end if;
end;
$$;
revoke all on function public.shop_record_buyer_totp_delivery(uuid,text,bigint,text) from public,anon,authenticated;
grant execute on function public.shop_record_buyer_totp_delivery(uuid,text,bigint,text) to service_role;

create or replace function public.shop_audit_buyer_password_view(p_buyer_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'unauthorized'; end if;
  if not exists(select 1 from public.shop_buyers where id=p_buyer_id) then raise exception 'buyer_not_found'; end if;
  insert into public.shop_audit_logs(order_id,actor,action,detail)
    values(null,'admin','buyer_password_viewed',jsonb_build_object('buyer_id',p_buyer_id,'admin_id',auth.uid()));
end;
$$;
revoke all on function public.shop_audit_buyer_password_view(uuid) from public,anon;
grant execute on function public.shop_audit_buyer_password_view(uuid) to authenticated;

create or replace function public.shop_record_buyer_otp_copy(
  p_order_id uuid,p_session_hash text,p_window_start_ms bigint,p_copy_event_id uuid,p_link_hash text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_buyer uuid; v_order public.shop_orders%rowtype; v_name text; v_phone text; v_email text; v_inserted uuid;
begin
  if p_session_hash is not null then
    select s.buyer_id into v_buyer from public.shop_buyer_sessions s
      where s.token_hash=p_session_hash and s.revoked_at is null and s.expires_at>now();
  end if;
  if v_buyer is not null then
    select * into v_order from public.shop_orders o where o.id=p_order_id and o.buyer_id=v_buyer for update;
  else
    select * into v_order from public.shop_orders o where o.id=p_order_id and exists(select 1 from public.shop_order_access_links l
      where l.order_id=o.id and l.token_hash=p_link_hash and l.revoked_at is null) for update;
    v_buyer:=v_order.buyer_id;
  end if;
  if not found or v_order.access_status<>'active' or v_order.access_expires_at<=now()
    or v_order.account_revoked_at is not null then return jsonb_build_object('state','unavailable'); end if;
  if not exists(select 1 from public.shop_audit_logs l where l.order_id=p_order_id and l.action='totp_code_delivered'
    and l.detail->>'window_start_ms'=p_window_start_ms::text) then return jsonb_build_object('state','unavailable'); end if;
  if exists(select 1 from public.shop_audit_logs l where l.action='otp_copy_reported' and l.detail->>'copy_event_id'=p_copy_event_id::text) then
    return jsonb_build_object('state','duplicate');
  end if;
  if not public.shop_rate_check('otp-copy:buyer:'||p_order_id::text,60,60) then return jsonb_build_object('state','rate_limited'); end if;
  select b.whatsapp into v_phone from public.shop_buyers b where b.id=v_buyer;
  v_phone:=coalesce(v_phone,v_order.buyer_phone);
  select a.email into v_email from public.shop_accounts a where a.id=v_order.account_id;
  v_name:=v_order.buyer_name;
  insert into public.shop_audit_logs(order_id,actor,action,detail) values(p_order_id,'system','otp_copy_reported',
    jsonb_build_object('copy_event_id',p_copy_event_id,'source','buyer','window_start_ms',p_window_start_ms))
    on conflict ((detail->>'copy_event_id')) where action='otp_copy_reported' do nothing returning id into v_inserted;
  if v_inserted is null then return jsonb_build_object('state','duplicate'); end if;
  return jsonb_build_object('state','recorded','buyer_name',coalesce(nullif(btrim(v_name),''),'Pembeli'),
    'buyer_phone',coalesce(nullif(btrim(v_phone),''),'tidak tersedia'),'account_email',v_email,'received_at',clock_timestamp());
end;
$$;
revoke all on function public.shop_record_buyer_otp_copy(uuid,text,bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.shop_record_buyer_otp_copy(uuid,text,bigint,uuid,text) to service_role;

commit;
