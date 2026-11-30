-- 075_warehouse_fix_code_clear_and_keep.sql  ·  an empty code means cleared
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 072.
--
-- Two things he does most days, and neither of them worked.
--
-- CLEARING A CODE. 072 reads the new code with
--     new_code := coalesce(new_code, old_code)
-- so a blank arrives as "unchanged" and the code he just deleted comes
-- straight back, with a toast saying it saved. The function cannot tell
-- "not sent" from "emptied on purpose" - coalesce makes them the same
-- value - and no amount of inspecting a blank string will separate two
-- intentions that arrive looking identical. So the intent travels with
-- the payload instead: clear_code says the field was emptied
-- deliberately. A blank on its own still means "unchanged", which is
-- what every other caller relies on.
--
-- Afterwards those rows hold a name and no code. That is the shape most
-- of his inbound sheet already has, so they join those rows rather than
-- becoming a third kind of thing to deal with later.
--
-- A CATEGORY-ONLY SAVE. The page sends {code, cat, type} and no name.
-- nm is null, and 072 fills nm from the catalogue only when the code is
-- found there, so a code that is NOT in Material Codes falls through to
-- "Give % a material name." and the save is refused. That is exactly a
-- New-materials row - the only rows he ever needs to recategorise - so
-- the feature worked everywhere except where it was needed.
--
-- A name that was not sent is not a name being cleared. The rows keep
-- the one they have. The only place a name is still insisted on is
-- writing a catalogue row, where the column has to hold something, and
-- there it is taken from the items before it is demanded of him.
--
-- WHAT IS UNCHANGED. Every wh_items row carrying the old code still
-- takes the change - including when the new code is null - and the
-- number of rows changed still comes back. That count is the answer to
-- "how many were wrong", which is the thing he could not otherwise know.

create or replace function wh_fix_code(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  old_code text := nullif(trim(p->>'code'),'');
  new_code text := nullif(trim(p->>'new_code'),'');
  clear_it boolean := coalesce((p->>'clear_code')::boolean, false);
  nm text := nullif(trim(p->>'name'),'');
  ct text := nullif(trim(p->>'cat'),'');
  add_it boolean := coalesce((p->>'add_to_catalogue')::boolean, false);
  known materials; n int; moved boolean;
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;
  if old_code is null then raise exception 'Which code is being corrected?'; end if;

  /* Asked to empty it and to set it, in the same breath. One of the two
     is a mistake and there is no way to tell which, so neither is
     guessed at. */
  if clear_it and new_code is not null then
    raise exception 'Asked to clear the code and to set it to % at the same time.', new_code;
  end if;

  if clear_it then new_code := null;
  else new_code := coalesce(new_code, old_code); end if;
  moved := new_code is distinct from old_code;

  if not exists (select 1 from wh_items where code = old_code) then
    raise exception 'Nothing in the warehouse carries the code %.', old_code;
  end if;

  /* THE CATALOGUE WINS WHERE IT HAS AN OPINION. Moving rows onto a code
     that is already known must not rewrite what that code means.

     materials stores descr and type, not name and cat - its type is the
     raw Material Codes wording ("BB,MPT,EXT,BB accs") and wh_items.cat
     is the short one the page shows ("Baseband"). The mapping between
     them lives in the page, in SHORT, so this takes the NAME from the
     catalogue and leaves the category to what was sent - which the page
     derives from the same catalogue row. It does not invent a category
     out of a type it cannot translate.

     A cleared code has no catalogue entry to consult, so this is only
     asked when there is still a code to ask about. */
  if new_code is not null then
    select * into known from materials where code = new_code;
    if found then nm := known.descr; end if;
  end if;

  /* Writing a catalogue row is the one place a name is still required,
     because the column has to hold something. Take it off the items
     before asking him for it - they already carry one. */
  if add_it and nm is null then
    select nullif(trim(i.name),'') into nm from wh_items i
     where i.code = old_code and nullif(trim(i.name),'') is not null limit 1;
    if nm is null then
      raise exception 'Give % a material name before adding it to Material Codes.', new_code;
    end if;
  end if;

  update wh_items
     set code = new_code,
         /* not sent is not cleared */
         name = coalesce(nm, name),
         cat  = coalesce(ct, cat),
         /* with no code there is nothing for the catalogue to know
            about, so the row reads as new - which is what it is */
         is_new = not exists (select 1 from materials m where m.code = new_code)
   where code = old_code;
  get diagnostics n = row_count;

  /* and into the catalogue, if that was asked for and it is not already
     there. Owner-only, as materials_write is. Never for a cleared code:
     there would be nothing to key it on. */
  if add_it and new_code is not null and not exists (select 1 from materials where code = new_code) then
    if not is_owner() then
      raise exception 'Only the owner adds a code to Material Codes. The % row% % been corrected.',
        n, case when n = 1 then '' else 's' end, case when n = 1 then 'has' else 'have' end;
    end if;
    insert into materials(code, descr, type) values (new_code, nm, coalesce(nullif(trim(p->>'type'),''), ct, 'Other'));
    update wh_items set is_new = false where code = new_code;
  end if;

  return jsonb_build_object('code', new_code, 'was', old_code,
                            'rows', n, 'moved', moved, 'cleared', clear_it,
                            'in_catalogue', new_code is not null
                              and exists (select 1 from materials where code = new_code));
end $$;

revoke all on function wh_fix_code(jsonb) from public, anon;
grant execute on function wh_fix_code(jsonb) to authenticated;
