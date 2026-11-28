-- Enrich private shared-trip links with the ride's vehicle and current driver position.
-- The high-entropy token remains the only public authorization; no profile data is exposed.
create or replace function private.drive_shared_trip(p_token_hash text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'destination', s.destination,
    'status', s.status,
    'startedAt', s.started_at,
    'expectedArrivalAt', s.expected_arrival_at,
    'currentLocation',
      case when s.current_lat is null or s.current_lng is null then null
      else jsonb_build_object('lat', s.current_lat, 'lng', s.current_lng, 'updatedAt', s.updated_at) end,
    'recentLocations', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object('lat', p.latitude, 'lng', p.longitude, 'recordedAt', p.recorded_at)
          order by p.recorded_at asc
        ),
        '[]'::jsonb
      )
      from (
        select latitude, longitude, recorded_at
        from public.safety_trip_locations
        where safety_trip_id = s.id
        order by recorded_at desc
        limit 50
      ) p
    ),
    'pickup',
      case when q.pickup_lat is null or q.pickup_lng is null then null
      else jsonb_build_object('lat', q.pickup_lat, 'lng', q.pickup_lng, 'label', q.pickup_label) end,
    'destinationPoint',
      case when q.destination_lat is null or q.destination_lng is null then null
      else jsonb_build_object('lat', q.destination_lat, 'lng', q.destination_lng, 'label', q.destination_label) end,
    'driverLocation', (
      select jsonb_build_object(
        'lat', tl.latitude,
        'lng', tl.longitude,
        'updatedAt', tl.recorded_at
      )
      from public.trip_locations tl
      where tl.ride_id = s.ride_id
      order by tl.recorded_at desc
      limit 1
    ),
    'vehicleType', q.requested_vehicle,
    'rideStatus', r.status,
    'warnings', s.warnings,
    'lastUpdatedAt', s.updated_at,
    'shareExpiresAt', sh.expires_at,
    'privacyNote', 'Private trip details and location are visible to anyone holding this link until the ride ends or the link expires. Share it only with trusted contacts.'
  )
  from public.trip_shares sh
  join public.safety_trip_sessions s on s.id = sh.safety_trip_id
  left join public.rides r on r.id = s.ride_id
  left join public.ride_requests q on q.id = coalesce(s.ride_request_id, r.request_id)
  where sh.token_hash = p_token_hash
    and sh.expires_at > now()
    and s.status <> 'COMPLETED'
  limit 1;
$$;

revoke all on function private.drive_shared_trip(text) from public, anon, authenticated;
grant execute on function private.drive_shared_trip(text) to anon, authenticated;
