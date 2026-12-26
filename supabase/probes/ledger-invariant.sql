-- ledger-invariant.sql  ·  does the derived figure still agree with the ledger
--
-- Run it in Supabase - SQL Editor. It reads and writes nothing; there is no
-- transaction to roll back because there is nothing to undo.
--
-- WHAT IT ASSERTS, for every code:
--
--     (IBN + IBR) - (OBS + OBT) + SRN     from wh_lines   the LEDGER
--     ==  inQty - direct                  from wh_items   the DERIVED figure
--
-- wh_lines is the authority. It is the append-only record of what came in on a
-- note and what went out on a note. wh_items carries the stored quantity, and
-- stock() derives Left from it as inQty - direct. The two agree only while
-- every issue is either drawn down from the stock row or flagged source =
-- 'direct'. Unset one of those flags and the derived figure rises by that
-- quantity while the ledger does not move. That is what happened to
-- one cable code on 23 December 2026 and it took three days to find.
--
-- WHY THE + SRN TERM IS NOT OPTIONAL. A site return comes back in on an IBR
-- note and raises the stored quantity. Drop the returns term and the invariant
-- reports every code that has ever taken a return - 22 of 110 on the day this
-- was written - and the one real failure is lost in them. A check that cries
-- wolf on a fifth of the codes gets switched off. Both arms of this - the
-- prefix families and the returns term - are asserted in
-- tools/_lib/wh-ledger-invariant.test.js, so neither can be simplified away
-- without the suite going red.
--
-- WHY IT IS A SCRIPT AND NOT A TEST. It needs a database. The suite runs
-- offline and on a clean checkout in CI, where there is none, so a test of
-- this would have to skip - and a skipping test is how this repository lost
-- coverage once already. The test named above runs in the suite and holds the
-- DEFINITION; this holds it against the data. Same split as rls-probe.sql.
--
-- READING IT. Three result sets.
--
--   1. UNKNOWN PREFIXES. Must be empty. A note number whose prefix is in none
--      of the three families is silently dropped by the arithmetic, so the
--      invariant would pass while missing those quantities. If anything shows
--      here, fix this file before reading sets 2 and 3 - they are worthless.
--   2. THE DISAGREEING CODES. One row per code where the two sides differ,
--      with both sides and the gap. Empty is the goal.
--   3. THE SUMMARY. codes, how many fail, and how many WOULD fail without the
--      returns term - the control for set 2. If that last number is not
--      larger, the returns term is doing nothing and something has changed.

-- 1 ---------------------------------------------------------------- prefixes
select 'UNKNOWN PREFIX' as finding, l.note_id, count(*) as lines, sum(l.qty) as qty
  from wh_lines l
 where l.note_id !~ '^(GRN|TW-IBN)'
   and l.note_id !~ '^(SRN|RTN|TW-IBR)'
   and l.note_id !~ '^(OBN|TW-OBS|TW-OBT)'
 group by 2 order by 2;

-- 2 ------------------------------------------------------------------- codes
with kinded as (
  select coalesce(i.code, '<no code>') as code, l.qty,
         case when l.note_id ~ '^(GRN|TW-IBN)'      then 'in'
              when l.note_id ~ '^(SRN|RTN|TW-IBR)'  then 'ret'
              when l.note_id ~ '^(OBN|TW-OBS|TW-OBT)' then 'out'
              else 'unknown' end as kind
    from wh_lines l join wh_items i on i.id = l.item_id
), ledger as (
  select code,
         coalesce(sum(qty) filter (where kind = 'in'),  0) as received,
         coalesce(sum(qty) filter (where kind = 'ret'), 0) as returned,
         coalesce(sum(qty) filter (where kind = 'out'), 0) as issued
    from kinded group by code
), derived as (
  select coalesce(code, '<no code>') as code,
         coalesce(sum(qty) filter (where status = 'in'), 0) as in_qty,
         coalesce(sum(qty) filter (where status = 'out' and source = 'direct'), 0) as direct
    from wh_items group by 1
)
select coalesce(l.code, d.code) as code,
       coalesce(l.received, 0) as received, coalesce(l.returned, 0) as returned,
       coalesce(l.issued, 0)   as issued,
       coalesce(l.received, 0) - coalesce(l.issued, 0) + coalesce(l.returned, 0) as ledger,
       coalesce(d.in_qty, 0)   as in_qty, coalesce(d.direct, 0) as direct,
       coalesce(d.in_qty, 0) - coalesce(d.direct, 0) as derived,
       (coalesce(l.received, 0) - coalesce(l.issued, 0) + coalesce(l.returned, 0))
         - (coalesce(d.in_qty, 0) - coalesce(d.direct, 0)) as gap
  from ledger l full join derived d on d.code = l.code
 where (coalesce(l.received, 0) - coalesce(l.issued, 0) + coalesce(l.returned, 0))
         is distinct from (coalesce(d.in_qty, 0) - coalesce(d.direct, 0))
 order by abs((coalesce(l.received, 0) - coalesce(l.issued, 0) + coalesce(l.returned, 0))
         - (coalesce(d.in_qty, 0) - coalesce(d.direct, 0))) desc;

-- 3 ----------------------------------------------------------------- summary
with kinded as (
  select coalesce(i.code, '<no code>') as code, l.qty,
         case when l.note_id ~ '^(GRN|TW-IBN)'      then 'in'
              when l.note_id ~ '^(SRN|RTN|TW-IBR)'  then 'ret'
              when l.note_id ~ '^(OBN|TW-OBS|TW-OBT)' then 'out'
              else 'unknown' end as kind
    from wh_lines l join wh_items i on i.id = l.item_id
), ledger as (
  select code,
         coalesce(sum(qty) filter (where kind = 'in'),  0) as received,
         coalesce(sum(qty) filter (where kind = 'ret'), 0) as returned,
         coalesce(sum(qty) filter (where kind = 'out'), 0) as issued
    from kinded group by code
), derived as (
  select coalesce(code, '<no code>') as code,
         coalesce(sum(qty) filter (where status = 'in'), 0) as in_qty,
         coalesce(sum(qty) filter (where status = 'out' and source = 'direct'), 0) as direct
    from wh_items group by 1
), sides as (
  select coalesce(l.received, 0) - coalesce(l.issued, 0) as net,
         coalesce(l.returned, 0) as returned,
         coalesce(d.in_qty, 0) - coalesce(d.direct, 0) as derived
    from ledger l full join derived d on d.code = l.code
)
select count(*) as codes,
       count(*) filter (where net + returned is distinct from derived) as fails,
       count(*) filter (where net            is distinct from derived) as fails_without_returns,
       count(*) filter (where returned > 0) as codes_with_returns
  from sides;
