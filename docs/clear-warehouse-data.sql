-- docs/clear-warehouse-data.sql  ·  empty the warehouse, keep the tool
--
-- ===================================================================
-- IF YOU ARE ABOUT TO RE-ENTER THE WAREHOUSE, READ THIS FIRST.
--
-- The Find box ("Ask the warehouse") was rewritten on 30 Dec 2026 and
-- shipped against an EMPTY warehouse, so whether it matches real
-- material names has never been checked. The moment there is data in
-- here again, type these four into it, before anything else:
--
--     1. Do we have RRU7709      must FIND it
--     2. rru 7709                must FIND it
--     3. red tape                must reach "Colour Tape - Red"
--     4. anything not stocked    must offer near misses, not a dead end
--
-- Write down what the box actually shows, word for word. If one fails,
-- the box is saying something false about the shelf - it once said
-- "Nothing matches" about 27 RRU5909s that were sitting on it.
--
-- The reasoning is in tools/_lib/wh-match.js, under "WHAT IS TESTED
-- HERE, AND WHAT IS NOT".
-- ===================================================================
--
-- NOT A MIGRATION, AND NOT IN supabase/. Everything in that folder is
-- counted as a migration - the accounting test says so and is right to -
-- so a script you run deliberately, once, when you want the warehouse
-- empty does not live there. Re-running it is harmless and pointless.
--
-- I could not run this for you. My Supabase calls come back "You do not
-- have permission", so nothing in this session has touched the database
-- and this file is the whole of what I can do about it.
--
-- WHAT IT CLEARS: the stock and the paperwork.
--
--     wh_lines     every line on every note
--     wh_items     every item, drum and returned piece
--     wh_notes     every GRN, SRN, OBN and RTN
--
-- and it puts the note numbers back where 048 started them, so the next
-- GRN is 0001 and the next OBN continues the paper book at 1117.
--
-- WHAT IT KEEPS, deliberately:
--
--     wh_materials   the material codes
--     wh_lookups     projects, parties, purposes, vendors, warehouses, bins
--
-- Those are reference data. Clearing them would mean retyping every
-- project and every bin before the first note could be filed, and
-- nothing about an empty warehouse requires it. If you do want them
-- gone, the two lines at the bottom are there, commented out.
--
-- IT DOES NOT TOUCH ANY OTHER TOOL. Site Access, attendance, ESN,
-- designs, WH24 and the rest are untouched - "all data" here means the
-- warehouse's own tables and nothing else. If you meant something wider
-- than that, say so and I will write that script instead; I have
-- deliberately not guessed.
--
-- Order matters: lines reference items and notes, so they go first.

begin;

delete from wh_lines;
delete from wh_items;
delete from wh_notes;

-- EVERY counter, not the five this script was written for. 076 and 077
-- added IBN, IBR, OBS and OBT and this line did not follow them, so a
-- clear left the note numbers where they were and the next import
-- carried on from whatever the last attempt had reached. That is how a
-- reload meant to start at 0001 produced TW-IBN-26-01-0042.
--
-- The OBN row used to be pinned to 1116 to protect numbers already
-- issued under the old scheme. Nothing uses the old scheme now - 077
-- routes every note kind through IBN/IBR/OBS/OBT - so it resets with
-- the rest, and the old names only survive for a DMY serial.
update wh_counters set n = 0;

-- and if you want the lists gone too, uncomment these:
-- delete from wh_lookups;
-- delete from wh_materials;

commit;

-- what you should see: four zeros, and the counters back at the start
select (select count(*) from wh_lines)  as lines,
       (select count(*) from wh_items)  as items,
       (select count(*) from wh_notes)  as notes,
       (select count(*) from wh_lookups) as lookups_kept,
       (select count(*) from wh_materials) as materials_kept;
select kind, n from wh_counters order by kind;
