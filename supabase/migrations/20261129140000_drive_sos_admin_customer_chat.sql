begin;

-- Private, append-only conversation attached to a specific SOS alert.
create table if not exists public.safety_alert_messages (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.safety_alerts(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete restrict,
  body text not null check (char_length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists safety_alert_messages_alert_created_idx
  on public.safety_alert_messages(alert_id, created_at asc);

alter table public.safety_alert_messages enable row level security;
grant select, insert on public.safety_alert_messages to authenticated;

drop policy if exists safety_alert_messages_read_participants on public.safety_alert_messages;
create policy safety_alert_messages_read_participants
on public.safety_alert_messages
for select to authenticated
using (
  exists (
    select 1
    from public.safety_alerts a
    where a.id = safety_alert_messages.alert_id
      and (
        a.user_id = (select auth.uid())
        or (select private.drive_role()) = 'admin'::public.drive_role
      )
  )
);

drop policy if exists safety_alert_messages_insert_open_participants on public.safety_alert_messages;
create policy safety_alert_messages_insert_open_participants
on public.safety_alert_messages
for insert to authenticated
with check (
  sender_id = (select auth.uid())
  and exists (
    select 1
    from public.safety_alerts a
    where a.id = safety_alert_messages.alert_id
      and a.status in ('open','acknowledged')
      and (
        a.user_id = (select auth.uid())
        or (select private.drive_role()) = 'admin'::public.drive_role
      )
  )
);

-- Keep the chat history immutable. No UPDATE or DELETE grant/policy is added.

-- Notify administrators when a new SOS arrives, and notify the customer when
-- an administrator acknowledges, resolves, or marks the alert as a false alarm.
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
  if tg_op = 'INSERT' then
    if new.alert_type in ('sos','ride_emergency_cancel') then
      insert into public.notifications(user_id,title,body,type,entity_id)
      select p.id,
        'New SOS safety alert',
        'A customer has requested emergency assistance. Open Safety alerts in the DRIVE admin console.',
        'safety_alert_new',
        new.id
      from public.profiles p
      where p.role = 'admin'
        and p.is_active = true
      on conflict (user_id,type,entity_id) where entity_id is not null
      do update set
        title = excluded.title,
        body = excluded.body,
        read_at = null,
        created_at = now();
    end if;
    return new;
  end if;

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
after insert or update of status on public.safety_alerts
for each row execute function private.drive_notify_safety_alert_events();

-- Notify the other side when a message is sent. The message body itself is
-- never copied into push/in-app notification text.
create or replace function private.drive_notify_safety_alert_chat_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_alert public.safety_alerts%rowtype;
  v_sender_role public.drive_role;
begin
  select * into v_alert
  from public.safety_alerts
  where id = new.alert_id;

  v_sender_role := private.drive_role();

  if v_sender_role = 'admin'::public.drive_role then
    insert into public.notifications(user_id,title,body,type,entity_id)
    values(
      v_alert.user_id,
      'DRIVE safety team replied',
      'A DRIVE administrator sent a message in your SOS conversation. Open your trips to reply.',
      'safety_chat_message',
      new.alert_id
    )
    on conflict (user_id,type,entity_id) where entity_id is not null
    do update set
      title = excluded.title,
      body = excluded.body,
      read_at = null,
      created_at = now();

    insert into public.admin_audit_logs(admin_id,action,entity_type,entity_id,details)
    values(
      new.sender_id,
      'safety.chat_message_sent',
      'safety_alert',
      new.alert_id,
      jsonb_build_object('messageId',new.id,'messageLength',char_length(new.body))
    );
  else
    insert into public.notifications(user_id,title,body,type,entity_id)
    select p.id,
      'New customer message in SOS chat',
      'A customer sent a message in an open SOS conversation. Open Safety alerts in the DRIVE admin console.',
      'safety_chat_message',
      new.alert_id
    from public.profiles p
    where p.role = 'admin'
      and p.is_active = true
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

drop trigger if exists drive_notify_safety_alert_chat_message on public.safety_alert_messages;
create trigger drive_notify_safety_alert_chat_message
after insert on public.safety_alert_messages
for each row execute function private.drive_notify_safety_alert_chat_message();

revoke all on function private.drive_notify_safety_alert_events() from public, anon, authenticated;
revoke all on function private.drive_notify_safety_alert_chat_message() from public, anon, authenticated;

commit;
