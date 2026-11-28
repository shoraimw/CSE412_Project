begin;

drop trigger if exists drive_notify_safety_alert_events on public.safety_alerts;
create or replace function private.drive_notify_safety_alert_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_title text;
  v_body text;
begin
  if new.status is distinct from old.status then
    if new.status = 'acknowledged' then
      v_title := 'Your SOS alert has been acknowledged';
      v_body := 'A DRIVE administrator has received your alert and is reviewing it. You can reply in your SOS chat.';
    elsif new.status = 'resolved' then
      v_title := 'Your SOS alert was marked resolved';
      v_body := 'A DRIVE administrator marked your SOS alert as resolved. If you still need help, contact the appropriate emergency services.';
    elsif new.status = 'false_alarm' then
      v_title := 'Your SOS alert was closed as a false alarm';
      v_body := 'Your SOS alert was marked as a false alarm by a DRIVE administrator.';
    else
      return new;
    end if;

    insert into public.notifications(user_id,title,body,type,entity_id)
    values(new.user_id,v_title,v_body,'safety_alert_status',new.id)
    on conflict (user_id,type,entity_id) where entity_id is not null
    do update set
      title = excluded.title,
      body = excluded.body,
      read_at = null,
      created_at = now();
  end if;
  return new;
end;
$function$;

drop trigger if exists drive_notify_safety_alert_events on public.safety_alerts;
create trigger drive_notify_safety_alert_events
after update of status on public.safety_alerts
for each row execute function private.drive_notify_safety_alert_events();
create trigger drive_notify_safety_alert_events
after update of status on public.safety_alerts
for each row execute function private.drive_notify_safety_alert_events();

commit;
