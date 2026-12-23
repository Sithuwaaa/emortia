-- 087_warehouse_owner_writes.sql  ·  Tooway Warehouse: Tooway can see it, only the owner can change it
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs the warehouse (wh_*) functions and tables.
--
-- He asked that only he changes the warehouse and that Tooway people can see it. The page now hides every
-- control that changes anything from anyone but the owner, and refuses the writes before it sends them - but
-- a page is not a guard: anyone signed in could still call the functions or write the tables directly. This
-- is the guard.
--
--   1. Every warehouse function that writes - filing a note, an outbound, a return, an edit, a reconcile, a
--      code fix, the next note number - now starts by refusing anyone who is not the owner. Found by name
--      and rewritten in place, as 086 did, so nothing is copied by hand: the line goes in right after the
--      body's first BEGIN, and a function that already has it is left alone. The delete functions already
--      check is_owner() and are not touched.
--   2. The table policies that let any reader write - wh_items update, wh_lookups insert, wh_materials
--      insert and update - are narrowed to the owner. Reading is unchanged: may_read('tool:warehouse').
--   3. The feature's tier moves from 'mine' to 'tooway', so Tooway accounts can open the tool (as viewers).
--      The Owner page's switch still overrides it either way.
--
-- What stays open to readers: reading everything, and the Inbox history (084), which nobody writes directly.

begin;

-- 1. the write functions
do $$
declare
  fn    text;
  f     record;
  def   text;
  body  int;
  hit   int;
  guard text := E'\n  /* 087 */ if not is_owner() then raise exception ''View only - only the owner can change the warehouse.''; end if;';
begin
  foreach fn in array array['wh_inbound','wh_outbound','wh_reconcile','wh_return','wh_update_item','wh_update_note',
                             'wh_mark_reconciled','wh_next','wh_fix_code'] loop
    for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = fn loop
      def := pg_get_functiondef(f.oid);
      if position('/* 087 */' in def) > 0 then continue; end if;
      body := position('$function$' in def);
      if body = 0 then raise exception '087: % has no $function$ body', fn; end if;
      -- the character just past the body's first line-starting BEGIN
      hit := regexp_instr(substr(def, body), E'\\nbegin\\M', 1, 1, 1, 'i');
      if hit = 0 then raise exception '087: could not find where % begins', fn; end if;
      hit := body + hit - 1;
      def := substr(def, 1, hit - 1) || guard || substr(def, hit);
      execute def;
    end loop;
  end loop;
end $$;

-- 2. the table policies
drop policy if exists "wh_items_update" on wh_items;
create policy "wh_items_update" on wh_items for update using (is_owner()) with check (is_owner());

drop policy if exists "wh_lookups_insert" on wh_lookups;
create policy "wh_lookups_insert" on wh_lookups for insert with check (is_owner());

drop policy if exists "wh_materials_write" on wh_materials;
create policy "wh_materials_write" on wh_materials for insert with check (is_owner());
drop policy if exists "wh_materials_update" on wh_materials;
create policy "wh_materials_update" on wh_materials for update using (is_owner()) with check (is_owner());

-- 3. who can open it
update feature_locks set tier = 'tooway' where feature = 'tool:warehouse' and tier is distinct from 'tooway';

commit;
