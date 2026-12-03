alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments
  add constraint payments_method_check
  check (method = any (array['bkash'::text, 'cash'::text]));

create or replace function private.drive_submit_payment_reference(p_payment_id uuid,p_reference text)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_user uuid:=auth.uid();
  v_reference text:=btrim(coalesce(p_reference,''));
  v_payment public.payments%rowtype;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if v_reference !~ '^[A-Za-z0-9_-]{6,64}$' then
    raise exception 'Transaction ID must contain 6 to 64 letters, numbers, underscores or hyphens';
  end if;
  if upper(v_reference) like 'DEMO-%' then
    raise exception 'Demo transaction IDs are disabled. Submit the real bKash transaction ID.';
  end if;
  select * into v_payment
  from public.payments
  where id=p_payment_id
    and user_id=v_user
    and status='pending'
    and lower(method)='bkash'
    and provider_reference is null
    and gateway_name is distinct from 'demo'
  for update;
  if not found then
    raise exception 'Payment not found, not eligible for bKash transaction proof, or a reference was already submitted';
  end if;
  update public.payments
    set provider_reference=v_reference,updated_at=now()
    where id=v_payment.id
    returning * into v_payment;
  return jsonb_build_object(
    'id',v_payment.id,
    'method',v_payment.method,
    'provider_reference',v_payment.provider_reference,
    'status',v_payment.status,
    'gateway_name',v_payment.gateway_name,
    'gateway_status',v_payment.gateway_status,
    'created_at',v_payment.created_at
  );
end;
$$;

create or replace function private.drive_switch_cash_to_bkash(p_payment_id uuid,p_demo boolean)
returns jsonb
language plpgsql
security definer
set search_path=''
as $$
declare
  v_driver uuid:=auth.uid();
  v_payment public.payments%rowtype;
begin
  if v_driver is null or private.drive_role() is distinct from 'driver'::public.drive_role then
    raise exception 'Driver authentication required';
  end if;
  if p_demo is distinct from false then
    raise exception 'Demo payments are disabled. Only real bKash transfers can be verified.';
  end if;
  select p.* into v_payment
  from public.payments p
  join public.rides r on r.id=p.ride_id
  where p.id=p_payment_id
    and r.driver_id=v_driver
    and r.status='completed'
    and exists(select 1 from public.ride_passengers rp where rp.ride_id=r.id and rp.passenger_id=p.user_id)
  for update of p;
  if not found
    or v_payment.method<>'cash'
    or v_payment.status<>'pending'
    or v_payment.provider_reference is not null
    or coalesce(v_payment.gateway_payload->'cashCollection'->>'customerReportedPaid','false')='true'
    or v_payment.gateway_payload->'cashCollection'->>'driverResponse' is not null then
    raise exception 'Only an unpaid cash collection without a cash report can be switched';
  end if;
  update public.payments
    set method='bkash',
        gateway_name=null,
        gateway_status=null,
        gateway_payload=coalesce(gateway_payload,'{}'::jsonb)
          ||jsonb_build_object('methodChangedByDriver',v_driver,'demoAuthorizedByDriver',null),
        updated_at=now()
    where id=v_payment.id
    returning * into v_payment;
  insert into public.notifications(user_id,title,body,type,entity_id)
    values(v_payment.user_id,'Payment method changed to bKash',
      'Your Driver selected bKash at your request. Open Trips to submit the real transaction ID for administrator verification.',
      'payment_method_changed',v_payment.id)
    on conflict(user_id,type,entity_id) where entity_id is not null
    do update set title=excluded.title,body=excluded.body,read_at=null,created_at=now();
  return jsonb_build_object('id',v_payment.id,'method',v_payment.method,'status',v_payment.status,'gateway_name',v_payment.gateway_name);
end;
$$;
