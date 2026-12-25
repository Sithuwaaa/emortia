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
--   words        the moving message under the line, one entry per line. Missing = none.
--   parts        which pieces of the scene are switched off, e.g. {"snow": false}. Missing = on.
--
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
  parts      jsonb not null default '{}'::jsonb,
  words      jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- the parts of a day's scene switched off on the Owner page - {"moon": false} hides the moon and
-- nothing else. Missing means on. Added here as well as above so a table made by an earlier run of
-- this file gets it too.
alter table seasons add column if not exists parts jsonb not null default '{}'::jsonb;
-- the moving message under the line, one entry per line, typed on the Owner page. {N} in a line is
-- the National Day count. Empty means no message - the room for it stays, so nothing moves.
alter table seasons add column if not exists words jsonb not null default '[]'::jsonb;

alter table seasons drop constraint if exists seasons_shape;
alter table seasons add constraint seasons_shape check (
      key ~ '^[a-z0-9-]{1,32}$'
  and starts ~ '^[01][0-9]-[0-3][0-9]$'
  and ends   ~ '^[01][0-9]-[0-3][0-9]$'
  and kind in ('fixed', 'rule', 'moves')
  and color ~ '^#[0-9a-fA-F]{6}$'
  and (year is null or year between 2024 and 2100)
  and jsonb_typeof(parts) = 'object'
  and jsonb_typeof(words) = 'array');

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

insert into seasons (key, name, starts, ends, theme, color, kind, year, shown, about, sort, words) values
  ('xmas', 'Christmas & New Year', '12-01', '01-07', 'snow', '#e87a94', 'fixed', null, true, 'Snow, the first sleigh climbing from below, hanging baubles, the snowdrift and the countdown to the new year.', 0, '[]'::jsonb),
  ('newyear', 'New Year', '01-01', '01-07', 'newyear', '#ffcf6b', 'fixed', null, true, 'Fireworks bursting over the panel, the new year large in a glowing gold outline, gold confetti falling - the year follows the clock.', 10, '["සුබ නව වසරක් වේවා!", "இனிய புத்தாண்டு நல்வாழ்த்துக்கள்!", "Happy New Year {Y}"]'::jsonb),
  ('pongal', 'Tamil Thai Pongal', '01-15', '01-15', 'sun', '#f2a93b', 'moves', 2027, true, 'Pongal morning: a mango-leaf thoranam, the sun rising, the pot boiling over between sugarcane, kolam drawing itself, marigold petals falling.', 20, '["பொங்கலோ பொங்கல்!", "தை பிறந்தால் வழி பிறக்கும்", "Happy Thai Pongal"]'::jsonb),
  ('duruthu', 'Duruthu Full Moon Poya', '01-22', '01-22', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 30, '[]'::jsonb),
  ('national', 'National Day', '02-04', '02-04', 'ribbons', '#f0b429', 'fixed', null, true, 'The flag draped across the panel, a gold year count writing itself in, and curling ribbons tumbling down.', 40, '["ශ්‍රී ලංකා ජාතික දිනය", "{N} years of independence", "ජය වේවා ශ්‍රී ලංකා"]'::jsonb),
  ('val', 'Valentine’s Day', '02-14', '02-14', 'hearts', '#ff6b8b', 'fixed', null, true, 'A big soft heart beating behind the name, glitter rising at the foot of the panel, and dreamy hearts glowing all round the page.', 50, '["Happy Valentine’s Day"]'::jsonb),
  ('navam', 'Navam Full Moon Poya', '02-20', '02-20', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 60, '[]'::jsonb),
  ('sivarathri', 'Mahasivarathri', '03-06', '03-06', 'lamps', '#ffb347', 'moves', 2027, true, 'A huge golden ॐ breathing at the left of the panel, the trishul with its damaru at the right, bilva leaves drifting down.', 70, '["மகா சிவராத்திரி வாழ்த்துக்கள்", "Happy Maha Shivaratri"]'::jsonb),
  ('womens', 'Women’s Day', '03-08', '03-08', 'womens', '#b48cff', 'fixed', null, true, 'Mimosa branches in the corners, violet and gold petals falling.', 80, '["Happy Women’s Day"]'::jsonb),
  ('eidf', 'Eid al-Fitr', '03-10', '03-10', 'lanterns2', '#9fd8c8', 'moves', 2027, true, 'A crescent and its star, fanous lanterns swinging on their chains, a lattice glowing at the foot.', 90, '["Eid Mubarak", "ඊද් මුබාරක්"]'::jsonb),
  ('madin', 'Medin Full Moon Poya', '03-22', '03-22', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 100, '[]'::jsonb),
  ('goodfri', 'Good Friday', '03-26', '03-26', 'rays', '#e8dcc8', 'moves', 2027, true, 'Quiet light falling from above onto a hill with a simple cross, white petals drifting.', 110, '[]'::jsonb),
  ('easter', 'Easter Sunday', '03-28', '03-28', 'eggs', '#b9e4a8', 'moves', 2027, true, 'Pastel eggs rocking in the spring grass, butterflies, and spring flowers drifting down.', 120, '["Happy Easter", "සුබ පාස්කු මංගල්‍යයක්"]'::jsonb),
  ('avurudu', 'Sinhala & Tamil New Year', '04-13', '04-14', 'erabadu', '#e5484d', 'moves', 2027, true, 'The sun rising, a raban bouncing, an oil lamp lit, and erabadu blossoms falling everywhere.', 130, '["සුබ අලුත් අවුරුද්දක් වේවා!", "இனிய புத்தாண்டு நல்வாழ்த்துக்கள்!", "Happy Sinhala & Tamil New Year"]'::jsonb),
  ('bak', 'Bak Full Moon Poya', '04-20', '04-20', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 140, '[]'::jsonb),
  ('mayday', 'May Day', '05-01', '05-01', 'ribbons', '#e5484d', 'fixed', null, true, 'Red banners swaying along a cord across the top, red and gold confetti falling.', 150, '["Happy May Day", "ලෝක කම්කරු දිනය"]'::jsonb),
  ('mother', 'Mother’s Day', '05-09', '05-09', 'flowers', '#ff9ec4', 'rule', null, true, 'Tulips swaying in both corners, pink flowers drifting down.', 160, '["Happy Mother’s Day"]'::jsonb),
  ('eida', 'Eid al-Adha', '05-17', '05-17', 'lanterns2', '#9fd8c8', 'moves', 2027, true, 'A crescent and its star, fanous lanterns swinging on their chains, a lattice glowing at the foot.', 170, '["Eid Mubarak", "ඊද් මුබාරක්"]'::jsonb),
  ('vesak', 'Vesak', '05-19', '05-20', 'lanterns', '#ffd98a', 'moves', 2027, true, 'Vesak kudu and star lanterns swinging, pandol lights blinking round the panel, lanterns rising into the night.', 180, '["සුබ වෙසක් මංගල්‍යයක් වේවා!", "Happy Vesak"]'::jsonb),
  ('poson', 'Poson Full Moon Poya', '06-18', '06-18', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 190, '[]'::jsonb),
  ('father', 'Father’s Day', '06-20', '06-20', 'stars', '#8fb8ff', 'rule', null, true, 'A constellation drawing itself across the sky, shooting stars, the stars twinkling.', 200, '["Happy Father’s Day"]'::jsonb),
  ('esala', 'Esala Full Moon Poya', '07-18', '07-18', 'torches', '#ffb347', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 210, '[]'::jsonb),
  ('birthday', 'Emortia’s birthday', '07-26', '07-26', 'birthday', '#d15873', 'fixed', null, true, 'Balloons rising, bunting, a cake with its candles lit, confetti.', 220, '["Happy birthday, Emortia!"]'::jsonb),
  ('milad', 'Milad-Un-Nabi', '08-15', '08-15', 'lanterns2', '#9fd8c8', 'moves', 2027, true, 'A crescent and its star, fanous lanterns swinging on their chains, a lattice glowing at the foot.', 230, '["Milad-un-Nabi Mubarak"]'::jsonb),
  ('nikini', 'Nikini Full Moon Poya', '08-16', '08-16', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 240, '[]'::jsonb),
  ('binara', 'Binara Full Moon Poya', '09-15', '09-15', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 250, '[]'::jsonb),
  ('vap', 'Vap Full Moon Poya', '10-15', '10-15', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 260, '[]'::jsonb),
  ('deepavali', 'Deepawali', '10-28', '10-28', 'diyas', '#ffb347', 'moves', 2027, true, 'A row of diyas, rangoli turning in the corners, sparkles and marigold petals.', 270, '["இனிய தீபாவளி நல்வாழ்த்துக்கள்!", "Happy Deepawali"]'::jsonb),
  ('il', 'Il Full Moon Poya', '11-13', '11-13', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 280, '[]'::jsonb),
  ('unduvap', 'Unduvap Full Moon Poya', '12-13', '12-13', 'moon', '#ffe2a8', 'moves', 2027, true, 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 290, '["ශ්‍රී මහා බෝධි දක්ෂිණ ශාඛාව ලක්දිවට වැඩමවීම", "භික්ෂුණී ශාසනයේ ආරම්භය", "ශ්‍රී පාද වන්දනා සමය ඇරඹීම"]'::jsonb)
on conflict (key) do nothing;

-- A table made by an earlier run of this file is brought up to this list, but only for days nobody
-- has saved from the Owner page (updated_by is null): Ramadan begins and Muharram are no longer on
-- the calendar, Vesak runs to the day after, and every day gets this run's name, scene text and message.
delete from seasons where key in ('ramadan', 'muharram') and updated_by is null;
update seasons s set name = v.name, ends = v.ends, about = v.about, sort = v.sort,
       words = case when s.words = '[]'::jsonb then v.words else s.words end
  from (values
    ('xmas', 'Christmas & New Year', '01-07', 'Snow, the first sleigh climbing from below, hanging baubles, the snowdrift and the countdown to the new year.', 0, '[]'::jsonb),
    ('newyear', 'New Year', '01-07', 'Fireworks bursting over the panel, the new year large in a glowing gold outline, gold confetti falling - the year follows the clock.', 10, '["සුබ නව වසරක් වේවා!", "இனிய புத்தாண்டு நல்வாழ்த்துக்கள்!", "Happy New Year {Y}"]'::jsonb),
    ('pongal', 'Tamil Thai Pongal', '01-15', 'Pongal morning: a mango-leaf thoranam, the sun rising, the pot boiling over between sugarcane, kolam drawing itself, marigold petals falling.', 20, '["பொங்கலோ பொங்கல்!", "தை பிறந்தால் வழி பிறக்கும்", "Happy Thai Pongal"]'::jsonb),
    ('duruthu', 'Duruthu Full Moon Poya', '01-22', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 30, '[]'::jsonb),
    ('national', 'National Day', '02-04', 'The flag draped across the panel, a gold year count writing itself in, and curling ribbons tumbling down.', 40, '["ශ්‍රී ලංකා ජාතික දිනය", "{N} years of independence", "ජය වේවා ශ්‍රී ලංකා"]'::jsonb),
    ('val', 'Valentine’s Day', '02-14', 'A big soft heart beating behind the name, glitter rising at the foot of the panel, and dreamy hearts glowing all round the page.', 50, '["Happy Valentine’s Day"]'::jsonb),
    ('navam', 'Navam Full Moon Poya', '02-20', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 60, '[]'::jsonb),
    ('sivarathri', 'Mahasivarathri', '03-06', 'A huge golden ॐ breathing at the left of the panel, the trishul with its damaru at the right, bilva leaves drifting down.', 70, '["மகா சிவராத்திரி வாழ்த்துக்கள்", "Happy Maha Shivaratri"]'::jsonb),
    ('womens', 'Women’s Day', '03-08', 'Mimosa branches in the corners, violet and gold petals falling.', 80, '["Happy Women’s Day"]'::jsonb),
    ('eidf', 'Eid al-Fitr', '03-10', 'A crescent and its star, fanous lanterns swinging on their chains, a lattice glowing at the foot.', 90, '["Eid Mubarak", "ඊද් මුබාරක්"]'::jsonb),
    ('madin', 'Medin Full Moon Poya', '03-22', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 100, '[]'::jsonb),
    ('goodfri', 'Good Friday', '03-26', 'Quiet light falling from above onto a hill with a simple cross, white petals drifting.', 110, '[]'::jsonb),
    ('easter', 'Easter Sunday', '03-28', 'Pastel eggs rocking in the spring grass, butterflies, and spring flowers drifting down.', 120, '["Happy Easter", "සුබ පාස්කු මංගල්‍යයක්"]'::jsonb),
    ('avurudu', 'Sinhala & Tamil New Year', '04-14', 'The sun rising, a raban bouncing, an oil lamp lit, and erabadu blossoms falling everywhere.', 130, '["සුබ අලුත් අවුරුද්දක් වේවා!", "இனிய புத்தாண்டு நல்வாழ்த்துக்கள்!", "Happy Sinhala & Tamil New Year"]'::jsonb),
    ('bak', 'Bak Full Moon Poya', '04-20', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 140, '[]'::jsonb),
    ('mayday', 'May Day', '05-01', 'Red banners swaying along a cord across the top, red and gold confetti falling.', 150, '["Happy May Day", "ලෝක කම්කරු දිනය"]'::jsonb),
    ('mother', 'Mother’s Day', '05-09', 'Tulips swaying in both corners, pink flowers drifting down.', 160, '["Happy Mother’s Day"]'::jsonb),
    ('eida', 'Eid al-Adha', '05-17', 'A crescent and its star, fanous lanterns swinging on their chains, a lattice glowing at the foot.', 170, '["Eid Mubarak", "ඊද් මුබාරක්"]'::jsonb),
    ('vesak', 'Vesak', '05-20', 'Vesak kudu and star lanterns swinging, pandol lights blinking round the panel, lanterns rising into the night.', 180, '["සුබ වෙසක් මංගල්‍යයක් වේවා!", "Happy Vesak"]'::jsonb),
    ('poson', 'Poson Full Moon Poya', '06-18', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 190, '[]'::jsonb),
    ('father', 'Father’s Day', '06-20', 'A constellation drawing itself across the sky, shooting stars, the stars twinkling.', 200, '["Happy Father’s Day"]'::jsonb),
    ('esala', 'Esala Full Moon Poya', '07-18', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 210, '[]'::jsonb),
    ('birthday', 'Emortia’s birthday', '07-26', 'Balloons rising, bunting, a cake with its candles lit, confetti.', 220, '["Happy birthday, Emortia!"]'::jsonb),
    ('milad', 'Milad-Un-Nabi', '08-15', 'A crescent and its star, fanous lanterns swinging on their chains, a lattice glowing at the foot.', 230, '["Milad-un-Nabi Mubarak"]'::jsonb),
    ('nikini', 'Nikini Full Moon Poya', '08-16', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 240, '[]'::jsonb),
    ('binara', 'Binara Full Moon Poya', '09-15', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 250, '[]'::jsonb),
    ('vap', 'Vap Full Moon Poya', '10-15', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 260, '[]'::jsonb),
    ('deepavali', 'Deepawali', '10-28', 'A row of diyas, rangoli turning in the corners, sparkles and marigold petals.', 270, '["இனிய தீபாவளி நல்வாழ்த்துக்கள்!", "Happy Deepawali"]'::jsonb),
    ('il', 'Il Full Moon Poya', '11-13', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 280, '[]'::jsonb),
    ('unduvap', 'Unduvap Full Moon Poya', '12-13', 'White araliya drifting down over a lotus pond under the full moon, with the Poya’s name on the pill.', 290, '["ශ්‍රී මහා බෝධි දක්ෂිණ ශාඛාව ලක්දිවට වැඩමවීම", "භික්ෂුණී ශාසනයේ ආරම්භය", "ශ්‍රී පාද වන්දනා සමය ඇරඹීම"]'::jsonb)
  ) as v(key, name, ends, about, sort, words)
 where s.key = v.key and s.updated_by is null;

-- ═══════════════════════════════════════════════════════════════════ check
--
--   select key, name, starts, ends, kind, year, shown from seasons order by sort;
--   -- 30 rows; every moves row says 2027; New Year, Women's Day and Emortia's birthday are among them
