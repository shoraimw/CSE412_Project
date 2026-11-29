-- Enforce the requested vehicle type again at the atomic shared-ride join boundary.
DROP FUNCTION IF EXISTS public.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision
);
DROP FUNCTION IF EXISTS private.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision
);

CREATE OR REPLACE FUNCTION private.drive_join_shared_ride_with_route(
  p_ride_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision,
  p_vehicle_type text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_ride public.rides%rowtype;
  v_request public.ride_requests%rowtype;
  v_pickup_km double precision;
  v_destination_km double precision;
BEGIN
  IF v_user IS NULL OR private.drive_role() <> 'passenger'::public.drive_role THEN
    RAISE EXCEPTION 'Passenger authentication required';
  END IF;
  IF p_vehicle_type NOT IN ('car', 'bike', 'cng') THEN
    RAISE EXCEPTION 'Unsupported vehicle type';
  END IF;
  IF p_pickup_lat IS NULL OR p_pickup_lng IS NULL
    OR p_destination_lat IS NULL OR p_destination_lng IS NULL
    OR p_pickup_lat NOT BETWEEN -90 AND 90
    OR p_destination_lat NOT BETWEEN -90 AND 90
    OR p_pickup_lng NOT BETWEEN -180 AND 180
    OR p_destination_lng NOT BETWEEN -180 AND 180
  THEN
    RAISE EXCEPTION 'Valid pickup and destination coordinates are required';
  END IF;

  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = p_ride_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shared ride not found'; END IF;

  SELECT * INTO v_request
  FROM public.ride_requests
  WHERE id = v_ride.request_id;
  IF NOT FOUND OR v_request.is_shared IS DISTINCT FROM true
    OR v_request.status <> 'matched'::public.drive_ride_status
    OR v_ride.status <> 'matched'::public.drive_ride_status
  THEN
    RAISE EXCEPTION 'This shared ride is no longer accepting passengers';
  END IF;
  IF v_request.passenger_id = v_user THEN
    RAISE EXCEPTION 'You are already the ride owner';
  END IF;
  IF v_request.requested_vehicle IS DISTINCT FROM p_vehicle_type THEN
    RAISE EXCEPTION 'This shared ride uses a different vehicle type';
  END IF;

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

  IF v_pickup_km > 3.0 OR v_destination_km > 3.0 THEN
    RAISE EXCEPTION 'This ride is not route-compatible. Pickup and destination must each be within 3 km.';
  END IF;

  RETURN private.drive_join_shared_ride(p_ride_id);
END;
$function$;

GRANT EXECUTE ON FUNCTION private.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision, text
) TO authenticated;

CREATE OR REPLACE FUNCTION public.drive_join_shared_ride_with_route(
  p_ride_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision,
  p_vehicle_type text
)
RETURNS jsonb
LANGUAGE sql
SET search_path TO ''
AS $function$
  SELECT private.drive_join_shared_ride_with_route(
    p_ride_id, p_pickup_lat, p_pickup_lng, p_destination_lat, p_destination_lng, p_vehicle_type
  );
$function$;
REVOKE ALL ON FUNCTION public.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision, text
) TO authenticated;
