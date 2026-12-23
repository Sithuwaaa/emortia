-- 084_wh_activity.sql  ·  Tooway Warehouse: the Inbox's history - every note, line and change, kept for good
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs the warehouse tables (wh_notes, wh_lines,
-- wh_items, wh_materials, wh_lookups) and profiles.
--
-- The bell opens an Inbox that lists everything that happens in the warehouse: an inbound note
-- (new stock or a return from site) and the lines on it, an outbound note to a site or a third party,
-- a line added to or taken off a note later, a serial number set, a code or name corrected, stock
-- reconciled or removed, a material pinned or given a minimum, a Settings list changed. Newest
-- first, with who did it and when.
--
-- HOW IT IS FILLED. Triggers on those tables write one line per change. The page never writes here,
-- so the history cannot be edited from the page and cannot miss a change made some other way - the
-- wh_* functions, an import, the SQL editor. It starts empty: what happened before this was run is
-- not in it. Changes the notes make to stock as a matter of course (status, quantities left, the
-- note an item went out on) are not lines of their own - the note and its lines already say them.
--
-- IT NEVER LOSES A ROW. There is no update or delete policy, and a trigger refuses UPDATE, DELETE
-- and TRUNCATE on the table for everybody - the owner, the service role and the SQL editor
-- included. Deleting a note deletes the note; the lines saying it was made, and that it was
-- deleted, stay. To take the guard off, a person has to drop the trigger on purpose.
--
-- WHO MAY READ IT. Whoever may read the warehouse - may_read('tool:warehouse'), the same test as
-- the tool's own read policies. Nobody may insert directly.

create table if not exists wh_activity (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      uuid,
  actor_name text,
  action     text not null,   -- add | edit | remove | sn | rename | reconcile | pin | unpin | min
  kind       text not null,   -- note | line | item | material | list
  note_kind  text,            -- GRN | SRN | OBN, for notes and their lines
  name       text,            -- the note number, the material, the list entry - in words
  detail     text,            -- what changed, in words
  ref        text,            -- the note the line belongs to, or the item's id
  qty        numeric
);
create index if not exists wh_activity_at on wh_activity (id desc);

alter table wh_activity enable row level security;
drop policy if exists "wh_activity_read" on wh_activity;
create policy "wh_activity_read" on wh_activity for select using (may_read('tool:warehouse'));
revoke insert, update, delete, truncate on wh_activity from anon, authenticated;

-- the guard: nothing written here is ever changed or taken away
create or replace function wh_activity_keep() returns trigger
language plpgsql as $$
begin
  raise exception 'The warehouse inbox keeps every line - it cannot be changed or deleted.';
end $$;
drop trigger if exists wh_activity_keep_rows on wh_activity;
drop trigger if exists wh_activity_keep_all  on wh_activity;
create trigger wh_activity_keep_rows before update or delete on wh_activity
  for each row execute function wh_activity_keep();
create trigger wh_activity_keep_all before truncate on wh_activity
  for each statement execute function wh_activity_keep();

create or replace function wh_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  who  text := coalesce((select username from profiles where id = auth.uid()), '');
  nk   text;
  it   record;
  diff text[] := '{}';
  k    text;
  o    jsonb;
  n    jsonb;
begin
  -------------------------------------------------------------------- notes
  if TG_TABLE_NAME = 'wh_notes' then
    if TG_OP = 'INSERT' then
      insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref)
        values (uid, who, 'add', 'note', new.kind, new.id,
                concat_ws(' · ',
                  case when new.kind = 'OBN' then coalesce(nullif(new.site_name, ''), nullif(new.party, ''), new.site_id)
                       when new.kind = 'SRN' then coalesce(nullif(new.site_name, ''), new.site_id) end,
                  nullif(new.project, ''), nullif(new.ref, '')),
                new.id);
    elsif TG_OP = 'DELETE' then
      insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref)
        values (uid, who, 'remove', 'note', old.kind, old.id,
                coalesce(nullif(old.site_name, ''), nullif(old.party, ''), nullif(old.project, '')), old.id);
    elsif new.removed_on is not null and old.removed_on is null then
      insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref)
        values (uid, who, 'remove', 'note', new.kind, new.id, 'marked removed', new.id);
    else
      o := to_jsonb(old); n := to_jsonb(new);
      for k in select key from jsonb_each(n) loop
        if k not in ('created_at', 'created_by') and (n -> k) is distinct from (o -> k) then
          diff := diff || (case k when 'note_date' then 'date' when 'note_time' then 'time' when 'site_id' then 'site'
                                  when 'site_name' then 'site' when 'reservation_no' then 'reservation no' when 'party_ref' then 'reference'
                                  when 'by_name' then 'received by' when 'issued_by' then 'issued by' when 'requested_by' then 'requested by'
                                  when 'driver_nic' then 'driver NIC' when 'issued_contact' then 'contact' when 'from_wh' then 'from warehouse'
                                  when 'is_local' then 'local' else replace(k, '_', ' ') end);
        end if;
      end loop;
      select array_agg(distinct d) into diff from unnest(diff) d;
      if coalesce(array_length(diff, 1), 0) > 0 then
        insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref)
          values (uid, who, 'edit', 'note', new.kind, new.id, array_to_string(diff, ', ') || ' changed', new.id);
      end if;
    end if;
    return null;
  end if;

  -------------------------------------------------------------------- lines
  if TG_TABLE_NAME = 'wh_lines' then
    if TG_OP = 'DELETE' then
      nk := (select kind from wh_notes where id = old.note_id);
      select code, name, uom into it from wh_items where id = old.item_id;
      insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref, qty)
        values (uid, who, 'remove', 'line', nk, concat_ws(' ', it.code, it.name), it.uom, old.note_id, old.qty);
    else
      nk := (select kind from wh_notes where id = new.note_id);
      select code, name, uom into it from wh_items where id = new.item_id;
      if TG_OP = 'INSERT' then
        insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref, qty)
          values (uid, who, 'add', 'line', nk, concat_ws(' ', it.code, it.name), it.uom, new.note_id, new.qty);
      elsif (new.qty, new.cut_from, new.cut_to, new.remarks) is distinct from (old.qty, old.cut_from, old.cut_to, old.remarks) then
        insert into wh_activity(actor, actor_name, action, kind, note_kind, name, detail, ref, qty)
          values (uid, who, 'edit', 'line', nk, concat_ws(' ', it.code, it.name),
                  case when new.qty is distinct from old.qty then 'quantity ' || coalesce(old.qty::text, '') || ' → ' || coalesce(new.qty::text, '')
                       else 'details changed' end,
                  new.note_id, new.qty);
      end if;
    end if;
    return null;
  end if;

  -------------------------------------------------------------------- stock
  if TG_TABLE_NAME = 'wh_items' then
    if TG_OP = 'DELETE' then
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref, qty)
        values (uid, who, 'remove', 'item', concat_ws(' ', old.code, old.name),
                nullif(concat_ws(' · ', nullif(old.sn, ''), nullif(old.in_note, '')), ''), old.id::text, old.qty);
      return null;
    end if;
    if TG_OP = 'INSERT' then return null; end if;   -- new stock arrives on a note; its line says so
    if new.reconciled_at is not null and old.reconciled_at is null then
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref, qty)
        values (uid, who, 'reconcile', 'item', concat_ws(' ', new.code, new.name), nullif(new.sn, ''), new.id::text, new.qty);
    end if;
    if coalesce(new.sn, '') is distinct from coalesce(old.sn, '') then
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'sn', 'item', concat_ws(' ', new.code, new.name),
                case when coalesce(old.sn, '') = '' then new.sn else old.sn || ' → ' || coalesce(new.sn, '') end, new.id::text);
    end if;
    if new.code is distinct from old.code or new.name is distinct from old.name then
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'rename', 'item', concat_ws(' ', new.code, new.name),
                'was ' || concat_ws(' ', old.code, old.name), new.id::text);
    end if;
    if (new.bin, new.remarks, new.cond, new.drum_name, new.pack, new.vendor, new.project)
       is distinct from (old.bin, old.remarks, old.cond, old.drum_name, old.pack, old.vendor, old.project) then
      if new.bin       is distinct from old.bin       then diff := diff || 'location'::text;  end if;
      if new.remarks   is distinct from old.remarks   then diff := diff || 'remarks'::text;   end if;
      if new.cond      is distinct from old.cond      then diff := diff || 'condition'::text; end if;
      if new.drum_name is distinct from old.drum_name then diff := diff || 'drum'::text;      end if;
      if new.pack      is distinct from old.pack      then diff := diff || 'pack'::text;      end if;
      if new.vendor    is distinct from old.vendor    then diff := diff || 'vendor'::text;    end if;
      if new.project   is distinct from old.project   then diff := diff || 'project'::text;   end if;
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref)
        values (uid, who, 'edit', 'item', concat_ws(' ', new.code, new.name), array_to_string(diff, ', ') || ' changed', new.id::text);
    end if;
    return null;
  end if;

  ---------------------------------------------------------------- materials
  if TG_TABLE_NAME = 'wh_materials' then
    if TG_OP = 'DELETE' then return null; end if;
    if coalesce(new.pinned, false) is distinct from coalesce(case when TG_OP = 'UPDATE' then old.pinned end, false) then
      insert into wh_activity(actor, actor_name, action, kind, name, ref)
        values (uid, who, case when new.pinned then 'pin' else 'unpin' end, 'material',
                concat_ws(' ', new.code, (select name from wh_items where code = new.code order by id desc limit 1)), new.code);
    end if;
    if new.min_qty is distinct from (case when TG_OP = 'UPDATE' then old.min_qty end) then
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref, qty)
        values (uid, who, 'min', 'material',
                concat_ws(' ', new.code, (select name from wh_items where code = new.code order by id desc limit 1)),
                case when new.min_qty is null then 'minimum taken off' else 'minimum set to ' || new.min_qty end, new.code, new.min_qty);
    end if;
    return null;
  end if;

  ------------------------------------------------------------ Settings lists
  if TG_TABLE_NAME = 'wh_lookups' then
    if TG_OP = 'INSERT' then
      insert into wh_activity(actor, actor_name, action, kind, name, detail) values (uid, who, 'add', 'list', new.name, new.kind);
    elsif TG_OP = 'DELETE' then
      insert into wh_activity(actor, actor_name, action, kind, name, detail) values (uid, who, 'remove', 'list', old.name, old.kind);
    elsif new.name is distinct from old.name then
      insert into wh_activity(actor, actor_name, action, kind, name, detail)
        values (uid, who, 'rename', 'list', new.name, new.kind || ' · was ' || old.name);
    end if;
    return null;
  end if;

  return null;
end $$;

drop trigger if exists wh_notes_log     on wh_notes;
drop trigger if exists wh_lines_log     on wh_lines;
drop trigger if exists wh_items_log     on wh_items;
drop trigger if exists wh_materials_log on wh_materials;
drop trigger if exists wh_lookups_log   on wh_lookups;
create trigger wh_notes_log     after insert or update or delete on wh_notes     for each row execute function wh_log();
create trigger wh_lines_log     after insert or update or delete on wh_lines     for each row execute function wh_log();
create trigger wh_items_log     after update or delete on wh_items               for each row execute function wh_log();
create trigger wh_materials_log after insert or update on wh_materials           for each row execute function wh_log();
create trigger wh_lookups_log   after insert or update or delete on wh_lookups   for each row execute function wh_log();

-- the Inbox updates live: new lines are sent to the open page as they are written
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'wh_activity') then
    execute 'alter publication supabase_realtime add table public.wh_activity';
  end if;
end $$;

comment on table wh_activity is
  'Tooway Warehouse inbox: one line per change, written by triggers. Never updated or deleted (084).';
