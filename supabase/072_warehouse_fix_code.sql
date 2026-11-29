-- 072_warehouse_fix_code.sql  ·  correct a code once, not five times
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 071.
--
-- The New materials tab lists codes the warehouse has seen that are
-- not in Material Codes, one line per code - and five items carrying
-- the same code can disagree about what it is. His screenshot has
-- exactly that: five rows of one code, one filed as RRU and four as
-- Other, because each was typed by whoever booked it in.
--
-- Correcting them one row at a time through the item editor is five
-- edits that can each be done differently, which is how they got out
-- of step in the first place. This takes the corrected values once
-- and applies them to every item carrying that code.
--
-- IT REPORTS WHAT IT CHANGED. "Updated" is not an answer when the
-- whole point is that you did not know how many rows were wrong; it
-- returns the count, and the page says it.
--
-- THE CODE ITSELF CAN BE CORRECTED, which is the awkward case: a
-- mistyped code is a different code, so the rows move from one to
-- another. If the new code is already in Material Codes, the rows
-- join it and take ITS name and category rather than the ones typed
-- here - the catalogue is the authority, and silently overwriting it
-- from a correction screen is how a catalogue stops being one.
--
-- Owner-only for the catalogue write, because materials_write is
-- is_owner() and this would otherwise be a side door into it. The
-- item update needs only tool:warehouse, the same as every other
-- correction, so a non-owner can still straighten the rows.

create or replace function wh_fix_code(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  old_code text := nullif(trim(p->>'code'),'');
  new_code text := nullif(trim(p->>'new_code'),'');
  nm text := nullif(trim(p->>'name'),'');
  ct text := nullif(trim(p->>'cat'),'');
  add_it boolean := coalesce((p->>'add_to_catalogue')::boolean, false);
  known materials; n int; moved boolean;
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;
  if old_code is null then raise exception 'Which code is being corrected?'; end if;
  new_code := coalesce(new_code, old_code);
  moved := new_code is distinct from old_code;

  if not exists (select 1 from wh_items where code = old_code) then
    raise exception 'Nothing in the warehouse carries the code %.', old_code;
  end if;

  /* THE CATALOGUE WINS WHERE IT HAS AN OPINION. Moving rows onto a
     code that is already known must not rewrite what that code means.

     materials stores descr and type, not name and cat - its type is
     the raw Material Codes wording ("BB,MPT,EXT,BB accs") and
     wh_items.cat is the short one the page shows ("Baseband"). The
     mapping between them lives in the page, in SHORT, so this takes
     the NAME from the catalogue and leaves the category to what was
     sent - which the page derives from the same catalogue row. It
     does not invent a category out of a type it cannot translate. */
  select * into known from materials where code = new_code;
  if found then
    nm := known.descr;
  end if;

  if nm is null then raise exception 'Give % a material name.', new_code; end if;

  update wh_items
     set code = new_code,
         name = nm,
         cat  = coalesce(ct, cat),
         is_new = not exists (select 1 from materials m where m.code = new_code)
   where code = old_code;
  get diagnostics n = row_count;

  /* and into the catalogue, if that was asked for and it is not
     already there. Owner-only, as materials_write is. */
  if add_it and not exists (select 1 from materials where code = new_code) then
    if not is_owner() then
      raise exception 'Only the owner adds a code to Material Codes. The % row% % been corrected.',
        n, case when n = 1 then '' else 's' end, case when n = 1 then 'has' else 'have' end;
    end if;
    insert into materials(code, descr, type) values (new_code, nm, coalesce(nullif(trim(p->>'type'),''), ct, 'Other'));
    update wh_items set is_new = false where code = new_code;
  end if;

  return jsonb_build_object('code', new_code, 'was', old_code,
                            'rows', n, 'moved', moved,
                            'in_catalogue', exists (select 1 from materials where code = new_code));
end $$;

revoke all on function wh_fix_code(jsonb) from public, anon;
grant execute on function wh_fix_code(jsonb) to authenticated;
