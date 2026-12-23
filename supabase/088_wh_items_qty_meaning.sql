-- 088_wh_items_qty_meaning.sql  ·  Tooway Warehouse: say what the stored quantity means
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Changes no data, no behaviour and no schema.
-- It writes two comments.
--
-- WHY THIS EXISTS AT ALL. Someone will open this table, see a stock row saying 8,790 beside a page
-- saying 1,370 left, and set out to make them agree. Doing that breaks the page. The comments below
-- are where they will be standing when they get the idea.
--
-- THE TWO NUMBERS ARE NOT THE SAME QUESTION.
--
--   the stored row    what was booked in, less the normal draw-downs taken from it
--   Left, on the page  what is physically on the shelf
--
-- A DIRECT ISSUE is material that reached site before the warehouse booked it in. It is written as a
-- row of its own with status 'out' and source 'direct', and it deliberately does NOT draw down the
-- stock row - there was nothing on that row to draw from at the time. So the two numbers part company
-- by exactly the direct issues outstanding against the code, and both are correct for what they mean.
--
-- A live case, in round numbers: 9,000 received, 7,630 issued, of which 7,420 went out direct. The
-- stock row reads 9,000 - 210 = 8,790, because 210 was the only ordinary draw-down. The shelf holds
-- 9,000 - 7,630 = 1,370. Nothing is wrong with either figure.
--
-- WHAT THE PAGE DOES WITH IT. stock(), in tools/warehouse/warehouse.js, derives both public figures
-- FROM this stored quantity:
--
--     left = inQty - direct                 what is on the shelf
--     recv = inQty + outQty - direct        what was ever booked in
--
-- where inQty is the sum of these stored 'in' rows.
--
-- WHY "RECONCILING" IT IS DESTRUCTIVE, not merely unnecessary. Because both figures are derived from
-- the stored row, writing the derived answer back into it feeds the output into the input. Write 1,370
-- into the row above and the next load computes left = 1,370 - 7,420 = -6,050 and recv = 1,580. The
-- correction would be the thing that broke it. There is no reconcile migration for this, and the
-- absence is deliberate.
--
-- tools/_lib/wh-left-derived.test.js holds both formulas to the stored row, and reproduces the
-- -6,050 so the trap fails a test rather than a month of stock figures.

comment on column wh_items.qty is
  'As booked: on an in row, received less ordinary draw-downs - NOT what is on the shelf. '
  'Direct issues (status out, source direct) deliberately never touch it. '
  'Left and Received are derived from this in stock(); writing a derived figure back here breaks both. '
  'See supabase/088_wh_items_qty_meaning.sql.';

comment on table wh_items is
  'One row per piece or quantity of material. In rows are stock as booked; out rows are what left. '
  'A direct issue is an out row that never drew down an in row. On-hand is therefore derived, '
  'not stored - see the comment on qty before correcting anything here.';
