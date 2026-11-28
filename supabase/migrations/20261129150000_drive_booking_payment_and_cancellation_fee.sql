-- Store the customer's selected ride payment method and snapshot the cancellation policy.
ALTER TABLE public.ride_requests
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'cash',
  ADD COLUMN IF NOT EXISTS cancellation_fee_percent numeric(5,2) NOT NULL DEFAULT 20;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ride_requests_payment_method_check'
      AND conrelid = 'public.ride_requests'::regclass
  ) THEN
    ALTER TABLE public.ride_requests
      ADD CONSTRAINT ride_requests_payment_method_check
      CHECK (payment_method IN ('bkash', 'cash'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ride_requests_cancellation_fee_percent_check'
      AND conrelid = 'public.ride_requests'::regclass
  ) THEN
    ALTER TABLE public.ride_requests
      ADD CONSTRAINT ride_requests_cancellation_fee_percent_check
      CHECK (cancellation_fee_percent >= 0 AND cancellation_fee_percent <= 100);
  END IF;
END;
$$;

COMMENT ON COLUMN public.ride_requests.payment_method IS
  'Payment method selected by the customer when booking the ride: bKash or cash upon arrival.';
COMMENT ON COLUMN public.ride_requests.cancellation_fee_percent IS
  'Cancellation fee percentage captured when the ride is booked. Default academic-demo policy: 20 percent of the full estimated trip fare.';

-- Prevent a customer from changing the selected method or the server-controlled fee policy after booking.
DO $$
DECLARE
  v_definition text;
  v_old text := 'or new.cancellation_fee is distinct from old.cancellation_fee then';
  v_new text := 'or new.cancellation_fee is distinct from old.cancellation_fee
        or new.payment_method is distinct from old.payment_method
        or new.cancellation_fee_percent is distinct from old.cancellation_fee_percent then';
BEGIN
  SELECT pg_get_functiondef('public.drive_protect_sensitive_writes()'::regprocedure)
    INTO v_definition;

  IF position(v_old IN v_definition) = 0 THEN
    RAISE EXCEPTION 'Could not locate the ride request write-guard insertion point.';
  END IF;

  EXECUTE replace(v_definition, v_old, v_new);
END;
$$;

-- A normal passenger cancellation is charged only after the assigned driver approves it.
-- Emergency cancellations, driver cancellations, and cancellations before a driver accepts remain fee-free.
CREATE OR REPLACE FUNCTION public.drive_respond_ride_cancellation(
  p_cancellation_id uuid,
  p_approve boolean,
  p_note text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role public.drive_role := private.drive_role();
  v_cancel public.ride_cancellation_requests%rowtype;
  v_ride public.rides%rowtype;
  v_request public.ride_requests%rowtype;
  v_fee_percent numeric(5,2) := 0;
  v_fee numeric(12,2) := 0;
  v_payment_method text := 'cash';
  v_now timestamptz := now();
BEGIN
  IF v_actor IS NULL OR v_role <> 'driver'::public.drive_role THEN
    RAISE EXCEPTION 'Assigned driver access required';
  END IF;
  IF length(trim(coalesce(p_note, ''))) > 500 THEN
    RAISE EXCEPTION 'Response note is too long';
  END IF;

  SELECT * INTO v_cancel
  FROM public.ride_cancellation_requests
  WHERE id = p_cancellation_id
  FOR UPDATE;

  IF NOT FOUND OR v_cancel.status <> 'pending' THEN
    RAISE EXCEPTION 'Pending cancellation request not found';
  END IF;

  SELECT * INTO v_ride
  FROM public.rides
  WHERE id = v_cancel.ride_id
  FOR UPDATE;

  IF NOT FOUND OR v_ride.driver_id <> v_actor THEN
    RAISE EXCEPTION 'Only the assigned driver can respond';
  END IF;

  IF v_ride.status NOT IN (
    'matched'::public.drive_ride_status,
    'driver_arriving'::public.drive_ride_status,
    'in_progress'::public.drive_ride_status
  ) THEN
    RAISE EXCEPTION 'This ride is no longer active';
  END IF;

  SELECT * INTO v_request
  FROM public.ride_requests
  WHERE id = v_ride.request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found';
  END IF;

  IF p_approve
    AND v_cancel.requester_role IN (
      'passenger'::public.drive_role,
      'vehicle_owner'::public.drive_role
    ) THEN
    v_fee_percent := least(100, greatest(0, coalesce(v_request.cancellation_fee_percent, 20)));
    v_fee := round(greatest(0, coalesce(v_request.estimated_fare, 0)) * v_fee_percent / 100, 2);
    v_payment_method := CASE
      WHEN lower(coalesce(v_request.payment_method, 'cash')) = 'bkash' THEN 'bkash'
      ELSE 'cash'
    END;
  END IF;

  UPDATE public.ride_cancellation_requests
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
      reviewer_id = v_actor,
      reviewer_role = v_role,
      reviewed_at = v_now,
      response_note = nullif(trim(p_note), '')
  WHERE id = v_cancel.id;

  IF p_approve THEN
    PERFORM set_config('drive.allow_cancel', 'true', true);

    UPDATE public.rides
    SET status = 'cancelled'::public.drive_ride_status,
        updated_at = v_now
    WHERE id = v_ride.id;

    UPDATE public.ride_requests
    SET status = 'cancelled'::public.drive_ride_status,
        cancelled_at = v_now,
        cancellation_fee = v_fee,
        updated_at = v_now
    WHERE id = v_request.id;

    IF v_fee > 0 THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.payments p
        WHERE p.ride_id = v_ride.id
          AND p.user_id = v_cancel.requester_id
          AND p.status IN ('pending', 'paid')
      ) THEN
        INSERT INTO public.payments (
          user_id, ride_id, amount, currency, method, status,
          base_amount_bdt, exchange_rate, rate_fetched_at, gateway_payload
        )
        VALUES (
          v_cancel.requester_id,
          v_ride.id,
          v_fee,
          'BDT',
          v_payment_method,
          'pending',
          v_fee,
          1,
          v_now,
          jsonb_build_object(
            'purpose', 'cancellation_fee',
            'fullFareBdt', round(coalesce(v_request.estimated_fare, 0), 2),
            'feePercent', v_fee_percent,
            'payeeDriverId', v_ride.driver_id,
            'cancellationRequestId', v_cancel.id
          )
        );
      END IF;

      INSERT INTO public.notifications(user_id, title, body, type, entity_id)
      VALUES (
        v_cancel.requester_id,
        'Cancellation fee due',
        'The driver approved your cancellation. A fee of ৳' ||
          to_char(v_fee, 'FM999999990.00') || ' (' ||
          to_char(v_fee_percent, 'FM990.00') ||
          '% of the full estimated trip fare) is due to the assigned driver using your selected payment method.',
        'payment_required',
        v_ride.id
      )
      ON CONFLICT (user_id, type, entity_id) WHERE entity_id IS NOT NULL
      DO UPDATE SET
        title = excluded.title,
        body = excluded.body,
        read_at = NULL,
        created_at = now();

      INSERT INTO public.notifications(user_id, title, body, type, entity_id)
      VALUES (
        v_ride.driver_id,
        'Cancellation fee pending',
        'The passenger cancellation was approved. Collect ৳' ||
          to_char(v_fee, 'FM999999990.00') ||
          ' using the selected method; confirm cash receipt in DRIVE if paid in cash.',
        'payment_required',
        v_ride.id
      )
      ON CONFLICT (user_id, type, entity_id) WHERE entity_id IS NOT NULL
      DO UPDATE SET
        title = excluded.title,
        body = excluded.body,
        read_at = NULL,
        created_at = now();
    ELSE
      INSERT INTO public.notifications(user_id, title, body, type, entity_id)
      VALUES (
        v_cancel.requester_id,
        'Cancellation approved',
        'The driver approved your cancellation request. No cancellation fee is due.',
        'ride_cancelled',
        v_ride.id
      )
      ON CONFLICT (user_id, type, entity_id) WHERE entity_id IS NOT NULL
      DO UPDATE SET
        title = excluded.title,
        body = excluded.body,
        read_at = NULL,
        created_at = now();
    END IF;

    INSERT INTO public.notifications(user_id, title, body, type, entity_id)
    SELECT
      p.id,
      'Ride cancellation approved',
      'The assigned driver approved a passenger cancellation request.',
      'ride_cancelled',
      v_ride.id
    FROM public.profiles p
    WHERE p.role = 'admin'::public.drive_role
      AND p.is_active = true;
  ELSE
    INSERT INTO public.notifications(user_id, title, body, type, entity_id)
    VALUES (
      v_cancel.requester_id,
      'Cancellation request declined',
      'The driver declined your cancellation request.' ||
        CASE WHEN nullif(trim(p_note), '') IS NULL THEN '' ELSE ' Reason: ' || trim(p_note) END,
      'ride_cancellation_declined',
      v_ride.id
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_cancel.id,
    'rideId', v_ride.id,
    'status', CASE WHEN p_approve THEN 'cancelled' ELSE 'active' END,
    'cancellationDecision', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    'cancellationFee', CASE WHEN p_approve THEN v_fee ELSE 0 END,
    'cancellationFeePercent', CASE WHEN p_approve THEN v_fee_percent ELSE 0 END
  );
END;
$function$;

-- Allow the assigned driver to confirm cash cancellation fees as well as completed-trip fares.
CREATE OR REPLACE FUNCTION private.drive_driver_cash_payments()
RETURNS TABLE(
  payment_id uuid,
  ride_id uuid,
  passenger_id uuid,
  passenger_name text,
  amount numeric,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_driver uuid := auth.uid();
BEGIN
  IF v_driver IS NULL OR private.drive_role() <> 'driver'::public.drive_role THEN
    RAISE EXCEPTION 'Driver authentication required';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.ride_id,
    p.user_id,
    coalesce(nullif(trim(pr.full_name), ''), 'Passenger'),
    p.amount,
    p.created_at
  FROM public.payments p
  JOIN public.rides r ON r.id = p.ride_id
  JOIN public.ride_requests q ON q.id = r.request_id
  LEFT JOIN public.profiles pr ON pr.id = p.user_id
  WHERE r.driver_id = v_driver
    AND p.method = 'cash'
    AND p.status = 'pending'
    AND (
      r.status = 'completed'
      OR (
        r.status = 'cancelled'
        AND q.cancellation_fee > 0
        AND p.gateway_payload->>'purpose' = 'cancellation_fee'
        AND p.amount = q.cancellation_fee
      )
    )
    AND EXISTS (
      SELECT 1
      FROM public.ride_passengers rp
      WHERE rp.ride_id = r.id
        AND rp.passenger_id = p.user_id
    )
  ORDER BY p.created_at ASC;
END;
$function$;

CREATE OR REPLACE FUNCTION private.drive_driver_confirm_cash_payment(p_payment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_driver uuid := auth.uid();
  v_payment public.payments%rowtype;
  v_receipt text;
  v_now timestamptz := now();
BEGIN
  IF v_driver IS NULL OR private.drive_role() <> 'driver'::public.drive_role THEN
    RAISE EXCEPTION 'Driver authentication required';
  END IF;
  IF p_payment_id IS NULL THEN
    RAISE EXCEPTION 'Payment reference is required';
  END IF;

  SELECT p.* INTO v_payment
  FROM public.payments p
  JOIN public.rides r ON r.id = p.ride_id
  JOIN public.ride_requests q ON q.id = r.request_id
  WHERE p.id = p_payment_id
    AND p.method = 'cash'
    AND r.driver_id = v_driver
    AND (
      r.status = 'completed'
      OR (
        r.status = 'cancelled'
        AND q.cancellation_fee > 0
        AND p.gateway_payload->>'purpose' = 'cancellation_fee'
        AND p.amount = q.cancellation_fee
      )
    )
    AND EXISTS (
      SELECT 1
      FROM public.ride_passengers rp
      WHERE rp.ride_id = r.id
        AND rp.passenger_id = p.user_id
    )
  FOR UPDATE OF p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cash payment not found for a completed ride or approved cancellation assigned to this Driver';
  END IF;

  IF v_payment.status = 'paid' THEN
    RETURN jsonb_build_object(
      'paymentId', v_payment.id,
      'rideId', v_payment.ride_id,
      'status', 'paid',
      'amount', v_payment.amount,
      'receiptNumber', v_payment.receipt_number,
      'alreadyConfirmed', true
    );
  END IF;

  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'Only a pending cash payment can be confirmed';
  END IF;

  v_receipt := 'DRIVE-CASH-' || to_char(v_now, 'YYYYMMDD') || '-' ||
    upper(substr(replace(extensions.gen_random_uuid()::text, '-', ''), 1, 8));

  UPDATE public.payments
  SET status = 'paid',
      receipt_number = coalesce(receipt_number, v_receipt),
      paid_at = v_now,
      updated_at = v_now,
      gateway_payload = coalesce(gateway_payload, '{}'::jsonb) ||
        jsonb_build_object('cashCollection', jsonb_build_object(
          'confirmedByDriver', v_driver,
          'confirmedAt', v_now,
          'confirmationType', 'driver_cash_received'
        ))
  WHERE id = v_payment.id
  RETURNING * INTO v_payment;

  INSERT INTO public.notifications(user_id, title, body, type, entity_id)
  VALUES (
    v_payment.user_id,
    'Cash payment confirmed',
    'Your Driver confirmed receiving ৳' ||
      to_char(v_payment.amount, 'FM999999990.00') ||
      ' in cash. Receipt: ' || v_payment.receipt_number,
    'payment_paid',
    v_payment.id
  )
  ON CONFLICT (user_id, type, entity_id) WHERE entity_id IS NOT NULL
  DO UPDATE SET
    title = excluded.title,
    body = excluded.body,
    read_at = NULL,
    created_at = now();

  RETURN jsonb_build_object(
    'paymentId', v_payment.id,
    'rideId', v_payment.ride_id,
    'status', v_payment.status,
    'amount', v_payment.amount,
    'receiptNumber', v_payment.receipt_number,
    'alreadyConfirmed', false
  );
END;
$function$;
