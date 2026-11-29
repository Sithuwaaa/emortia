-- 073_warehouse_reconcile_direct.sql  ·  a flag you can put down
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 072.
--
-- WHAT WAS ALREADY TRUE, checked on the page before writing a line of
-- this: issuing something that was never booked in ALREADY WORKS. A
-- row with a name and a quantity and no stock behind it goes out as a
-- direct issue - wh_add_outbound_line creates the item with
-- source='direct' and marks it out - and Inventory has shown it as
-- "DIRECT ISSUE · NOT RECEIVED" since 048. The warehouse ran for
-- years before the tool, so that path had to exist and it does.
--
-- WHAT WAS MISSING is the other half. The flag could be raised and
-- never put down. source='direct' is a fact about how the row was
-- created and it stays true for ever, so once he had chased the
-- paperwork and satisfied himself about a line there was no way to
-- say so - the list of things to reconcile could only grow. His own
-- spreadsheet has the same column, "SN not in All Collected", with 62
-- rows in it and no way to tick one off either.
--
-- reconciled_at is that tick. Null means outstanding, a timestamp
-- means someone has been through it. source is not touched: how a row
-- came into being is history and does not change because the history
-- was later explained.
--
-- Who did it is recorded too. "Someone said this was fine" is worth
-- less than knowing who, when the question comes back in six months.

alter table wh_items add column if not exists reconciled_at timestamptz;
alter table wh_items add column if not exists reconciled_by uuid;

create or replace function wh_mark_reconciled(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ids bigint[]; undo boolean := coalesce((p->>'undo')::boolean, false); n int;
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;
  select array_agg((v)::bigint) into ids
    from jsonb_array_elements_text(coalesce(p->'ids','[]'::jsonb)) as t(v);
  if ids is null or array_length(ids,1) is null then
    raise exception 'Which rows are being ticked off?';
  end if;

  /* ONLY A DIRECT ISSUE CAN BE TICKED OFF, because only a direct issue
     is ever outstanding. Ticking a row that was properly received
     would say nothing and mean nothing, and a flag that can be set on
     anything stops being a flag. */
  if exists (select 1 from wh_items where id = any(ids) and source <> 'direct') then
    raise exception 'Only a direct issue can be reconciled - the rest were booked in when they arrived.';
  end if;

  update wh_items
     set reconciled_at = case when undo then null else now() end,
         reconciled_by = case when undo then null else auth.uid() end
   where id = any(ids);
  get diagnostics n = row_count;
  return jsonb_build_object('rows', n, 'undo', undo);
end $$;

revoke all on function wh_mark_reconciled(jsonb) from public, anon;
grant execute on function wh_mark_reconciled(jsonb) to authenticated;
