-- 077_warehouse_note_numbers_run_on.sql  ·  the sequence runs on
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 076.
--
-- 076 read "TW-IBN-YY-MM-0001" as a number that restarts every month,
-- and keyed a counter per kind AND per month to do it: IBN-2609,
-- IBN-2610, each beginning again at 1. That is not what was wanted.
--
-- The sequence runs on. One counter per kind for all time, so an
-- inbound is TW-IBN-26-09-0001, then TW-IBN-26-10-0002 when the next
-- one happens to fall in October. The YY-MM still comes from the
-- note's own date and still says when the movement happened; it just
-- no longer decides where the count starts.
--
-- A consequence worth knowing, because it follows from the request
-- rather than from a mistake: with one running counter and the month
-- taken from each note's date, filing a backdated note gives it a
-- higher number than notes dated after it. Filed in date order, as
-- both importers now do, the numbers and the dates ascend together.
--
-- Everything else in wh_next is 076 unchanged: the same four
-- prefixes, the same party/site split on OBN, the same untouched
-- fallback for DMY and any other non-note counter.

-- The defaults are 076's and have to be repeated verbatim: a
-- create-or-replace that omits them is refused with "cannot remove
-- parameter defaults from existing function", and dropping the
-- function to get around that would take its grants with it.
create or replace function wh_next(k text, d date default current_date, dst text default null)
returns text as $$
declare pfx text; v int;
begin
  if not may_read('tool:warehouse') then raise exception 'not allowed'; end if;

  pfx := case k
           when 'GRN' then 'IBN'
           when 'SRN' then 'IBR'
           when 'RTN' then 'IBR'
           when 'OBN' then case when dst = 'party' then 'OBT' else 'OBS' end
           else null
         end;

  -- not a note kind: the old shape, the old counter, unchanged. DMY is
  -- the one this exists for.
  if pfx is null then
    update wh_counters set n = n + 1 where kind = k returning n into v;
    if v is null then raise exception 'unknown counter %', k; end if;
    return k || '-' || to_char(coalesce(d, current_date),'YY') || '-' || lpad(v::text, 4, '0');
  end if;

  -- ONE counter per kind, no month in the key. Insert-then-update
  -- rather than upsert returning, so two sessions filing at once queue
  -- on the row lock instead of racing for it.
  insert into wh_counters(kind,n) values (pfx, 0) on conflict (kind) do nothing;
  update wh_counters set n = n + 1 where kind = pfx returning n into v;
  if v is null then raise exception 'could not take a number for %', pfx; end if;

  return 'TW-' || pfx || '-' || to_char(coalesce(d, current_date),'YY-MM')
              || '-' || lpad(v::text, 4, '0');
end $$ language plpgsql security definer set search_path = public;

revoke all on function wh_next(text, date, text) from public, anon;
grant execute on function wh_next(text, date, text) to authenticated;

-- the four running counters, and the month-keyed ones 076 would have
-- made. Carrying the highest month's count forward means a reload that
-- already happened does not reissue numbers it has used.
insert into wh_counters(kind, n) values ('IBN',0),('IBR',0),('OBS',0),('OBT',0)
on conflict (kind) do nothing;

update wh_counters c set n = greatest(c.n, (
  select coalesce(sum(m.n),0) from wh_counters m
   where m.kind ~ ('^' || c.kind || '-[0-9]{4}$')))
 where c.kind in ('IBN','IBR','OBS','OBT');

delete from wh_counters where kind ~ '^(IBN|IBR|OBS|OBT)-[0-9]{4}$';

-- what you should see: the four running counters and nothing month-keyed
select kind, n from wh_counters order by kind;
