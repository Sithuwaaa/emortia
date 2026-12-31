-- 092_attend_night.sql  ·  Daily Attendance: night shifts
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 018 and 019.
--
-- Some of the crew work a night as well as, or instead of, the day. The office marks a person for
-- the night from the row's menu on the Clock in/out tab, and a second clock in and clock out opens
-- under their row. The night's times are typed stamps in attend_records with an N: reference (no
-- new column there); this table only says who was marked for the night on which day, so a night
-- can be set up before its times are known.
--
-- Who may write: the same people who mark leave - anyone who can open the tool.

create table if not exists attend_night (
  day        date not null,
  person     text not null references attend_people(id) on delete cascade,
  set_at     timestamptz not null default now(),
  set_by     uuid default auth.uid(),
  primary key (day, person)
);

create index if not exists attend_night_day on attend_night (day);

alter table attend_night enable row level security;
drop policy if exists "attend_night_read"  on attend_night;
drop policy if exists "attend_night_write" on attend_night;
create policy "attend_night_read"  on attend_night for select using (may_read('tool:attendance'));
create policy "attend_night_write" on attend_night for all using (may_read('tool:attendance')) with check (may_read('tool:attendance'));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attend_night') then
    execute 'alter publication supabase_realtime add table public.attend_night';
  end if;
end $$;

comment on table attend_night is 'Daily Attendance: who was marked for a night shift on which day (092). The night times are attend_records with an N: ref.';

-- check:
--   select count(*) from attend_night;   -- 0 on a fresh install, no error
