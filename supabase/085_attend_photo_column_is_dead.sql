-- 085_attend_photo_column_is_dead.sql  ·  Daily Attendance: label the column that lies
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Changes no data, no behaviour and no schema.
-- It writes one comment.
--
-- WHY THIS EXISTS AT ALL. attend_records has two photo columns and only one of them is a photo:
--
--     photo_data   the picture the crew phone took, a base64 data URI, ~35 kB
--     photo        text not null default ''  -  always the empty string
--
-- Nothing reads `photo`. The only thing that writes it is the attend_clock RPC, which names it in its
-- insert and sets it to '', which is what its own default would have done anyway.
--
-- The reason it is worth a migration of its own is that the column does not merely sit there - it
-- answers questions wrongly. `not null default ''` means "where photo is not null" returns every row
-- in the table, so a null check on it reports 14 photographs where there are 3. That is exactly what
-- it did on the first look at why no picture was reaching the page.
--
-- NOT DROPPED HERE, DELIBERATELY. Dropping it is four moving parts on the clock-in path - this
-- migration, the attend_clock RPC, and the three writers in tools/_lib/db.js that still name it - and
-- that belongs in a commit of its own with nothing else in flight. Until then the column is labelled,
-- so the next person to read the schema is told before they trust it.

comment on column attend_records.photo is
  'DEAD - always empty string. The picture is in photo_data.';
