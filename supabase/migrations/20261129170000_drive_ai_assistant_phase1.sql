-- DRIVE AI Phase 1: per-user inference guardrails and route-compatible shared-ride discovery.
CREATE TABLE IF NOT EXISTS public.drive_ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.drive_ai_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.drive_ai_usage FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS drive_ai_usage_user_created_idx
  ON public.drive_ai_usage(user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.drive_consume_ai_request()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_minute_count integer := 0;
  v_day_count integer := 0;
BEGIN
  IF v_user IS NULL OR private.drive_role() <> 'passenger'::public.drive_role THEN
    RAISE EXCEPTION 'Passenger authentication required';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user::text, 0));

  SELECT
    count(*) FILTER (WHERE created_at >= now() - interval '1 minute')::integer,
    count(*)::integer
  INTO v_minute_count, v_day_count
  FROM public.drive_ai_usage
  WHERE user_id = v_user
    AND created_at >= now() - interval '24 hours';

  IF v_minute_count >= 5 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'minute_limit',
      'retryAfterSeconds', 60
    );
  END IF;

  IF v_day_count >= 40 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'daily_limit',
      'retryAfterSeconds', null
    );
  END IF;

  INSERT INTO public.drive_ai_usage(user_id) VALUES (v_user);

  RETURN jsonb_build_object(
    'allowed', true,
    'requestsLast24Hours', v_day_count + 1,
    'dailyLimit', 40
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.drive_consume_ai_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drive_consume_ai_request() TO authenticated;

CREATE OR REPLACE FUNCTION public.drive_find_shared_ride_matches(
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision,
  p_vehicle_type text DEFAULT NULL,
  p_max_pickup_distance_km numeric DEFAULT 3.0,
  p_max_destination_distance_km numeric DEFAULT 3.0
)
RETURNS TABLE(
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
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL OR private.drive_role() <> 'passenger'::public.drive_role THEN
    RAISE EXCEPTION 'Passenger authentication required';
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

  IF p_vehicle_type IS NOT NULL AND p_vehicle_type NOT IN ('car', 'bike', 'cng') THEN
    RAISE EXCEPTION 'Unsupported vehicle type';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT
      r.id AS candidate_ride_id,
      q.pickup_label AS candidate_pickup_label,
      q.destination_label AS candidate_destination_label,
      q.requested_vehicle AS candidate_vehicle_type,
      q.estimated_fare AS candidate_estimated_fare,
      q.estimated_distance_km AS candidate_distance_km,
      q.estimated_duration_minutes AS candidate_eta,
      q.created_at AS candidate_created_at,
      COALESCE(used.seats_used, 0) AS seats_used,
      GREATEST(0, r.seat_capacity - COALESCE(used.seats_used, 0)) AS seats_left,
      6371.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0,
        sin(radians(q.pickup_lat - p_pickup_lat) / 2.0) ^ 2
        + cos(radians(p_pickup_lat)) * cos(radians(q.pickup_lat))
        * sin(radians(q.pickup_lng - p_pickup_lng) / 2.0) ^ 2
      )))) AS pickup_km,
      6371.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0,
        sin(radians(q.destination_lat - p_destination_lat) / 2.0) ^ 2
        + cos(radians(p_destination_lat)) * cos(radians(q.destination_lat))
        * sin(radians(q.destination_lng - p_destination_lng) / 2.0) ^ 2
      )))) AS destination_km
    FROM public.rides r
    JOIN public.ride_requests q ON q.id = r.request_id
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(rp.seats), 0)::integer AS seats_used
      FROM public.ride_passengers rp
      WHERE rp.ride_id = r.id
    ) used ON true
    WHERE q.is_shared IS TRUE
      AND q.status = 'matched'::public.drive_ride_status
      AND r.status = 'matched'::public.drive_ride_status
      AND q.passenger_id <> v_user
      AND (p_vehicle_type IS NULL OR q.requested_vehicle = p_vehicle_type)
      AND NOT EXISTS (
        SELECT 1 FROM public.ride_passengers rp
        WHERE rp.ride_id = r.id AND rp.passenger_id = v_user
      )
  )
  SELECT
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
    round(c.candidate_estimated_fare / GREATEST(1, c.seats_used + 1), 2),
    c.candidate_created_at
  FROM candidates c
  WHERE c.seats_left > 0
    AND c.pickup_km <= least(10.0, greatest(0.5, COALESCE(p_max_pickup_distance_km, 3.0)))
    AND c.destination_km <= least(10.0, greatest(0.5, COALESCE(p_max_destination_distance_km, 3.0)))
  ORDER BY (c.pickup_km + c.destination_km) ASC, c.candidate_created_at DESC
  LIMIT 10;
END;
$function$;

REVOKE ALL ON FUNCTION public.drive_find_shared_ride_matches(
  double precision, double precision, double precision, double precision, text, numeric, numeric
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drive_find_shared_ride_matches(
  double precision, double precision, double precision, double precision, text, numeric, numeric
) TO authenticated;

CREATE OR REPLACE FUNCTION private.drive_join_shared_ride_with_route(
  p_ride_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision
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

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shared ride not found';
  END IF;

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

CREATE OR REPLACE FUNCTION public.drive_join_shared_ride_with_route(
  p_ride_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_lat double precision,
  p_destination_lng double precision
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT private.drive_join_shared_ride_with_route(
    p_ride_id, p_pickup_lat, p_pickup_lng, p_destination_lat, p_destination_lng
  );
$function$;

REVOKE ALL ON FUNCTION public.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drive_join_shared_ride_with_route(
  uuid, double precision, double precision, double precision, double precision
) TO authenticated;
