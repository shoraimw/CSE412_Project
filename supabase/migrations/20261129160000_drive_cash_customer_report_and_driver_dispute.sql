begin;

-- Customer confirms that cash has been handed to the assigned Driver.
create or replace function private.drive_customer_report_cash_paid(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_payment public.payments%rowtype;
  v_driver uuid;
  v_now timestamptz := now();
begin
  if v_user is null then
    raise exception 'Customer authentication required';
  end if;
  if p_payment_id is null then
    raise exception 'Payment reference is required';
  end if;

  select p.* into v_payment
  from public.payments p
  join public.rides r on r.id = p.ride_id
  join public.ride_requests q on q.id = r.request_id
  where p.id = p_payment_id
    and p.user_id = v_user
    and p.method = 'cash'
    and p.status = 'pending'
    and (
      r.status = 'completed'
      or (
        r.status = 'cancelled'
        and q.cancellation_fee > 0
        and p.gateway_payload->>'purpose' = 'cancellation_fee'
        and p.amount = q.cancellation_fee
      )
    )
    and exists (
      select 1
      from public.ride_passengers rp
      where rp.ride_id = r.id
        and rp.passenger_id = v_user
    )
  for update of p;

  if not found then
    raise exception 'Pending cash payment for one of your completed trips was not found';
  end if;

  if coalesce(v_payment.gateway_payload->'cashCollection'->>'driverResponse', '') = 'not_received' then
    raise exception 'The Driver reported that cash was not received. DRIVE Admin must review this payment.';
  end if;

  select r.driver_id into v_driver
  from public.rides r
  where r.id = v_payment.ride_id;

  if v_driver is null then
    raise exception 'This trip does not have an assigned Driver';
  end if;

  if v_payment.gateway_payload->'cashCollection'->>'customerReportedPaid' = 'true' then
    return jsonb_build_object(
      'paymentId', v_payment.id,
      'driverId', v_driver,
      'status', v_payment.status,
      'alreadyReported', true
    );
  end if;

  update public.payments
  set gateway_payload = coalesce(gateway_payload, '{}'::jsonb)
        || jsonb_build_object(
          'cashCollection',
          coalesce(gateway_payload->'cashCollection', '{}'::jsonb)
            || jsonb_build_object(
              'customerReportedPaid', true,
              'customerReportedAt', v_now,
              'customerReportedBy', v_user
            )
        ),
      updated_at = v_now
  where id = v_payment.id;

  insert into public.notifications(user_id, title, body, type, entity_id)
  values (
    v_driver,
    'Customer says cash was paid',
    'The passenger says ৳' || to_char(v_payment.amount, 'FM999999990.00') ||
      ' was handed to you. Open your Driver dashboard and confirm whether you received the cash.',
    'cash_payment_customer_reported_paid',
    v_payment.id
  )
  on conflict (user_id, type, entity_id) where entity_id is not null
  do update set
    title = excluded.title,
    body = excluded.body,
    read_at = null,
    created_at = now();

  return jsonb_build_object(
    'paymentId', v_payment.id,
    'driverId', v_driver,
    'status', 'pending',
    'alreadyReported', false
  );
end;
$function$;

-- The assigned Driver sees whether the passenger has reported paying cash,
-- plus the Driver's response, without receiving direct access to payment rows.
drop function if exists public.drive_driver_cash_payments();
drop function if exists private.drive_driver_cash_payments();

create function private.drive_driver_cash_payments()
returns table(
  payment_id uuid,
  ride_id uuid,
  passenger_id uuid,
  passenger_name text,
  amount numeric,
  created_at timestamptz,
  customer_reported_paid boolean,
  driver_response text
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
  select
    p.id,
    p.ride_id,
    p.user_id,
    coalesce(nullif(trim(pr.full_name), ''), 'Passenger'),
    p.amount,
    p.created_at,
    coalesce(p.gateway_payload->'cashCollection'->>'customerReportedPaid', 'false') = 'true',
    p.gateway_payload->'cashCollection'->>'driverResponse'
  from public.payments p
  join public.rides r on r.id = p.ride_id
  join public.ride_requests q on q.id = r.request_id
  left join public.profiles pr on pr.id = p.user_id
  where r.driver_id = v_driver
    and p.method = 'cash'
    and p.status = 'pending'
    and (
      r.status = 'completed'
      or (
        r.status = 'cancelled'
        and q.cancellation_fee > 0
        and p.gateway_payload->>'purpose' = 'cancellation_fee'
        and p.amount = q.cancellation_fee
      )
    )
    and exists (
      select 1
      from public.ride_passengers rp
      where rp.ride_id = r.id
        and rp.passenger_id = p.user_id
    )
  order by p.created_at asc;
end;
$function$;

create function public.drive_driver_cash_payments()
returns table(
  payment_id uuid,
  ride_id uuid,
  passenger_id uuid,
  passenger_name text,
  amount numeric,
  created_at timestamptz,
  customer_reported_paid boolean,
  driver_response text
)
language sql
security invoker
set search_path = ''
as $function$
  select * from private.drive_driver_cash_payments();
$function$;

-- Driver can report non-receipt only after the customer says they paid.
-- The payment remains pending and is routed to all active administrators.
create or replace function private.drive_driver_report_cash_not_received(
  p_payment_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_driver uuid := auth.uid();
  v_payment public.payments%rowtype;
  v_now timestamptz := now();
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if v_driver is null or private.drive_role() <> 'driver'::public.drive_role then
    raise exception 'Driver authentication required';
  end if;
  if p_payment_id is null then
    raise exception 'Payment reference is required';
  end if;
  if length(coalesce(v_note, '')) > 500 then
    raise exception 'The note must be 500 characters or fewer';
  end if;

  select p.* into v_payment
  from public.payments p
  join public.rides r on r.id = p.ride_id
  join public.ride_requests q on q.id = r.request_id
  where p.id = p_payment_id
    and p.method = 'cash'
    and p.status = 'pending'
    and r.driver_id = v_driver
    and coalesce(p.gateway_payload->'cashCollection'->>'customerReportedPaid', 'false') = 'true'
    and (
      r.status = 'completed'
      or (
        r.status = 'cancelled'
        and q.cancellation_fee > 0
        and p.gateway_payload->>'purpose' = 'cancellation_fee'
        and p.amount = q.cancellation_fee
      )
    )
    and exists (
      select 1
      from public.ride_passengers rp
      where rp.ride_id = r.id
        and rp.passenger_id = p.user_id
    )
  for update of p;

  if not found then
    raise exception 'No customer-reported pending cash payment was found for a trip assigned to you';
  end if;

  if v_payment.gateway_payload->'cashCollection'->>'driverResponse' = 'not_received' then
    return jsonb_build_object(
      'paymentId', v_payment.id,
      'status', v_payment.status,
      'alreadyReported', true
    );
  end if;
  if v_payment.gateway_payload->'cashCollection'->>'driverResponse' = 'received' then
    raise exception 'This cash payment has already been confirmed as received';
  end if;

  update public.payments
  set gateway_payload = coalesce(gateway_payload, '{}'::jsonb)
        || jsonb_build_object(
          'cashCollection',
          coalesce(gateway_payload->'cashCollection', '{}'::jsonb)
            || jsonb_build_object(
              'driverResponse', 'not_received',
              'driverRespondedAt', v_now,
              'driverId', v_driver,
              'driverNote', v_note
            )
        ),
      updated_at = v_now
  where id = v_payment.id;

  insert into public.notifications(user_id, title, body, type, entity_id)
  select
    p.id,
    'Cash payment dispute requires review',
    'The assigned Driver reports not receiving ৳' ||
      to_char(v_payment.amount, 'FM999999990.00') ||
      ' for a completed trip. Review this item in Admin → Payments.',
    'cash_payment_disputed',
    v_payment.id
  from public.profiles p
  where p.role = 'admin'::public.drive_role
    and p.is_active = true
  on conflict (user_id, type, entity_id) where entity_id is not null
  do update set
    title = excluded.title,
    body = excluded.body,
    read_at = null,
    created_at = now();

  insert into public.notifications(user_id, title, body, type, entity_id)
  values (
    v_payment.user_id,
    'Cash payment sent for Admin review',
    'Your Driver reported that the cash was not received. DRIVE Admin has been notified and will review the payment. No further payment action is required while it is under review.',
    'cash_payment_disputed',
    v_payment.id
  )
  on conflict (user_id, type, entity_id) where entity_id is not null
  do update set
    title = excluded.title,
    body = excluded.body,
    read_at = null,
    created_at = now();

  return jsonb_build_object(
    'paymentId', v_payment.id,
    'status', 'pending',
    'adminNotified', true,
    'alreadyReported', false
  );
end;
$function$;

-- Keep the positive confirmation authoritative and preserve the customer report
-- in the payment audit metadata.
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
  if p_payment_id is null then
    raise exception 'Payment reference is required';
  end if;

  select p.* into v_payment
  from public.payments p
  join public.rides r on r.id = p.ride_id
  join public.ride_requests q on q.id = r.request_id
  where p.id = p_payment_id
    and p.method = 'cash'
    and r.driver_id = v_driver
    and (
      r.status = 'completed'
      or (
        r.status = 'cancelled'
        and q.cancellation_fee > 0
        and p.gateway_payload->>'purpose' = 'cancellation_fee'
        and p.amount = q.cancellation_fee
      )
    )
    and exists (
      select 1
      from public.ride_passengers rp
      where rp.ride_id = r.id
        and rp.passenger_id = p.user_id
    )
  for update of p;

  if not found then
    raise exception 'Cash payment not found for a completed ride or approved cancellation assigned to this Driver';
  end if;

  if v_payment.status = 'paid' then
    return jsonb_build_object(
      'paymentId', v_payment.id,
      'rideId', v_payment.ride_id,
      'status', 'paid',
      'amount', v_payment.amount,
      'receiptNumber', v_payment.receipt_number,
      'alreadyConfirmed', true
    );
  end if;
  if v_payment.status <> 'pending' then
    raise exception 'Only a pending cash payment can be confirmed';
  end if;
  if v_payment.gateway_payload->'cashCollection'->>'customerReportedPaid' is distinct from 'true' then
    raise exception 'The passenger has not reported paying cash yet';
  end if;
  if v_payment.gateway_payload->'cashCollection'->>'driverResponse' = 'not_received' then
    raise exception 'This payment was sent to DRIVE Admin for review';
  end if;

  v_receipt := 'DRIVE-CASH-' || to_char(v_now, 'YYYYMMDD') || '-' ||
    upper(substr(replace(extensions.gen_random_uuid()::text, '-', ''), 1, 8));

  update public.payments
  set status = 'paid',
      receipt_number = coalesce(receipt_number, v_receipt),
      paid_at = v_now,
      updated_at = v_now,
      gateway_payload = coalesce(gateway_payload, '{}'::jsonb)
        || jsonb_build_object(
          'cashCollection',
          coalesce(gateway_payload->'cashCollection', '{}'::jsonb)
            || jsonb_build_object(
              'confirmedByDriver', v_driver,
              'confirmedAt', v_now,
              'confirmationType', 'driver_cash_received',
              'driverResponse', 'received'
            )
        )
  where id = v_payment.id
  returning * into v_payment;

  insert into public.notifications(user_id, title, body, type, entity_id)
  values (
    v_payment.user_id,
    'Cash payment confirmed',
    'Your Driver confirmed receiving ৳' ||
      to_char(v_payment.amount, 'FM999999990.00') ||
      ' in cash. Receipt: ' || v_payment.receipt_number,
    'payment_paid',
    v_payment.id
  )
  on conflict (user_id, type, entity_id) where entity_id is not null
  do update set
    title = excluded.title,
    body = excluded.body,
    read_at = null,
    created_at = now();

  return jsonb_build_object(
    'paymentId', v_payment.id,
    'rideId', v_payment.ride_id,
    'status', v_payment.status,
    'amount', v_payment.amount,
    'receiptNumber', v_payment.receipt_number,
    'alreadyConfirmed', false
  );
end;
$function$;

create or replace function public.drive_customer_report_cash_paid(p_payment_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.drive_customer_report_cash_paid(p_payment_id);
$function$;

create or replace function public.drive_driver_report_cash_not_received(
  p_payment_id uuid,
  p_note text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.drive_driver_report_cash_not_received(p_payment_id, p_note);
$function$;

grant usage on schema private to authenticated;

revoke all on function private.drive_customer_report_cash_paid(uuid) from public, anon, authenticated;
revoke all on function private.drive_driver_cash_payments() from public, anon, authenticated;
revoke all on function private.drive_driver_report_cash_not_received(uuid, text) from public, anon, authenticated;
revoke all on function private.drive_driver_confirm_cash_payment(uuid) from public, anon, authenticated;

grant execute on function private.drive_customer_report_cash_paid(uuid) to authenticated;
grant execute on function private.drive_driver_cash_payments() to authenticated;
grant execute on function private.drive_driver_report_cash_not_received(uuid, text) to authenticated;
grant execute on function private.drive_driver_confirm_cash_payment(uuid) to authenticated;

revoke all on function public.drive_customer_report_cash_paid(uuid) from public, anon;
revoke all on function public.drive_driver_cash_payments() from public, anon;
revoke all on function public.drive_driver_report_cash_not_received(uuid, text) from public, anon;

grant execute on function public.drive_customer_report_cash_paid(uuid) to authenticated;
grant execute on function public.drive_driver_cash_payments() to authenticated;
grant execute on function public.drive_driver_report_cash_not_received(uuid, text) to authenticated;

commit;
