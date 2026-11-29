-- 074_warehouse_delete_lookup.sql  ·  take a wrong value off a list
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 073.
--
-- A value typed into a pick list stays there for ever. There is no
-- delete-lookup function anywhere in the repo and no button for one,
-- so a project typed twice with different spelling, or a vendor
-- entered as a test, sits in the dropdown until the end of time and
-- the next person picks the wrong one of the pair.
--
-- IT REFUSES A VALUE SOMETHING IS STILL USING, and says what. Removing
-- a project that forty notes are filed under would not delete those
-- notes - wh_lookups is only the list of suggestions - but it would
-- take the name out of the dropdown while the notes still read it,
-- so the next note for that project gets it typed slightly
-- differently and the pair is back. The refusal names one holder,
-- because "it is in use" sends him looking and "GRN-26-0004 has it"
-- sends him somewhere.
--
-- WHERE EACH KIND IS ACTUALLY USED, which is the whole of the work:
--
--   project   wh_notes.project, wh_items.project
--   party     wh_notes.party
--   source    wh_notes.from_wh, wh_items.from_wh
--   vendor    wh_items.vendor
--   location  wh_items.bin
--   purpose   wh_notes.purpose
--
-- Matched case-insensitively, because the list and the note were
-- typed by different people on different days.
--
-- Owner-only, like every other delete in this tool.

create or replace function wh_delete_lookup(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k text := nullif(trim(p->>'kind'),'');
  v text := nullif(trim(p->>'name'),'');
  holder text; what text; n int;
begin
  if not is_owner() then raise exception 'Only the owner can take a value off a list.'; end if;
  if k is null or v is null then raise exception 'Which value is being removed?'; end if;
  if not exists (select 1 from wh_lookups where kind = k and name = v) then
    raise exception '% is not on the % list.', v, k;
  end if;

  if k = 'project' then
    select id into holder from wh_notes where lower(project) = lower(v) limit 1;
    what := 'note';
    if holder is null then
      select coalesce(sn, name) into holder from wh_items where lower(project) = lower(v) limit 1;
      what := 'item';
    end if;
  elsif k = 'party' then
    select id into holder from wh_notes where lower(party) = lower(v) limit 1; what := 'note';
  elsif k = 'source' then
    select id into holder from wh_notes where lower(from_wh) = lower(v) limit 1;
    what := 'note';
    if holder is null then
      select coalesce(sn, name) into holder from wh_items where lower(from_wh) = lower(v) limit 1;
      what := 'item';
    end if;
  elsif k = 'vendor' then
    select coalesce(sn, name) into holder from wh_items where lower(vendor) = lower(v) limit 1; what := 'item';
  elsif k = 'location' then
    select coalesce(sn, name) into holder from wh_items where lower(bin) = lower(v) limit 1; what := 'item';
  elsif k = 'purpose' then
    select id into holder from wh_notes where lower(purpose) = lower(v) limit 1; what := 'note';
  else
    raise exception '% is not a list this knows about.', k;
  end if;

  if holder is not null then
    raise exception 'Cannot remove "%" - % % still has it. Change that first, or leave the value where it is.',
      v, what, holder;
  end if;

  delete from wh_lookups where kind = k and name = v;
  get diagnostics n = row_count;
  return jsonb_build_object('kind', k, 'name', v, 'removed', n);
end $$;

revoke all on function wh_delete_lookup(jsonb) from public, anon;
grant execute on function wh_delete_lookup(jsonb) to authenticated;
