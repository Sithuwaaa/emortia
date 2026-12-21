-- 083_attend_work_notes.sql  ·  Daily Attendance: what each person did, day by day
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 018, 019 and 082 (the Inbox's history).
--
-- The office writes a short note on a person's day - the sites, the jobs, anything worth keeping - from
-- the row's menu on the Clock in/out tab. One note per person per day; writing again replaces it, and
-- an empty note takes it off. A person's export carries the notes in its Note column.
--
-- Who may write: the same people who mark leave - anyone who can open the tool (it is the same
-- clerical work as ticking a face). Every change is written to the Inbox's history (attend_activity),
-- which keeps it for good, so a note replaced or taken off can still be read there.

create table if not exists attend_work (
  day        date not null,
  person     text not null references attend_people(id) on delete cascade,
  note       text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (day, person)
);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'attend_work_note_len') then
    alter table attend_work add constraint attend_work_note_len check (length(btrim(note)) between 1 and 1000);
  end if;
end $$;

alter table attend_work enable row level security;
drop policy if exists "attend_work_read"  on attend_work;
drop policy if exists "attend_work_write" on attend_work;
create policy "attend_work_read"  on attend_work for select using (may_read('tool:attendance'));
create policy "attend_work_write" on attend_work for all using (may_read('tool:attendance')) with check (may_read('tool:attendance'));

-- into the Inbox: added, changed or taken off, with who and the note itself
create or replace function attend_work_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who text := coalesce((select username from profiles where id = auth.uid()), '');
begin
  if TG_OP = 'INSERT' then
    insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
      values (auth.uid(), who, 'add', 'work', (select name from attend_people where id = new.person), left(new.note, 300), new.day, new.person);
  elsif TG_OP = 'DELETE' then
    insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
      values (auth.uid(), who, 'remove', 'work', (select name from attend_people where id = old.person), left(old.note, 300), old.day, old.person);
  elsif new.note is distinct from old.note then
    insert into attend_activity(actor, actor_name, action, kind, name, detail, day, ref)
      values (auth.uid(), who, 'edit', 'work', (select name from attend_people where id = new.person), left(new.note, 300), new.day, new.person);
  end if;
  return null;
end $$;
drop trigger if exists attend_work_log on attend_work;
create trigger attend_work_log after insert or update or delete on attend_work for each row execute function attend_work_log();

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attend_work') then
    execute 'alter publication supabase_realtime add table public.attend_work';
  end if;
end $$;

comment on table attend_work is 'Daily Attendance: one work note per person per day (083). Changes are kept in attend_activity.';
