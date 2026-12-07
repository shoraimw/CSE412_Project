alter table public.vehicles add column if not exists photo_review_status text not null default 'missing' check (photo_review_status in ('missing','pending','approved','rejected'));
alter table public.vehicles add column if not exists photo_rejection_reason text;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('drive-vehicle-photos','drive-vehicle-photos',false,5242880,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

create policy drive_vehicle_photo_insert on storage.objects for insert to authenticated
with check (bucket_id='drive-vehicle-photos' and (storage.foldername(name))[1]=(select auth.uid())::text
and exists(select 1 from public.vehicles v where v.owner_id=(select auth.uid()) and v.id::text=(storage.foldername(name))[2]));
create policy drive_vehicle_photo_private_read on storage.objects for select to authenticated
using(bucket_id='drive-vehicle-photos' and ((storage.foldername(name))[1]=(select auth.uid())::text or (select private.drive_role())='admin'::public.drive_role));
create policy drive_vehicle_photo_catalog_read on storage.objects for select to anon, authenticated
using(bucket_id='drive-vehicle-photos' and exists(select 1 from public.vehicles v where v.is_verified and v.is_available and v.verification_status='approved' and v.photo_review_status='approved' and storage.objects.name=any(v.photo_paths)));

create or replace function private.drive_guard_vehicle_photo_review()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  privileged boolean := current_user in ('postgres','service_role') or coalesce((select private.drive_role())='admin'::public.drive_role,false);
  photo text;
  changed boolean;
begin
  if tg_op='INSERT' then
    changed:=true;
    if not privileged then
      new.verification_status:='pending'; new.is_verified:=false;
      new.verification_rejection_reason:=null;
    end if;
  else
    changed:=new.photo_paths is distinct from old.photo_paths;
    if not privileged then
      if new.verification_status is distinct from old.verification_status
         or new.verification_rejection_reason is distinct from old.verification_rejection_reason then
        raise exception 'Only administrators can review vehicle details';
      end if;
      if new.make is distinct from old.make or new.model is distinct from old.model
         or new.vehicle_type is distinct from old.vehicle_type or new.plate_number is distinct from old.plate_number
         or new.model_year is distinct from old.model_year or new.color is distinct from old.color
         or new.owner_id is distinct from old.owner_id then
        raise exception 'Vehicle identity changes require administrator review';
      end if;
      if not changed and (new.photo_review_status is distinct from old.photo_review_status or new.photo_rejection_reason is distinct from old.photo_rejection_reason) then
        raise exception 'Only administrators can review vehicle photos';
      end if;
    end if;
  end if;
  if changed then
    if cardinality(new.photo_paths)>1 then raise exception 'Upload one clear vehicle photo'; end if;
    if cardinality(new.photo_paths)=0 then
      new.photo_review_status:='missing';
    else
      photo:=new.photo_paths[1];
      if photo is null or photo !~ ('^'||new.owner_id::text||'/'||new.id::text||'/[0-9a-f-]{36}[.](jpg|png|webp)$')
        or not exists(select 1 from storage.objects o where o.bucket_id='drive-vehicle-photos' and o.name=photo) then
        raise exception 'Vehicle photo must be an uploaded file belonging to this vehicle';
      end if;
      new.photo_review_status:='pending';
    end if;
    new.photo_rejection_reason:=null;
  end if;
  if new.photo_review_status='approved' then
    if cardinality(new.photo_paths)<>1 or not new.is_verified or new.verification_status<>'approved' then
      raise exception 'Vehicle and photo must both be verified';
    end if;
    if tg_op='UPDATE' and old.photo_review_status is distinct from 'approved' then
      if not privileged then raise exception 'Only administrators can approve vehicle photos'; end if;
      if not exists(select 1 from public.owner_documents d where d.owner_id=new.owner_id and d.vehicle_id=new.id and d.document_type='vehicle_registration' and d.verification_status='approved') then
        raise exception 'Approve the vehicle registration document first';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.drive_guard_vehicle_photo_review() from public,anon,authenticated;
create trigger drive_photo_review_guard before insert or update on public.vehicles for each row execute function private.drive_guard_vehicle_photo_review();

create or replace function private.drive_require_verified_rental_photo()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.vehicles v where v.id=new.vehicle_id and v.is_available and v.is_verified and v.verification_status='approved' and v.photo_review_status='approved' and cardinality(v.photo_paths)=1) then
   raise exception 'Vehicle photo must be approved before booking';
 end if;
 return new;
end;
$$;
revoke all on function private.drive_require_verified_rental_photo() from public,anon,authenticated;
create trigger drive_require_verified_rental_photo before insert on public.rental_bookings for each row execute function private.drive_require_verified_rental_photo();
