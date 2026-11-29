-- Persist the full Explore itinerary on the actual ride request so both
-- Passenger and Driver workspaces see the same ordered stop list.
ALTER TABLE public.ride_requests
  ADD COLUMN IF NOT EXISTS route_stops jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'ride_requests_route_stops_array_check'
      AND conrelid = 'public.ride_requests'::regclass
  ) THEN
    ALTER TABLE public.ride_requests
      ADD CONSTRAINT ride_requests_route_stops_array_check
      CHECK (
        jsonb_typeof(route_stops) = 'array'
        AND jsonb_array_length(route_stops) <= 10
      );
  END IF;
END;
$migration$;
