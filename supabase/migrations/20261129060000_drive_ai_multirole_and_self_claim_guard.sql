begin;

-- Driver and vehicle-owner accounts are also customers. Keep their own role
-- and verification workflow intact while allowing customer ride actions.
create or replace function private.drive_find_shared_ride_matches(
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision,
  p_vehicle_type text default null,
  p_max_pickup_distance_km numeric default 3.0,
  p_max_destination_distance_km numeric default 3.0
)
returns table(
  ride_id uuid,
  pickup_label text,
  destination_label text,
  vehicle_type text,
  estimated_fare numeric,
  distance_km numeric,
  eta_minutes integer,
  seats_available integer,
  pickup_distance_km numeric,
  destination_distance_km numeric,
  estimated_share numeric,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or private.drive_role() not in (
    'passenger'::public.drive_role,
    'driver'::public.drive_role,
    'vehicle_owner'::public.drive_role
  ) then
    raise exception 'An active DRIVE customer-capable account is required';
  end if;

  if p_pickup_lat is null or p_pickup_lng is null
    or p_destination_lat is null or p_destination_lng is null
    or p_pickup_lat not between -90 and 90
    or p_destination_lat not between -90 and 90
    or p_pickup_lng not between -180 and 180
    or p_destination_lng not between -180 and 180
  then
    raise exception 'Valid pickup and destination coordinates are required';
  end if;

  if p_vehicle_type is not null and p_vehicle_type not in ('car', 'bike', 'cng') then
    raise exception 'Unsupported vehicle type';
  end if;

  return query
  with candidates as (
    select
      r.id as candidate_ride_id,
      q.pickup_label as candidate_pickup_label,
      q.destination_label as candidate_destination_label,
      q.requested_vehicle as candidate_vehicle_type,
      q.estimated_fare as candidate_estimated_fare,
      q.estimated_distance_km as candidate_distance_km,
      q.estimated_duration_minutes as candidate_eta,
      q.created_at as candidate_created_at,
      coalesce(used.seats_used, 0) as seats_used,
      greatest(0, r.seat_capacity - coalesce(used.seats_used, 0)) as seats_left,
      6371.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0,
        sin(radians(q.pickup_lat - p_pickup_lat) / 2.0) ^ 2
        + cos(radians(p_pickup_lat)) * cos(radians(q.pickup_lat))
        * sin(radians(q.pickup_lng - p_pickup_lng) / 2.0) ^ 2
      )))) as pickup_km,
      6371.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0,
        sin(radians(q.destination_lat - p_destination_lat) / 2.0) ^ 2
        + cos(radians(p_destination_lat)) * cos(radians(q.destination_lat))
        * sin(radians(q.destination_lng - p_destination_lng) / 2.0) ^ 2
      )))) as destination_km
    from public.rides r
    join public.ride_requests q on q.id = r.request_id
    left join lateral (
      select coalesce(sum(rp.seats), 0)::integer as seats_used
      from public.ride_passengers rp
      where rp.ride_id = r.id
    ) used on true
    where q.is_shared is true
      and q.status = 'matched'::public.drive_ride_status
      and r.status = 'matched'::public.drive_ride_status
      and q.passenger_id <> v_user
      and (p_vehicle_type is null or q.requested_vehicle = p_vehicle_type)
      and not exists (
        select 1
        from public.ride_passengers rp
        where rp.ride_id = r.id and rp.passenger_id = v_user
      )
  )
  select
    c.candidate_ride_id,
    c.candidate_pickup_label,
    c.candidate_destination_label,
    c.candidate_vehicle_type,
    c.candidate_estimated_fare,
    c.candidate_distance_km,
    c.candidate_eta,
    c.seats_left,
    round(c.pickup_km::numeric, 2),
    round(c.destination_km::numeric, 2),
    round(c.candidate_estimated_fare / greatest(1, c.seats_used + 1), 2),
    c.candidate_created_at
  from candidates c
  where c.seats_left > 0
    and c.pickup_km <= least(10.0, greatest(0.5, coalesce(p_max_pickup_distance_km, 3.0)))
    and c.destination_km <= least(10.0, greatest(0.5, coalesce(p_max_destination_distance_km, 3.0)))
  order by (c.pickup_km + c.destination_km) asc, c.candidate_created_at desc
  limit 10;
end;
$function$;

create or replace function private.drive_join_shared_ride(p_ride_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_ride public.rides%rowtype;
  v_request public.ride_requests%rowtype;
  v_used integer;
  v_remaining integer;
  v_share numeric;
begin
  if v_user is null or private.drive_role() not in (
    'passenger'::public.drive_role,
    'driver'::public.drive_role,
    'vehicle_owner'::public.drive_role
  ) then
    raise exception 'An active DRIVE customer-capable account is required';
  end if;

  select * into v_ride from public.rides where id = p_ride_id for update;
  if not found then raise exception 'Shared ride not found'; end if;

  select * into v_request from public.ride_requests where id = v_ride.request_id;
  if not found or v_request.is_shared is distinct from true
     or v_request.status <> 'matched'::public.drive_ride_status
     or v_ride.status <> 'matched'::public.drive_ride_status then
    raise exception 'This shared ride is no longer accepting passengers';
  end if;

  if v_request.passenger_id = v_user then raise exception 'You are already the ride owner'; end if;
  if exists(select 1 from public.ride_passengers where ride_id = p_ride_id and passenger_id = v_user) then
    raise exception 'You have already joined this ride';
  end if;

  select coalesce(sum(seats), 0)::integer into v_used
  from public.ride_passengers where ride_id = p_ride_id;
  v_remaining := v_ride.seat_capacity - v_used;
  if v_remaining <= 0 then raise exception 'This shared ride is full'; end if;

  insert into public.ride_passengers(ride_id, passenger_id, seats, fare_share)
  values(p_ride_id, v_user, 1, 0);

  v_share := round(v_request.estimated_fare::numeric / (v_used + 1), 2);
  update public.ride_passengers
    set fare_share = round(v_request.estimated_fare::numeric * seats::numeric / (v_used + 1), 2)
    where ride_id = p_ride_id;

  return jsonb_build_object(
    'rideId', p_ride_id, 'passengerFare', v_share, 'totalFare', v_request.estimated_fare,
    'seatsRemaining', greatest(0, v_remaining - 1), 'currency', 'BDT',
    'message', 'You joined the shared ride. Fare shares were recalculated.'
  );
end;
$function$;

create or replace function private.drive_join_shared_ride_with_route(
  p_ride_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision,
  p_vehicle_type text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_ride public.rides%rowtype;
  v_request public.ride_requests%rowtype;
  v_pickup_km double precision;
  v_destination_km double precision;
begin
  if v_user is null or private.drive_role() not in (
    'passenger'::public.drive_role,
    'driver'::public.drive_role,
    'vehicle_owner'::public.drive_role
  ) then
    raise exception 'An active DRIVE customer-capable account is required';
  end if;

  if p_vehicle_type not in ('car', 'bike', 'cng') then
    raise exception 'Unsupported vehicle type';
  end if;
  if p_pickup_lat is null or p_pickup_lng is null
    or p_destination_lat is null or p_destination_lng is null
    or p_pickup_lat not between -90 and 90
    or p_destination_lat not between -90 and 90
    or p_pickup_lng not between -180 and 180
    or p_destination_lng not between -180 and 180
  then
    raise exception 'Valid pickup and destination coordinates are required';
  end if;

  select * into v_ride from public.rides where id = p_ride_id for update;
  if not found then raise exception 'Shared ride not found'; end if;

  select * into v_request from public.ride_requests where id = v_ride.request_id;
  if not found or v_request.is_shared is distinct from true
    or v_request.status <> 'matched'::public.drive_ride_status
    or v_ride.status <> 'matched'::public.drive_ride_status
  then
    raise exception 'This shared ride is no longer accepting passengers';
  end if;
  if v_request.passenger_id = v_user then
    raise exception 'You are already the ride owner';
  end if;
  if v_request.requested_vehicle is distinct from p_vehicle_type then
    raise exception 'This shared ride uses a different vehicle type';
  end if;

  v_pickup_km := 6371.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0,
    sin(radians(v_request.pickup_lat - p_pickup_lat) / 2.0) ^ 2
    + cos(radians(p_pickup_lat)) * cos(radians(v_request.pickup_lat))
    * sin(radians(v_request.pickup_lng - p_pickup_lng) / 2.0) ^ 2
  ))));
  v_destination_km := 6371.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0,
    sin(radians(v_request.destination_lat - p_destination_lat) / 2.0) ^ 2
    + cos(radians(p_destination_lat)) * cos(radians(v_request.destination_lat))
    * sin(radians(v_request.destination_lng - p_destination_lng) / 2.0) ^ 2
  ))));

  if v_pickup_km > 3.0 or v_destination_km > 3.0 then
    raise exception 'This ride is not route-compatible. Pickup and destination must each be within 3 km.';
  end if;

  return private.drive_join_shared_ride(p_ride_id);
end;
$function$;

-- Drivers should never see their own customer request in the dispatch list.
create or replace function private.drive_nearby_ride_requests(p_radius_km double precision default 20)
returns setof public.ride_requests
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_driver uuid := auth.uid();
  v_location public.driver_locations%rowtype;
  v_vehicle text;
  v_radius double precision := greatest(1, least(coalesce(p_radius_km, 20), 20));
begin
  if v_driver is null then
    raise exception 'Authentication required';
  end if;
  if private.drive_role() <> 'driver'::public.drive_role then
    raise exception 'Driver role required';
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.id = v_driver
      and p.role = 'driver'::public.drive_role
      and p.is_verified = true
      and p.is_active = true
  ) then
    raise exception 'Verified active driver required';
  end if;

  select da.requested_vehicle_type into v_vehicle
  from public.driver_applications da
  where da.user_id = v_driver and da.status = 'approved';
  if v_vehicle is null then raise exception 'Approved driver application required'; end if;

  select dl.* into v_location
  from public.driver_locations dl
  where dl.driver_id = v_driver
    and dl.is_available = true
    and dl.updated_at >= now() - interval '2 minutes';
  if not found then return; end if;

  return query
  select q.*
  from public.ride_requests q
  cross join lateral (
    select 6371.0 * 2 * asin(sqrt(least(1.0, greatest(0.0,
      power(sin(radians(v_location.latitude - q.pickup_lat) / 2), 2)
      + cos(radians(q.pickup_lat)) * cos(radians(v_location.latitude))
      * power(sin(radians(v_location.longitude - q.pickup_lng) / 2), 2)
    )))) as distance_km
  ) distance
  where q.status = 'requested'::public.drive_ride_status
    and q.passenger_id <> v_driver
    and q.requested_vehicle = v_vehicle
    and distance.distance_km <= v_radius
  order by distance.distance_km asc, q.created_at asc
  limit 50;
end;
$function$;

-- Defence in depth: even a direct RPC call cannot turn a user's own
-- passenger request into a matched ride under that same authenticated user.
create or replace function private.drive_prevent_self_claim()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if old.status = 'requested'::public.drive_ride_status
    and new.status = 'matched'::public.drive_ride_status
    and old.passenger_id = (select auth.uid())
  then
    raise exception 'You cannot accept your own ride request.';
  end if;
  return new;
end;
$function$;

drop trigger if exists drive_prevent_self_claim on public.ride_requests;
create trigger drive_prevent_self_claim
before update of status on public.ride_requests
for each row
execute function private.drive_prevent_self_claim();

commit;