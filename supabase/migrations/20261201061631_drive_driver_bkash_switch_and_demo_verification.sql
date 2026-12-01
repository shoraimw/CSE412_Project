-- Driver-approved payment-method change. Demo wallet payments are explicitly segregated.
create or replace function private.drive_switch_cash_to_bkash(p_payment_id uuid,p_demo boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_driver uuid:=auth.uid(); v_payment public.payments%rowtype;
begin
  if v_driver is null or private.drive_role() is distinct from 'driver'::public.drive_role then raise exception 'Driver authentication required'; end if;
  select p.* into v_payment from public.payments p join public.rides r on r.id=p.ride_id
    where p.id=p_payment_id and r.driver_id=v_driver and r.status='completed'
      and exists(select 1 from public.ride_passengers rp where rp.ride_id=r.id and rp.passenger_id=p.user_id)
    for update of p;
  if not found or v_payment.method<>'cash' or v_payment.status<>'pending' or v_payment.provider_reference is not null
    or coalesce(v_payment.gateway_payload->'cashCollection'->>'customerReportedPaid','false')='true'
    or v_payment.gateway_payload->'cashCollection'->>'driverResponse' is not null then
    raise exception 'Only an unpaid cash collection without a cash report can be switched';
  end if;
  update public.payments set method='bkash', gateway_name=case when p_demo is true then 'demo' else null end,
    gateway_status=case when p_demo is true then 'DEMO_PENDING' else null end,
    gateway_payload=coalesce(gateway_payload,'{}'::jsonb)||jsonb_build_object('methodChangedByDriver',v_driver,'demoAuthorizedByDriver',case when p_demo is true then v_driver else null end),
    updated_at=now() where id=v_payment.id returning * into v_payment;
  insert into public.notifications(user_id,title,body,type,entity_id)
    values(v_payment.user_id,case when p_demo is true then 'Demo bKash payment enabled' else 'Payment method changed to bKash' end,
      case when p_demo is true then 'Your Driver enabled a test-only payment. No money should be transferred. Submit a DEMO transaction ID in Trips.' else 'Your Driver selected bKash at your request. Open Trips to complete payment.' end,'payment_method_changed',v_payment.id)
    on conflict(user_id,type,entity_id) where entity_id is not null do update set title=excluded.title,body=excluded.body,read_at=null,created_at=now();
  return jsonb_build_object('id',v_payment.id,'method',v_payment.method,'status',v_payment.status,'gateway_name',v_payment.gateway_name);
end; $$;
create or replace function public.drive_switch_cash_to_bkash(p_payment_id uuid,p_demo boolean)
returns jsonb language sql security invoker set search_path='' as $$ select private.drive_switch_cash_to_bkash(p_payment_id,p_demo); $$;
revoke all on function private.drive_switch_cash_to_bkash(uuid,boolean) from public,anon,authenticated;
revoke all on function public.drive_switch_cash_to_bkash(uuid,boolean) from public,anon,authenticated;
grant execute on function private.drive_switch_cash_to_bkash(uuid,boolean) to authenticated;
grant execute on function public.drive_switch_cash_to_bkash(uuid,boolean) to authenticated;

-- Never let a normal client manufacture a demo authorization by inserting its own payment row.
create or replace function private.drive_reject_forged_demo_payment()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if current_user not in ('postgres','service_role') and (new.gateway_name='demo' or new.gateway_payload ? 'demoAuthorizedByDriver') then raise exception 'Demo payment must be authorized by the assigned driver'; end if;
  return new;
end; $$;
revoke all on function private.drive_reject_forged_demo_payment() from public,anon,authenticated;
drop trigger if exists drive_reject_forged_demo_payment on public.payments;
create trigger drive_reject_forged_demo_payment before insert on public.payments for each row execute function private.drive_reject_forged_demo_payment();

create or replace function private.drive_submit_payment_reference(p_payment_id uuid,p_reference text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_user uuid:=auth.uid(); v_reference text:=btrim(coalesce(p_reference,'')); v_payment public.payments%rowtype;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if v_reference !~ '^[A-Za-z0-9_-]{6,64}$' then raise exception 'Transaction ID must contain 6 to 64 letters, numbers, underscores or hyphens'; end if;
  select * into v_payment from public.payments where id=p_payment_id and user_id=v_user and status='pending' and lower(method) in ('bkash','nagad') and provider_reference is null for update;
  if not found then raise exception 'Payment not found, not eligible for transaction proof, or a reference was already submitted'; end if;
  if v_payment.gateway_name='demo' then
    if v_reference !~ '^DEMO-[A-Za-z0-9_-]{6,59}$' then raise exception 'For the academic demo use a unique DEMO- transaction ID. Do not enter a real transaction ID.'; end if;
    if not exists(select 1 from public.rides r where r.id=v_payment.ride_id and r.status='completed' and r.driver_id::text=v_payment.gateway_payload->>'demoAuthorizedByDriver') then raise exception 'Demo payment is not authorized'; end if;
    update public.payments set provider_reference=upper(v_reference),status='paid',gateway_status='DEMO_VERIFIED',paid_at=now(),updated_at=now(),
      receipt_number='DRIVE-DEMO-'||upper(replace(extensions.gen_random_uuid()::text,'-','')),
      gateway_payload=gateway_payload||jsonb_build_object('simulationOnly',true,'verificationType','demo_auto_verification')
      where id=v_payment.id returning * into v_payment;
  else
    if upper(v_reference) like 'DEMO-%' then raise exception 'Demo transaction IDs cannot be used for real payment verification'; end if;
    update public.payments set provider_reference=v_reference where id=v_payment.id returning * into v_payment;
  end if;
  return jsonb_build_object('id',v_payment.id,'method',v_payment.method,'provider_reference',v_payment.provider_reference,'status',v_payment.status,'gateway_name',v_payment.gateway_name,'gateway_status',v_payment.gateway_status,'created_at',v_payment.created_at);
end; $$;

create or replace function public.drive_notify_admin_payment_reference()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.provider_reference is distinct from old.provider_reference and new.provider_reference is not null then
    insert into public.notifications(user_id,title,body,type,entity_id)
    select p.id,case when new.gateway_name='demo' then 'Demo payment auto-verified' else 'Payment proof submitted' end,
      case when new.gateway_name='demo' then 'Academic simulation completed. No real money was transferred.' else 'A passenger submitted a '||upper(new.method)||' transaction ID for manual verification. Verify the transfer in the merchant account before marking it paid.' end,
      'payment_reference',new.id from public.profiles p where p.role='admin' and p.is_active=true
    on conflict(user_id,type,entity_id) where entity_id is not null do update set title=excluded.title,body=excluded.body,read_at=null,created_at=now();
  end if; return new;
end; $$;
create or replace function public.drive_notify_payment_user()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status is distinct from old.status then
    insert into public.notifications(user_id,title,body,type) values(new.user_id,
      case when new.gateway_name='demo' then 'Demo payment status' else 'Payment status update' end,
      case when new.gateway_name='demo' then 'Demo payment status: '||new.status||'. No real money transferred.' else 'Your payment status is now '||new.status||'.' end,'payment');
  end if; return new;
end; $$;

-- Keep unauthorized direct fare writes blocked even when the custom setting is absent.
do $$ declare body text; begin
  select pg_get_functiondef('public.drive_guard_transaction_state()'::regprocedure) into body;
  body:=replace(body,'v_fare_write boolean := current_setting(''drive.allow_fare_write'', true) = ''true'';','v_fare_write boolean := coalesce(current_setting(''drive.allow_fare_write'', true),''false'') = ''true'';');
  execute body;
end; $$;