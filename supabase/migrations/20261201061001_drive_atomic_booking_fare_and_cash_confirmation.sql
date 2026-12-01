create or replace function private.drive_finalize_booking_fare_on_completion()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  q public.ride_requests%rowtype;
  total_seats integer;
  passenger_count integer;
  idx integer := 0;
  assigned numeric := 0;
  share numeric;
  item record;
begin
  if new.status <> 'completed' or new.actual_fare is not null then return new; end if;
  select * into q from public.ride_requests where id=new.request_id;
  if not found or q.estimated_fare is null or q.estimated_fare not between 1 and 100000 then
    raise exception 'A valid booking fare is required before trip completion';
  end if;
  select coalesce(sum(seats),0),count(*) into total_seats,passenger_count from public.ride_passengers where ride_id=new.id;
  if total_seats < 1 or passenger_count < 1 then raise exception 'Ride has no passenger fare shares'; end if;
  new.actual_fare:=round(q.estimated_fare,2);
  new.actual_fare_breakdown:=jsonb_build_object('fareSource','server_calculated_booking_estimate','distanceSource','server_route_estimate','distanceKm',q.estimated_distance_km,'durationMinutes',q.estimated_duration_minutes,'estimatedFare',new.actual_fare,'gpsRequired',false);
  for item in select passenger_id,seats from public.ride_passengers where ride_id=new.id order by created_at,passenger_id loop
    idx:=idx+1;
    if idx=passenger_count then share:=new.actual_fare-assigned;
    else share:=round(new.actual_fare*item.seats::numeric/total_seats,2); assigned:=assigned+share; end if;
    update public.ride_passengers set fare_share=share where ride_id=new.id and passenger_id=item.passenger_id;
  end loop;
  return new;
end; $$;
revoke all on function private.drive_finalize_booking_fare_on_completion() from public,anon,authenticated;
drop trigger if exists drive_z_finalize_booking_fare on public.rides;
create trigger drive_z_finalize_booking_fare before update of status on public.rides for each row execute function private.drive_finalize_booking_fare_on_completion();

create or replace function private.drive_prepare_selected_cash_on_completion()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='completed' and new.actual_fare is not null then
    insert into public.payments(user_id,ride_id,amount,currency,method,status,base_amount_bdt,exchange_rate,rate_fetched_at,gateway_payload)
    select rp.passenger_id,new.id,rp.fare_share,'BDT','cash','pending',rp.fare_share,1,now(),'{}'::jsonb
    from public.ride_passengers rp join public.ride_requests q on q.id=new.request_id
    where rp.ride_id=new.id and q.payment_method='cash' and rp.fare_share>=1
    on conflict do nothing;
  end if;
  return new;
end; $$;
revoke all on function private.drive_prepare_selected_cash_on_completion() from public,anon,authenticated;
drop trigger if exists drive_z_prepare_selected_cash on public.rides;
create trigger drive_z_prepare_selected_cash after update of status on public.rides for each row execute function private.drive_prepare_selected_cash_on_completion();

-- Recover previously completed rides using only their stored booking fare.
do $$
declare prior_claims text:=current_setting('request.jwt.claims',true); prior_role text:=current_setting('request.jwt.claim.role',true);
begin
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform set_config('request.jwt.claim.role','service_role',true);
  update public.rides set status=status where status='completed' and actual_fare is null
    and exists(select 1 from public.ride_requests q where q.id=rides.request_id and q.estimated_fare between 1 and 100000)
    and exists(select 1 from public.ride_passengers rp where rp.ride_id=rides.id and rp.seats>0);
  perform set_config('request.jwt.claims',coalesce(prior_claims,''),true);
  perform set_config('request.jwt.claim.role',coalesce(prior_role,''),true);
end; $$;

-- Cash receipt is an explicit confirmation by the assigned driver; a customer report is not a prerequisite.
do $$
declare body text;
begin
  select pg_get_functiondef('private.drive_driver_confirm_cash_payment(uuid)'::regprocedure) into body;
  if position('The passenger has not reported paying cash yet' in body)>0 then
    body:=regexp_replace(body, '  if v_payment.gateway_payload->''cashCollection''->>''customerReportedPaid'' is distinct from ''true'' then[[:space:]]+raise exception ''The passenger has not reported paying cash yet'';[[:space:]]+end if;', '');
    if position('The passenger has not reported paying cash yet' in body)>0 then raise exception 'Cash confirmation guard patch did not match'; end if;
    execute body;
  end if;
end; $$;