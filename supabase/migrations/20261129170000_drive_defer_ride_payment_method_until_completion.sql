begin;

-- A ride request is created before any payment method is chosen.
-- The passenger selects bKash or cash only after the assigned Driver completes the trip.
alter table public.ride_requests
  alter column payment_method drop not null,
  alter column payment_method drop default;

comment on column public.ride_requests.payment_method is
  'Null while a ride is requested or in progress. The passenger chooses bKash or cash after destination arrival; cancellation-fee fallback remains cash when no method has been selected.';

commit;
