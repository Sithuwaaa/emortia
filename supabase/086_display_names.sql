-- 086_display_names.sql  ·  people are written down by their name, not their sign-in username
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Best run after 083 and 084, so the triggers they
-- add are covered too; anything added later can run it again.
--
-- Sithara signs in as "Sithuwaaa", and that username was what every tool wrote down: "Received by",
-- WH24 collections, typed stamps, team checks, uploads, the Inbox histories. The username stays what
-- he signs in with. What is written on records becomes the name - "Sithara".
--
--   1. profiles.display_name, set for Sithuwaaa. The pages take the same name from ACCESS_NAMES in
--      access-config.js, so a name typed on the page and one written by a trigger agree.
--   2. Every database function that wrote the username now writes the display name when there is
--      one: each function whose body reads (select username from profiles where id = auth.uid()) is
--      rewritten in place to prefer display_name. Found by its text, so nothing is copied by hand.
--   3. What is already stored is renamed, table by table, below.
--
-- THE TWO INBOX HISTORIES. attend_activity and wh_activity refuse every update - that is the point of
-- them. This migration lifts that guard for one statement each, to rename Sithuwaaa to Sithara in the
-- "who did it" column only, and puts the guard back in the same transaction. Nothing else in them is
-- touched, and no line is removed.

begin;

alter table profiles add column if not exists display_name text;
update profiles set display_name = 'Sithara' where lower(username) = 'sithuwaaa' and display_name is distinct from 'Sithara';

-- 2. the functions
do $$
declare f record; def text; pat text := '(select username from profiles where id = auth.uid())';
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and position(pat in pg_get_functiondef(p.oid)) > 0 loop
    def := replace(pg_get_functiondef(f.oid), pat,
                   '(select coalesce(nullif(display_name, ''''), username) from profiles where id = auth.uid())');
    execute def;
  end loop;
end $$;

-- 3. what is already stored
do $$
declare t record; n int;
begin
  for t in select * from (values
      ('wh_notes', 'by_name'), ('wh_notes', 'issued_by'), ('wh_notes', 'requested_by'), ('wh_notes', 'receiver'),
      ('wh24_marks', 'collected_by'), ('wh24_sync', 'checked_by'),
      ('team_people', 'verified_name'), ('design_batches', 'uploaded_name'), ('attend_people', 'name')) v(tb, col) loop
    -- relkind, not information_schema.columns: that view lists views beside tables with nothing to tell
    -- them apart, so wh24_status - a view over wh24_marks and others - passed the guard and the update
    -- failed with "cannot update view". Only r (table) and p (partitioned table) are updatable here.
    if exists (select 1 from pg_attribute a
                 join pg_class c on c.oid = a.attrelid
                 join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and c.relname = t.tb
                  and a.attname = t.col and a.attnum > 0
                  and not a.attisdropped
                  and c.relkind in ('r','p')) then
      execute format('update public.%I set %I = ''Sithara'' where lower(%I) = ''sithuwaaa''', t.tb, t.col, t.col);
    end if;
  end loop;
  -- a stamp typed by the office carries its author in its reference: M:Sithuwaaa
  update attend_records set ref = 'M:Sithara' where lower(ref) = 'm:sithuwaaa';
end $$;

-- the Inbox histories: the guard lifted for this one rename, and put back
do $$
begin
  if to_regclass('public.attend_activity') is not null then
    alter table attend_activity disable trigger attend_activity_keep_rows;
    update attend_activity set actor_name = 'Sithara' where lower(actor_name) = 'sithuwaaa';
    alter table attend_activity enable trigger attend_activity_keep_rows;
  end if;
  if to_regclass('public.wh_activity') is not null then
    alter table wh_activity disable trigger wh_activity_keep_rows;
    update wh_activity set actor_name = 'Sithara' where lower(actor_name) = 'sithuwaaa';
    alter table wh_activity enable trigger wh_activity_keep_rows;
  end if;
end $$;

commit;
