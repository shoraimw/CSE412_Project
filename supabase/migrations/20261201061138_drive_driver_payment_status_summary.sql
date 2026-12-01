-- Preserve the existing RPC signature; extend its status field for the assigned driver's payment summary.
create or replace function private.drive_driver_cash_payments()
returns table(payment_id uuid,ride_id uuid,passenger_id uuid,passenger_name text,amount numeric,created_at timestamptz,customer_reported_paid boolean,driver_response text)
language plpgsql security definer set search_path='' as $$
declare v_driver uuid:=auth.uid();
begin
  if v_driver is null or private.drive_role() is distinct from 'driver'::public.drive_role then raise exception 'Driver authentication required'; end if;
  return query select p.id,p.ride_id,p.user_id,coalesce(nullif(trim(pr.full_name),''),'Passenger'),p.amount,p.created_at,
    coalesce(p.gateway_payload->'cashCollection'->>'customerReportedPaid','false')='true',
    case when p.method='cash' and p.status='paid' then 'cash_paid'
         when p.method in ('bkash','nagad') and p.status='paid' then case when p.gateway_name='demo' then 'digital_demo_paid' else 'digital_paid' end
         when p.method in ('bkash','nagad') then 'digital_pending'
         else p.gateway_payload->'cashCollection'->>'driverResponse' end
  from public.payments p join public.rides r on r.id=p.ride_id join public.ride_requests q on q.id=r.request_id
  left join public.profiles pr on pr.id=p.user_id
  where r.driver_id=v_driver and p.method in ('cash','bkash','nagad') and p.status in ('pending','paid')
    and (r.status='completed' or (r.status='cancelled' and q.cancellation_fee>0 and p.gateway_payload->>'purpose'='cancellation_fee' and p.amount=q.cancellation_fee))
    and exists(select 1 from public.ride_passengers rp where rp.ride_id=r.id and rp.passenger_id=p.user_id)
  order by p.created_at desc;
end; $$;
revoke all on function private.drive_driver_cash_payments() from public,anon;
grant execute on function private.drive_driver_cash_payments() to authenticated;