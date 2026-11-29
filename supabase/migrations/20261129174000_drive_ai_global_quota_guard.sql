-- Keep the shared Cloudflare Workers AI free allocation protected across all DRIVE customers.
CREATE OR REPLACE FUNCTION private.drive_consume_ai_request()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_minute_count integer := 0;
  v_day_count integer := 0;
  v_global_day_count integer := 0;
BEGIN
  IF v_user IS NULL OR private.drive_role() <> 'passenger'::public.drive_role THEN
    RAISE EXCEPTION 'Passenger authentication required';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user::text, 0));

  SELECT
    count(*) FILTER (WHERE created_at >= now() - interval '1 minute')::integer,
    count(*)::integer
  INTO v_minute_count, v_day_count
  FROM private.drive_ai_usage
  WHERE user_id = v_user
    AND created_at >= now() - interval '24 hours';

  SELECT count(*)::integer
  INTO v_global_day_count
  FROM private.drive_ai_usage
  WHERE created_at >= now() - interval '24 hours';

  IF v_minute_count >= 5 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'minute_limit', 'retryAfterSeconds', 60);
  END IF;

  IF v_day_count >= 40 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'daily_limit', 'retryAfterSeconds', null);
  END IF;

  IF v_global_day_count >= 200 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'global_limit', 'retryAfterSeconds', null);
  END IF;

  INSERT INTO private.drive_ai_usage(user_id) VALUES (v_user);
  RETURN jsonb_build_object(
    'allowed', true,
    'requestsLast24Hours', v_day_count + 1,
    'dailyLimit', 40,
    'globalRequestsLast24Hours', v_global_day_count + 1,
    'globalDailyLimit', 200
  );
END;
$function$;
GRANT EXECUTE ON FUNCTION private.drive_consume_ai_request() TO authenticated;
