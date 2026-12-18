-- Emortia · migration 081 — the team directory's own facts
-- Run in Supabase → SQL Editor → New query. Safe to run more than once.
-- Needs 019 (attend_people).
--
-- WHAT THIS ADDS AND WHY
--
-- The Team tab in Daily Attendance became a directory rather than a second
-- attendance sheet (17 Dec 2026): a photo, the phone, the date of birth, the
-- gender, and how much leave the person is owed in a year. The leave they have
-- taken is not stored - the page counts it from attend_leave - so only the
-- allowance is a column here.
--
-- photo is a small JPEG as a data URL. The page squares and shrinks it to 256
-- pixels before saving, so a roster of thirty is well under a megabyte; db.js
-- refuses anything that is not an image or is larger than that.
--
-- The columns are all optional. Nothing already on the roster changes, and the
-- page reads the old columns alone until this has been run.

alter table attend_people add column if not exists photo       text;
alter table attend_people add column if not exists dob         date;
alter table attend_people add column if not exists gender      text;
alter table attend_people add column if not exists leave_total numeric(4,1);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'attend_people_gender_shape'
                  and conrelid = 'public.attend_people'::regclass) then
    alter table attend_people add constraint attend_people_gender_shape
      check (gender is null or gender in ('male', 'female')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'attend_people_leave_shape'
                  and conrelid = 'public.attend_people'::regclass) then
    alter table attend_people add constraint attend_people_leave_shape
      check (leave_total is null or (leave_total >= 0 and leave_total <= 60)) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'attend_people_photo_shape'
                  and conrelid = 'public.attend_people'::regclass) then
    alter table attend_people add constraint attend_people_photo_shape
      check (photo is null or (photo like 'data:image/%' and length(photo) <= 200000)) not valid;
  end if;
end $$;

comment on column attend_people.photo is 'A 256-pixel square JPEG as a data URL, made small by the page before saving.';
comment on column attend_people.dob is 'Date of birth, as the office has it.';
comment on column attend_people.gender is 'male or female, or empty.';
comment on column attend_people.leave_total is 'Days of leave owed in a year. Taken is counted from attend_leave, not stored.';
