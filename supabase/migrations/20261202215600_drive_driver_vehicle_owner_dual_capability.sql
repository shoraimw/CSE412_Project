begin;

-- A user can keep their Passenger or Driver role while applying for
-- Vehicle Owner access. Owner capability is granted by the reviewed
-- vehicle_owner_applications record, not by overwriting profiles.role.

drop policy if exists vehicle_owner_applications_insert_passenger on public.vehicle_owner_applications;
drop policy if exists vehicle_owner_applications_insert_applicant on public.vehicle_owner_applications;
create policy vehicle_owner_applications_insert_applicant
on public.vehicle_owner_applications
for insert to authenticated
with check (
  user_id = (select auth.uid())
  and (select private.drive_role()) in (
    'passenger'::public.drive_role,
    'driver'::public.drive_role
  )
);

drop policy if exists vehicle_owner_applications_update_admin_or_resubmit on public.vehicle_owner_applications;
drop policy if exists vehicle_owner_applications_admin_update on public.vehicle_owner_applications;
create policy vehicle_owner_applications_update_admin_or_resubmit
on public.vehicle_owner_applications
for update to authenticated
using (
  (select private.drive_role()) = 'admin'::public.drive_role
  or (
    user_id = (select auth.uid())
    and status = 'rejected'
    and (select private.drive_role()) in (
      'passenger'::public.drive_role,
      'driver'::public.drive_role
    )
  )
)
with check (
  (select private.drive_role()) = 'admin'::public.drive_role
  or (
    user_id = (select auth.uid())
    and status = 'pending'
    and (select private.drive_role()) in (
      'passenger'::public.drive_role,
      'driver'::public.drive_role
    )
  )
);

drop policy if exists owner_documents_insert_owner on public.owner_documents;
create policy owner_documents_insert_owner
on public.owner_documents
for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and (
    (
      (select private.drive_role()) in (
        'passenger'::public.drive_role,
        'driver'::public.drive_role
      )
      and exists (
        select 1 from public.vehicle_owner_applications a
        where a.user_id = (select auth.uid())
          and a.status = 'pending'
      )
      and vehicle_id is null
      and document_type in ('national_id', 'business_license')
    )
    or
    (
      (
        (select private.drive_role()) = 'vehicle_owner'::public.drive_role
        or exists (
          select 1 from public.vehicle_owner_applications a
          where a.user_id = (select auth.uid())
            and a.status = 'approved'
        )
      )
      and (
        (
          vehicle_id is null
          and document_type in ('national_id', 'business_license')
        )
        or
        (
          vehicle_id is not null
          and document_type in ('vehicle_registration', 'insurance')
          and exists (
            select 1 from public.vehicles v
            where v.id = owner_documents.vehicle_id
              and v.owner_id = (select auth.uid())
          )
        )
      )
    )
  )
);

drop policy if exists vehicles_owner_insert on public.vehicles;
create policy vehicles_owner_insert
on public.vehicles
for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and (
    (select private.drive_role()) = 'vehicle_owner'::public.drive_role
    or exists (
      select 1 from public.vehicle_owner_applications a
      where a.user_id = (select auth.uid())
        and a.status = 'approved'
    )
  )
);

create or replace function public.drive_admin_review_owner_application(
  p_application_id uuid,
  p_status text,
  p_rejection_reason text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  v_app public.vehicle_owner_applications%rowtype;
begin
  if auth.uid() is null
     or private.drive_role() <> 'admin'::public.drive_role then
    raise exception 'Administrator access required';
  end if;

  if p_status not in ('approved', 'rejected') then
    raise exception 'Invalid vehicle owner application status';
  end if;

  update public.vehicle_owner_applications
  set status = p_status,
      reviewer_id = auth.uid(),
      reviewed_at = now(),
      rejection_reason = case
        when p_status = 'rejected' then nullif(trim(p_rejection_reason), '')
        else null
      end
  where id = p_application_id
    and status = 'pending'
  returning * into v_app;

  if not found then
    raise exception 'Pending vehicle owner application not found';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = v_app.user_id
      and p.is_active = true
  ) then
    raise exception 'Active applicant profile not found';
  end if;

  -- Do not overwrite the user's existing role. The approved application
  -- itself grants the additional Vehicle Owner capability.
  return jsonb_build_object(
    'application', to_jsonb(v_app),
    'message', case
      when p_status = 'approved'
        then 'Vehicle Owner approved. Existing account roles remain active.'
      else 'Vehicle Owner application rejected.'
    end
  );
end;
$function$;

create or replace function public.drive_notify_admin_new_owner_application()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.notifications (user_id, title, body, type, entity_id)
  select p.id,
         'New Vehicle Owner application',
         'A DRIVE member has submitted a Vehicle Owner application for administrator review.',
         'owner_application',
         new.id
  from public.profiles p
  where p.role = 'admin'::public.drive_role
    and p.is_active = true
  on conflict (user_id, type, entity_id) where entity_id is not null
  do nothing;
  return new;
end;
$function$;

create or replace function public.drive_notify_owner_application_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status is distinct from old.status then
    insert into public.notifications (user_id, title, body, type, entity_id)
    values (
      new.user_id,
      case
        when new.status = 'approved' then 'Vehicle Owner application approved'
        else 'Vehicle Owner application update'
      end,
      case
        when new.status = 'approved'
          then 'Your Vehicle Owner application has been approved. Open the Vehicle Owner workspace from DRIVE; your existing Driver or Passenger access remains active.'
        when new.status = 'rejected'
          then 'Your Vehicle Owner application was not approved. Review the feedback and resubmit corrected details.'
        else 'Your Vehicle Owner application status changed to ' || new.status || '.'
      end,
      'owner_application',
      new.id
    )
    on conflict (user_id, type, entity_id) where entity_id is not null
    do update set
      title = excluded.title,
      body = excluded.body,
      read_at = null,
      created_at = now();
  end if;
  return new;
end;
$function$;

commit;