-- 082_attend_activity.sql  ·  Daily Attendance: the Inbox's history - every photo, every change, kept for good
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 018, 019, 031, 033 and 035.
--
-- The bell opens an Inbox that lists everything that happens in the tool:
-- a photograph arriving from a crew phone, the names ticked on it, a time
-- corrected, a picture cleared, leave booked, changed or taken off, somebody
-- added to the roster or their details edited, the link made or rotated, a
-- holiday or a site added. Newest first, with who did it and when.
--
-- HOW IT IS FILLED. Triggers on the attendance tables write one row per
-- change. The page never writes here, so the history cannot be edited from
-- the page and cannot miss a change made some other way - a crew phone
-- through attend_clock, the SQL editor, an import. It starts empty: what
-- happened before this was run is not in it.
--
-- IT NEVER LOSES A ROW. There is no update or delete policy, and a trigger
-- refuses UPDATE, DELETE and TRUNCATE on the table for everybody - the
-- owner, the service role and the SQL editor included. Clearing old
-- photographs clears the photographs; the line saying they arrived stays.
-- To take the guard off, a person has to drop the trigger on purpose.
--
-- WHO MAY READ IT. Whoever may read the attendance - may_read('tool:attendance'),
-- the same test as the tool's own read policies. Nobody may insert directly.

create table if not exists attend_activity (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      uuid,
  actor_name text,
  action     text not null,   -- arrive | name | retime | clear | add | edit | remove | rotate | stop
  kind       text not null,   -- photo | leave | person | link | holiday | site
  name       text,            -- who or what it is about, in words
  detail     text,            -- what changed, in words
  day        date,            -- the attendance day it belongs to, where there is one
  ref        text             -- the record, booking or row it came from
);
create index if not exists attend_activity_at on attend_activity (at desc, id desc);

alter table attend_activity enable row level security;
drop policy if exists "attend_activity_read" on attend_activity;
create policy "attend_activity_read" on attend_activity for select using (may_read('tool:attendance'));
revoke insert, update, delete, truncate on attend_activity from anon, authenticated;

-- the guard: nothing written here is ever changed or taken away
create or replace function attend_activity_keep() returns trigger
language plpgsql as $$
begin
  raise exception 'The attendance inbox keeps every line - it cannot be changed or deleted.';
end $$;
drop trigger if exists attend_activity_keep_rows on attend_activity;
drop trigger if exists attend_activity_keep_all  on attend_activity;
create trigger attend_activity_keep_rows before update or delete on attend_activity
  for each row execute function attend_activity_keep();
create trigger attend_activity_keep_all before truncate on attend_activity
  for each statement execute function attend_activity_keep();

-- names for a list of roster ids, in roster order: '["p1","p4"]' -> 'Kasun Perera, Saman Silva'
create or replace function attend_names(ids jsonb) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(string_agg(p.name, ', ' order by p.sort, p.name), '')
    from attend_people p
   where ids is not null and jsonb_typeof(ids) = 'array' and ids ? p.id
$$;
revoke all on function attend_names(jsonb) from public;

create or replace function attend_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  who   text := coalesce((select username from profiles where id = auth.uid()), '');
  dev   text;
  diff  text[] := '{}';
  k     text;
  o     jsonb;
  n     jsonb;
  added jsonb;
  gone  jsonb;
begin
  ----------------------------------------------------------------- photographs
  if TG_TABLE_NAME = 'attend_records' then
    if TG_OP = 'INSERT' then
      -- a crew phone has no sign-in; the record's ref says which link it came through
      if new.ref like 'C:%' then
        dev := (select label from attend_devices where id = split_part(new.ref, ':', 2));
        who := coalesce(nullif(dev, ''), 'Crew phone');
        uid := null;
      end if;
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
        values (uid, who, 'arrive', 'photo', attend_names(new.members),
                case when new.kind = 'in' then 'Clock in' else 'Clock out' end, new.day, new.id);
    elsif TG_OP = 'DELETE' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
        values (uid, who, 'remove', 'photo', attend_names(old.members),
                case when old.kind = 'in' then 'Clock in' else 'Clock out' end, old.day, old.id);
    else
      if new.members is distinct from old.members then
        select coalesce(jsonb_agg(x), '[]') into added from jsonb_array_elements_text(coalesce(new.members, '[]')) x
         where not coalesce(old.members, '[]') ? x;
        select coalesce(jsonb_agg(x), '[]') into gone from jsonb_array_elements_text(coalesce(old.members, '[]')) x
         where not coalesce(new.members, '[]') ? x;
        insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
          values (uid, who, 'name', 'photo', attend_names(new.members),
                  concat_ws(' · ', nullif('added ' || attend_names(added), 'added '),
                                   nullif('taken off ' || attend_names(gone), 'taken off ')),
                  new.day, new.id);
      end if;
      if new.taken_at is distinct from old.taken_at then
        insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
          values (uid, who, 'retime', 'photo', attend_names(new.members),
                  to_char(old.taken_at at time zone 'Asia/Colombo', 'HH24:MI') || ' → ' ||
                  to_char(new.taken_at at time zone 'Asia/Colombo', 'HH24:MI'), new.day, new.id);
      end if;
      if coalesce(old.photo_data, '') <> '' and coalesce(new.photo_data, '') = '' then
        insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
          values (uid, who, 'clear', 'photo', attend_names(new.members),
                  case when new.kind = 'in' then 'Clock in' else 'Clock out' end, new.day, new.id);
      end if;
    end if;
    return null;
  end if;

  ----------------------------------------------------------------------- leave
  if TG_TABLE_NAME = 'attend_leave' then
    if TG_OP = 'INSERT' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
        values (uid, who, 'add', 'leave', (select name from attend_people where id = new.person), new.label, new.day, new.booking);
    elsif TG_OP = 'DELETE' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
        values (uid, who, 'remove', 'leave', (select name from attend_people where id = old.person), old.label, old.day, old.booking);
    elsif (new.label, new.note, new.person, new.day) is distinct from (old.label, old.note, old.person, old.day) then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
        values (uid, who, 'edit', 'leave', (select name from attend_people where id = new.person),
                case when new.label is distinct from old.label then coalesce(old.label, '') || ' → ' || coalesce(new.label, '') else new.label end,
                new.day, new.booking);
    end if;
    return null;
  end if;

  -- the other tables are compared whole, so a column added later is noticed without editing this
  if TG_OP <> 'INSERT' then o := to_jsonb(old); end if;
  if TG_OP <> 'DELETE' then n := to_jsonb(new); end if;
  if TG_OP = 'UPDATE' then
    for k in select key from jsonb_each(n) loop
      if k not in ('sort', 'created_at', 'last_used', 'token', 'active') and (n -> k) is distinct from (o -> k) then
        diff := diff || (case k when 'dob' then 'birthday' when 'leave_total' then 'leave allowance'
                                when 'radius_m' then 'radius' when 'lat' then 'place' when 'lng' then 'place'
                                else k end);
      end if;
    end loop;
    select array_agg(distinct d) into diff from unnest(diff) d;
  end if;

  ---------------------------------------------------------------------- roster
  if TG_TABLE_NAME = 'attend_people' then
    if TG_OP = 'INSERT' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref) values (uid, who, 'add', 'person', new.name, new.role, new.id);
    elsif TG_OP = 'DELETE' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref) values (uid, who, 'remove', 'person', old.name, old.role, old.id);
    elsif new.active is distinct from old.active then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, case when new.active then 'add' else 'remove' end, 'person', new.name,
                case when new.active then 'back on the roster' else 'taken off the roster' end, new.id);
    elsif coalesce(array_length(diff, 1), 0) > 0 then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'edit', 'person', new.name, array_to_string(diff, ', ') || ' changed', new.id);
    end if;
    return null;
  end if;

  ------------------------------------------------------------------ the link
  if TG_TABLE_NAME = 'attend_devices' then
    if TG_OP = 'INSERT' then
      insert into attend_activity(actor, actor_name, action, kind, name, ref) values (uid, who, 'add', 'link', new.label, new.id);
    elsif TG_OP = 'DELETE' then
      insert into attend_activity(actor, actor_name, action, kind, name, ref) values (uid, who, 'remove', 'link', old.label, old.id);
    elsif new.token is distinct from old.token then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'rotate', 'link', new.label, 'the old link stopped working', new.id);
    elsif new.active is distinct from old.active then
      insert into attend_activity(actor, actor_name, action, kind, name, ref)
        values (uid, who, case when new.active then 'add' else 'stop' end, 'link', new.label, new.id);
    elsif coalesce(array_length(diff, 1), 0) > 0 then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'edit', 'link', new.label, array_to_string(diff, ', ') || ' changed', new.id);
    end if;
    return null;
  end if;

  --------------------------------------------------------- holidays and sites
  if TG_TABLE_NAME = 'attend_holidays' then
    if TG_OP = 'INSERT' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day) values (uid, who, 'add', 'holiday', new.name, new.kind, new.day);
    elsif TG_OP = 'DELETE' then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day) values (uid, who, 'remove', 'holiday', old.name, old.kind, old.day);
    elsif coalesce(array_length(diff, 1), 0) > 0 then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, day)
        values (uid, who, 'edit', 'holiday', new.name, array_to_string(diff, ', ') || ' changed', new.day);
    end if;
    return null;
  end if;

  if TG_TABLE_NAME = 'attend_sites' then
    if TG_OP = 'INSERT' then
      insert into attend_activity(actor, actor_name, action, kind, name, ref) values (uid, who, 'add', 'site', new.name, new.id);
    elsif TG_OP = 'DELETE' then
      insert into attend_activity(actor, actor_name, action, kind, name, ref) values (uid, who, 'remove', 'site', old.name, old.id);
    elsif new.active is distinct from old.active then
      insert into attend_activity(actor, actor_name, action, kind, name, ref)
        values (uid, who, case when new.active then 'add' else 'remove' end, 'site', new.name, new.id);
    elsif coalesce(array_length(diff, 1), 0) > 0 then
      insert into attend_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'edit', 'site', new.name, array_to_string(diff, ', ') || ' changed', new.id);
    end if;
    return null;
  end if;

  return null;
end $$;

drop trigger if exists attend_records_log  on attend_records;
drop trigger if exists attend_leave_log    on attend_leave;
drop trigger if exists attend_people_log   on attend_people;
drop trigger if exists attend_devices_log  on attend_devices;
drop trigger if exists attend_holidays_log on attend_holidays;
drop trigger if exists attend_sites_log    on attend_sites;
create trigger attend_records_log  after insert or update or delete on attend_records  for each row execute function attend_log();
create trigger attend_leave_log    after insert or update or delete on attend_leave    for each row execute function attend_log();
create trigger attend_people_log   after insert or update or delete on attend_people   for each row execute function attend_log();
create trigger attend_devices_log  after insert or update or delete on attend_devices  for each row execute function attend_log();
create trigger attend_holidays_log after insert or update or delete on attend_holidays for each row execute function attend_log();
create trigger attend_sites_log    after insert or update or delete on attend_sites    for each row execute function attend_log();

-- the Inbox updates live: new lines are sent to the open page as they are written
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attend_activity') then
    execute 'alter publication supabase_realtime add table public.attend_activity';
  end if;
end $$;

comment on table attend_activity is
  'Daily Attendance inbox: one line per change, written by triggers. Never updated or deleted (082).';
