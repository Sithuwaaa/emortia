-- 091_wh_source_logged.sql  ·  the field that moves the stock figure is logged, and a row records who
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 084 (wh_activity, wh_log).
--
-- WHY. wh_items.source decides whether a quantity draws the stock row down. An out row flagged
-- 'direct' reached site before the warehouse booked it in, so it deliberately never decrements the
-- row, and stock() subtracts it instead: left = inQty - direct. Unset that flag and `direct` falls,
-- Left rises, the stock row does not move, and nothing anywhere says a thing happened.
--
-- That is not hypothetical. On 23 December 2026 two out rows against one cable code - 640 m and 770 m -
-- stopped reading 'direct'. The Overview overstated by 1,410 m. It took three days to find, and it
-- was found by reading wh_lines against wh_items, not by reading any log, because:
--
--   1. wh_log's wh_items branch recorded reconciled_at, sn, code, name, bin, remarks, cond,
--      drum_name, pack, vendor and project. Not source. The one field that moves the figure was the
--      one field not logged. wh_activity is empty at the minute of the change.
--   2. wh_items had updated_at and no updated_by, so even the row itself could not say who.
--
-- This closes both. Nothing in the page changes how it writes; the triggers do the recording, so no
-- write path can skip it - the wh_* functions, an import, or the SQL editor.
--
-- WHAT A SOURCE CHANGE NOW READS AS. Its own line, with both values and whether the change crossed
-- the direct boundary - because "new → local" does not move any figure and "direct → new" moves it
-- by the whole quantity, and an inbox line that cannot tell those apart is the line that was missed.
--
-- updated_by IS NOT FORGEABLE AND NOT INHERITED. A BEFORE trigger writes auth.uid() over whatever
-- the statement supplied, on every insert and every update. Where there is no signed-in user - the
-- SQL editor, the service role - it writes null, which is the truthful answer and not the previous
-- name carried forward: "who last changed this row" has to mean the last change.
--
-- The suite holds the other half: tools/_lib/wh-source-log.test.js asserts that source is logged
-- here, and keeps the DECLARED list of fields the item editor can send that this still does not
-- record, so the next one cannot be added quietly. No new field is logged beyond source.

alter table wh_items add column if not exists updated_by uuid;

comment on column wh_items.updated_by is
  'Who last wrote this row - auth.uid(), stamped by wh_stamp_actor (091). Null means no signed-in '
  'user made that write: the SQL editor or the service role. It is overwritten on every write and '
  'is never carried forward, so it always answers for the LAST change, not an earlier one.';

-- who, stamped at the table so no write path can leave it out
create or replace function wh_stamp_actor() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_by = auth.uid();
  return new;
end $$;

drop trigger if exists wh_items_actor on wh_items;
create trigger wh_items_actor before insert or update on wh_items
  for each row execute function wh_stamp_actor();

-- 084's wh_log, with the source branch added to the wh_items section. Everything else is 084 word
-- for word; the whole function is restated because create or replace takes no patch.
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

    -- 091: HOW IT ARRIVED. Its own line, both values, and whether the change crossed the direct
    -- boundary - the only part of a source change that moves a published figure.
    if coalesce(new.source, '') is distinct from coalesce(old.source, '') then
      insert into wh_activity(actor, actor_name, action, kind, name, detail, ref, qty)
        values (uid, who, 'source', 'item', concat_ws(' ', new.code, new.name),
                'how it arrived: ' || coalesce(nullif(old.source, ''), '(none)')
                  || ' → ' || coalesce(nullif(new.source, ''), '(none)')
                  || case when new.status = 'out'
                            and (old.source = 'direct') is distinct from (new.source = 'direct')
                          then case when new.source = 'direct'
                                    then ' · now counts as a direct issue, so Left falls by this quantity'
                                    else ' · no longer counts as a direct issue, so Left rises by this quantity'
                               end
                          else '' end,
                new.id::text, new.qty);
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

comment on function wh_log() is
  'Writes wh_activity. The wh_items branch logs source as its own line (091) because it is the field '
  'that decides whether a quantity draws the stock row down. tools/_lib/wh-source-log.test.js holds '
  'the list of item-editor fields this still does not record.';
