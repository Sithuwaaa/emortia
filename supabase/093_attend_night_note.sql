-- 093_attend_night_note.sql  ·  Daily Attendance: a note on the night shift
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 092.
--
-- The day already carries a note: attend_work (083), one per person per day, written from the
-- row's menu and shown under the row. The night is a second shift under that same row and had
-- nowhere to say what was done on it.
--
-- It lives on the night rather than in attend_work for two reasons. attend_work's key is
-- (day, person), so there is no room for a second note without changing its primary key. And
-- the night's note belongs to the night: taking the night shift off with the x on its row
-- deletes the attend_night row, and the note goes with it, which is what that x already means.
--
-- Who may write: unchanged - the same people who may write the night itself.
--
-- NOT LOGGED TO THE INBOX. attend_work has a trigger that keeps every version of a day note in
-- attend_activity; attend_night has no trigger at all, so neither the night mark (092) nor this
-- note is kept in the history. That is an asymmetry, not an oversight - logging the note while
-- the mark itself goes unlogged would be odder still. If the history should cover nights, it
-- wants one migration covering the mark and the note together.

alter table attend_night add column if not exists note text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'attend_night_note_len') then
    alter table attend_night add constraint attend_night_note_len
      check (note is null or length(btrim(note)) between 1 and 1000);
  end if;
end $$;

comment on column attend_night.note is
  'Daily Attendance: what was done on the night shift (093). Null means no note - the day''s own note is attend_work.';

-- check:
--   select count(*) from attend_night where note is not null;   -- 0 on a fresh install, no error
