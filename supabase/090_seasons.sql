-- 090_seasons.sql  ·  the days the front page dresses for, kept where the Owner page can change them
--
-- Run once in Supabase - SQL Editor. Safe to re-run: a day already in the table is left exactly as it
-- is (on conflict do nothing), so a date or switch changed on the Owner page survives a second run.
-- Needs 015 (is_owner, feature_touch).
--
-- WHAT THIS IS
--
-- The front page wore Christmas because a line of code said "until 7 January 2027". Every other day
-- would have needed the same, and the year in it would have gone stale by itself. Each observance is
-- now a row: its dates, its scene, whether it shows, and how its date behaves from year to year.
--
--   kind fixed   the same day every year (Christmas, National Day, May Day). starts/ends are MM-DD
--                and come back by themselves.
--   kind rule    worked out each year by the page (Mother's Day, the second Sunday of May; Father's
--                Day, the third Sunday of June). starts/ends are only a fallback.
--   kind moves   follows the moon (every Poya, Pongal, the Eids, Deepavali, Avurudu). starts/ends are
--                the dates for the year in "year"; once that year has passed the day stays dark until
--                the Owner page is given the new year's dates. The seed is the 2027 gazette (see 080).
--
-- The countdown and the year on the front page are never stored: they follow the clock.
--
-- Readable by everyone, signed out included - the front page has to know what to wear before anyone
-- signs in. Only the owner writes.

create table if not exists seasons (
  key        text primary key,
  name       text not null,
  starts     text not null,
  ends       text not null,
  theme      text not null default 'moon',
  color      text not null default '#ffe2a8',
  kind       text not null default 'fixed',
  year       int,
  shown      boolean not null default true,
  about      text,
  sort       int not null default 0,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table seasons drop constraint if exists seasons_shape;
alter table seasons add constraint seasons_shape check (
      key ~ '^[a-z0-9-]{1,32}$'
  and starts ~ '^[01][0-9]-[0-3][0-9]$'
  and ends   ~ '^[01][0-9]-[0-3][0-9]$'
  and kind in ('fixed', 'rule', 'moves')
  and color ~ '^#[0-9a-fA-F]{6}$'
  and (year is null or year between 2024 and 2100));

drop trigger if exists seasons_touch_trg on seasons;
create trigger seasons_touch_trg before update on seasons
  for each row execute function feature_touch();

alter table seasons enable row level security;
drop policy if exists "seasons_read"  on seasons;
drop policy if exists "seasons_write" on seasons;
create policy "seasons_read"  on seasons for select using (true);
create policy "seasons_write" on seasons for all using (is_owner()) with check (is_owner());

grant select on seasons to anon, authenticated;
grant insert, update on seasons to authenticated;

insert into seasons (key, name, starts, ends, theme, color, kind, year, shown, about, sort) values
  ('xmas', 'Christmas & New Year', '12-01', '01-07', 'snow', '#e87a94', 'fixed', null, true, 'Snow, the first sleigh climbing from below, hanging baubles, the snowdrift and the countdown to the new year.', 0),
  ('pongal', 'Tamil Thai Pongal', '01-15', '01-15', 'sun', '#f2a93b', 'moves', 2027, true, 'Pongal morning: a mango-leaf thoranam, the sun rising, the pot boiling over between sugarcane, kolam drawing itself, marigold petals falling.', 10),
  ('duruthu', 'Duruthu Full Moon Poya', '01-22', '01-22', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 20),
  ('national', 'National Day', '02-04', '02-04', 'ribbons', '#f0b429', 'fixed', null, true, 'The flag draped across the panel, a gold year count writing itself in, and curling ribbons tumbling down.', 30),
  ('ramadan', 'Ramadan begins', '02-08', '02-08', 'crescent', '#9fd8c8', 'moves', 2027, true, 'A crescent moon with stars coming out one by one.', 40),
  ('val', 'Valentine’s Day', '02-14', '02-14', 'hearts', '#ff6b8b', 'fixed', null, true, 'Hearts rising slowly through the panel.', 50),
  ('navam', 'Navam Full Moon Poya', '02-20', '02-20', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 60),
  ('sivarathri', 'Mahasivarathri', '03-06', '03-06', 'lamps', '#ffb347', 'moves', 2027, true, 'A row of oil lamps, flickering.', 70),
  ('eidf', 'Eid al-Fitr', '03-10', '03-10', 'lanterns2', '#9fd8c8', 'moves', 2027, true, 'A crescent and hanging lanterns glowing.', 80),
  ('madin', 'Medin Full Moon Poya', '03-22', '03-22', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 90),
  ('goodfri', 'Good Friday', '03-26', '03-26', 'rays', '#e8dcc8', 'moves', 2027, true, 'Quiet rays of light from above.', 100),
  ('easter', 'Easter Sunday', '03-28', '03-28', 'eggs', '#b9e4a8', 'moves', 2027, true, 'Pastel eggs and spring petals.', 110),
  ('avurudu', 'Sinhala & Tamil New Year', '04-13', '04-14', 'erabadu', '#e5484d', 'moves', 2027, true, 'Erabadu blossoms falling under a rising sun, and the countdown to the auspicious time.', 120),
  ('bak', 'Bak Full Moon Poya', '04-20', '04-20', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 130),
  ('mayday', 'May Day', '05-01', '05-01', 'ribbons', '#e5484d', 'fixed', null, true, 'Red ribbons streaming.', 140),
  ('mother', 'Mother’s Day', '05-09', '05-09', 'flowers', '#ff9ec4', 'rule', null, true, 'Flowers drifting down. Second Sunday of May, worked out each year.', 150),
  ('eida', 'Eid al-Adha', '05-17', '05-17', 'lanterns2', '#9fd8c8', 'moves', 2027, true, 'A crescent and hanging lanterns glowing.', 160),
  ('vesak', 'Vesak', '05-19', '05-21', 'lanterns', '#ffd98a', 'moves', 2027, true, 'Lanterns rising into the dark, and pandol lights round the panel.', 170),
  ('muharram', 'Muharram', '06-06', '06-06', 'crescent', '#9fd8c8', 'moves', 2027, true, 'A quiet crescent and stars.', 180),
  ('poson', 'Poson Full Moon Poya', '06-18', '06-18', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 190),
  ('father', 'Father’s Day', '06-20', '06-20', 'stars', '#8fb8ff', 'rule', null, true, 'Stars drifting. Third Sunday of June, worked out each year.', 200),
  ('esala', 'Esala Full Moon Poya', '07-18', '07-18', 'torches', '#ffb347', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 210),
  ('milad', 'Milad-Un-Nabi', '08-15', '08-15', 'lanterns2', '#9fd8c8', 'moves', 2027, true, 'A crescent and hanging lanterns glowing.', 220),
  ('nikini', 'Nikini Full Moon Poya', '08-16', '08-16', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 230),
  ('binara', 'Binara Full Moon Poya', '09-15', '09-15', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 240),
  ('vap', 'Vap Full Moon Poya', '10-15', '10-15', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 250),
  ('deepavali', 'Deepavali', '10-28', '10-28', 'diyas', '#ffb347', 'moves', 2027, true, 'Lamps lit in a row, sparks rising.', 260),
  ('il', 'Il Full Moon Poya', '11-13', '11-13', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 270),
  ('unduvap', 'Unduvap Full Moon Poya', '12-13', '12-13', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 280)
on conflict (key) do nothing;

-- ═══════════════════════════════════════════════════════════════════ check
--
--   select key, name, starts, ends, kind, year, shown from seasons order by sort;
--   -- 29 rows; every moves row says 2027
