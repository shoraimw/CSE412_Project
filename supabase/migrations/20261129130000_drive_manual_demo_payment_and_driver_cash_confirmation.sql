begin;

-- Return only pending cash collections for rides assigned to the signed-in Driver.
-- The function is SECURITY DEFINER because Drivers must not receive direct
-- SELECT access to passenger payment records.
create or replace function private.drive_driver_cash_payments()
returns table(
  payment_id uuid,
  ride_id uuid,
  passenger_id uuid,
  passenger_name text,
  amount numeric,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_driver uuid := auth.uid();
begin
  if v_driver is null or private.drive_role() <> 'driver'::public.drive_role then
    raise exception 'Driver authentication required';
  end if;

  return query
  select p.id,p.ride_id,p.user_id,coalesce(nullif(trim(pr.full_name),''),'Passenger'),p.amount,p.created_at
  from public.payments p
  join public.rides r on r.id=p.ride_id
  left join public.profiles pr on pr.id=p.user_id
  where r.driver_id=v_driver
    and r.status='completed'::public.drive_ride_status
    and p.method='cash'
    and p.status='pending'
    and exists(
      select 1 from public.ride_passengers rp
      where rp.ride_id=r.id and rp.passenger_id=p.user_id
    )
  order by p.created_at asc;
end;
$function$;

create or replace function private.drive_driver_confirm_cash_payment(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_driver uuid := auth.uid();
  v_payment public.payments%rowtype;
  v_receipt text;
  v_now timestamptz := now();
begin
  if v_driver is null or private.drive_role() <> 'driver'::public.drive_role then
    raise exception 'Driver authentication required';
  end if;
  if p_payment_id is null then raise exception 'Payment reference is required'; end if;

  select p.* into v_payment
  from public.payments p
  join public.rides r on r.id=p.ride_id
  where p.id=p_payment_id
    and p.method='cash'
    and r.driver_id=v_driver
    and r.status='completed'::public.drive_ride_status
    and exists(
      select 1 from public.ride_passengers rp
      where rp.ride_id=r.id and rp.passenger_id=p.user_id
    )
  for update of p;

  if not found then
    raise exception 'Cash payment not found for a completed ride assigned to this Driver';
  end if;

  if v_payment.status='paid' then
    return jsonb_build_object(
      'paymentId',v_payment.id,'rideId',v_payment.ride_id,
      'status','paid','amount',v_payment.amount,
      'receiptNumber',v_payment.receipt_number,'alreadyConfirmed',true
    );
  end if;
  if v_payment.status<>'pending' then
    raise exception 'Only a pending cash payment can be confirmed';
  end if;

  v_receipt:='DRIVE-CASH-'||to_char(v_now,'YYYYMMDD')||'-'
    ||upper(substr(replace(extensions.gen_random_uuid()::text,'-',''),1,8));

  update public.payments
  set status='paid',
      receipt_number=coalesce(receipt_number,v_receipt),
      paid_at=v_now,
      updated_at=v_now,
      gateway_payload=coalesce(gateway_payload,'{}'::jsonb)
        ||jsonb_build_object('cashCollection',jsonb_build_object(
          'confirmedByDriver',v_driver,
          'confirmedAt',v_now,
          'confirmationType','driver_cash_received'
        ))
  where id=v_payment.id
  returning * into v_payment;

  insert into public.notifications(user_id,title,body,type,entity_id)
  values(
    v_payment.user_id,
    'Cash payment confirmed',
    'Your Driver confirmed receiving ৳'||to_char(v_payment.amount,'FM999999990.00')||' in cash. Receipt: '||v_payment.receipt_number,
    'payment_paid',
    v_payment.id
  )
  on conflict (user_id,type,entity_id) where entity_id is not null
  do update set
    title=excluded.title,
    body=excluded.body,
    read_at=null,
    created_at=now();

  return jsonb_build_object(
    'paymentId',v_payment.id,
    'rideId',v_payment.ride_id,
    'status',v_payment.status,
    'amount',v_payment.amount,
    'receiptNumber',v_payment.receipt_number,
    'alreadyConfirmed',false
  );
end;
$function$;

-- PostgREST exposes only the invoker-security wrappers below.
create or replace function public.drive_driver_cash_payments()
returns table(
  payment_id uuid,
  ride_id uuid,
  passenger_id uuid,
  passenger_name text,
  amount numeric,
  created_at timestamptz
)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.drive_driver_cash_payments();
$function$;

create or replace function public.drive_driver_confirm_cash_payment(p_payment_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.drive_driver_confirm_cash_payment(p_payment_id);
$function$;

grant usage on schema private to authenticated;
revoke all on function private.drive_driver_cash_payments() from public,anon,authenticated;
revoke all on function private.drive_driver_confirm_cash_payment(uuid) from public,anon,authenticated;
grant execute on function private.drive_driver_cash_payments() to authenticated;
grant execute on function private.drive_driver_confirm_cash_payment(uuid) to authenticated;
revoke all on function public.drive_driver_cash_payments() from public,anon;
revoke all on function public.drive_driver_confirm_cash_payment(uuid) from public,anon;
grant execute on function public.drive_driver_cash_payments() to authenticated;
grant execute on function public.drive_driver_confirm_cash_payment(uuid) to authenticated;

commit;