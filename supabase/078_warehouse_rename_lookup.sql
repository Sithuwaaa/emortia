-- 078_warehouse_rename_lookup.sql  ·  correct a value on a list
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 074.
--
-- 074 gave the lists a delete and said why: a project typed twice with
-- different spelling sits in the dropdown for ever and the next person
-- picks the wrong one of the pair. But delete refuses a value anything
-- is still using, and a misspelling is almost always already in use -
-- that is how it was noticed. So the one case the delete was built for
-- is the one case it cannot help with.
--
-- Renaming is what was actually wanted. "Tooway Pahse 2" is not a
-- different project from "Tooway Phase 2"; it is the same project
-- spelled wrong on the day it was typed, and every note filed under it
-- belongs to the right one.
--
-- IT MOVES THE NOTES TOO, WHICH IS THE WHOLE POINT. wh_lookups is only
-- the list of suggestions; the value itself is a plain string copied
-- onto each note and item when it was picked. Renaming the suggestion
-- and leaving the copies behind would produce exactly the state 074 was
-- written to prevent - a name in the dropdown that no record matches,
-- and forty records reading a name that is not offered any more. So
-- every holder column moves in the same transaction as the list entry.
--
-- WHERE EACH KIND IS HELD - the same map 074 uses, and the same reason
-- for listing it out rather than deriving it: there is no column naming
-- its own lookup kind, so this is the only place that knows.
--
--   project   wh_notes.project, wh_items.project
--   party     wh_notes.party
--   source    wh_notes.from_wh, wh_items.from_wh
--   vendor    wh_items.vendor
--   location  wh_items.bin
--   purpose   wh_notes.purpose
--
-- MATCHED CASE-INSENSITIVELY, WRITTEN EXACTLY. The list and the note
-- were typed by different people on different days, so "tooway phase 2"
-- on a note is the same value as "Tooway Phase 2" on the list and has to
-- move with it. What lands is the new spelling exactly as given - the
-- point of the rename is usually the capitals.
--
-- RENAMING ONTO A NAME THAT IS ALREADY THERE IS A MERGE, and it is
-- allowed, because that is the second half of the same problem: once the
-- pair exists, the fix is to fold one into the other. It is not silent -
-- the result says merged, and the count of records moved is returned so
-- the page can say how many. The duplicate list row is deleted rather
-- than left as an orphan.
--
-- CHANGING ONLY THE CAPITALS IS NOT A MERGE. "tooway phase 2" ->
-- "Tooway Phase 2" matches itself case-insensitively, so a naive merge
-- check would call it a duplicate and refuse. It is the commonest reason
-- to rename anything here, so it is handled first and explicitly.
--
-- NOTHING ELSE IS TOUCHED. Not wh_lines, which holds no names; not the
-- note numbers, which carry no project; not in_note or out_note. A
-- rename is a spelling correction, not a re-filing.
--
-- Owner-only, like the delete and like every other list change.

create or replace function wh_rename_lookup(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k    text := nullif(trim(p->>'kind'),'');
  v    text := nullif(trim(p->>'from'),'');
  w    text := nullif(trim(p->>'to'),'');
  merged boolean := false;
  moved  int := 0;
  n      int;
begin
  if not is_owner() then raise exception 'Only the owner can rename a value on a list.'; end if;
  if k is null or v is null then raise exception 'Which value is being renamed?'; end if;
  if w is null then raise exception 'What should "%" be called?', v; end if;
  if k not in ('project','party','source','vendor','location','purpose') then
    raise exception '% is not a list this knows about.', k;
  end if;
  if not exists (select 1 from wh_lookups where kind = k and name = v) then
    raise exception '% is not on the % list.', v, k;
  end if;
  if v = w then
    return jsonb_build_object('kind',k,'from',v,'to',w,'moved',0,'merged',false,'changed',false);
  end if;

  /* a different value that already carries the new name - a real merge.
     lower(v) = lower(w) is the capitals-only case and is not one. */
  if lower(v) <> lower(w)
     and exists (select 1 from wh_lookups where kind = k and lower(name) = lower(w)) then
    merged := true;
  end if;

  /* the list first, so a failure below rolls both back together */
  if merged then
    delete from wh_lookups where kind = k and name = v;
  else
    update wh_lookups set name = w where kind = k and name = v;
  end if;

  if k = 'project' then
    update wh_notes set project = w where lower(project) = lower(v);
    get diagnostics n = row_count; moved := moved + n;
    update wh_items set project = w where lower(project) = lower(v);
    get diagnostics n = row_count; moved := moved + n;

  elsif k = 'party' then
    update wh_notes set party = w where lower(party) = lower(v);
    get diagnostics n = row_count; moved := moved + n;

  elsif k = 'source' then
    update wh_notes set from_wh = w where lower(from_wh) = lower(v);
    get diagnostics n = row_count; moved := moved + n;
    update wh_items set from_wh = w where lower(from_wh) = lower(v);
    get diagnostics n = row_count; moved := moved + n;

  elsif k = 'vendor' then
    update wh_items set vendor = w where lower(vendor) = lower(v);
    get diagnostics n = row_count; moved := moved + n;

  elsif k = 'location' then
    update wh_items set bin = w where lower(bin) = lower(v);
    get diagnostics n = row_count; moved := moved + n;

  elsif k = 'purpose' then
    update wh_notes set purpose = w where lower(purpose) = lower(v);
    get diagnostics n = row_count; moved := moved + n;
  end if;

  /* the pair cannot survive this: whichever row kept the name, there is
     exactly one left on the list carrying it */
  if (select count(*) from wh_lookups where kind = k and lower(name) = lower(w)) <> 1 then
    raise exception 'Renaming "%" to "%" would leave % copies of it on the % list.',
      v, w, (select count(*) from wh_lookups where kind = k and lower(name) = lower(w)), k;
  end if;
  if exists (select 1 from wh_lookups where kind = k and name = v) then
    raise exception '"%" is still on the % list after being renamed.', v, k;
  end if;

  return jsonb_build_object('kind',k,'from',v,'to',w,
                            'moved',moved,'merged',merged,'changed',true);
end $$;

revoke all on function wh_rename_lookup(jsonb) from public, anon;
grant execute on function wh_rename_lookup(jsonb) to authenticated;
