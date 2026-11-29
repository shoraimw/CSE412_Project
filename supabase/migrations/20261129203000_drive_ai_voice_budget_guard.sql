-- Separate voice-call limits keep three-minute Whisper uploads inside the
-- shared Workers AI free allocation while preserving normal text chat limits.
ALTER TABLE private.drive_ai_usage
  ADD COLUMN IF NOT EXISTS is_voice boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS drive_ai_usage_voice_created_idx
  ON private.drive_ai_usage(created_at DESC)
  WHERE is_voice IS TRUE;

CREATE OR REPLACE FUNCTION private.drive_consume_ai_voice_request()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_role text := coalesce(private.drive_role()::text, '');
  v_minute_count integer := 0;
  v_day_count integer := 0;
  v_global_day_count integer := 0;
  v_user_voice_count integer := 0;
  v_global_voice_count integer := 0;
BEGIN
  IF v_user IS NULL OR v_role NOT IN ('passenger', 'driver', 'vehicle_owner') THEN
    RAISE EXCEPTION 'An active DRIVE customer-capable account is required';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('drive-ai-global-24h', 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user::text, 0)
  );

  SELECT
    count(*) FILTER (WHERE created_at >= now() - interval '1 minute')::integer,
    count(*)::integer,
    count(*) FILTER (WHERE is_voice IS TRUE)::integer
  INTO v_minute_count, v_day_count, v_user_voice_count
  FROM private.drive_ai_usage
  WHERE user_id = v_user
    AND created_at >= now() - interval '24 hours';

  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE is_voice IS TRUE)::integer
  INTO v_global_day_count, v_global_voice_count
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
  IF v_user_voice_count >= 10 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'voice_daily_limit', 'voiceDailyLimit', 10);
  END IF;
  IF v_global_voice_count >= 50 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'voice_global_limit', 'globalVoiceDailyLimit', 50);
  END IF;

  INSERT INTO private.drive_ai_usage(user_id, is_voice) VALUES (v_user, true);

  RETURN jsonb_build_object(
    'allowed', true,
    'requestsLast24Hours', v_day_count + 1,
    'dailyLimit', 40,
    'voiceRequestsLast24Hours', v_user_voice_count + 1,
    'voiceDailyLimit', 10,
    'globalVoiceRequestsLast24Hours', v_global_voice_count + 1,
    'globalVoiceDailyLimit', 50
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.drive_consume_ai_voice_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.drive_consume_ai_voice_request() TO authenticated;

CREATE OR REPLACE FUNCTION public.drive_consume_ai_voice_request()
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT private.drive_consume_ai_voice_request();
$function$;

REVOKE ALL ON FUNCTION public.drive_consume_ai_voice_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.drive_consume_ai_voice_request() TO authenticated;
