-- Emortia · migration 080 — the Sri Lankan holidays for 2026 (the gaps) and 2027
-- Run in Supabase → SQL Editor → New query. Safe to run more than once: a day
-- already on the list is left exactly as it is (on conflict do nothing).
-- Needs 035.
--
-- WHERE THESE COME FROM
--
-- 2026: the Government Printing Department's 2026 calendar and Extraordinary
-- Gazette No. 2438/22 (27 May 2025). The table already held the Poya days and
-- the mercantile holidays; these are the public holidays that were missing, so
-- the clock sheet called Maha Sivarathri, the two Eids, Good Friday and
-- Deepavali ordinary working days.
--
-- 2027: Extraordinary Gazette No. 2493/05, as listed by the Central Bank of
-- Sri Lanka. The two Eids and Milad-Un-Nabi follow the moon and can be moved by
-- a later gazette notice; if one is, change that row by hand - this file will
-- not overwrite it.
--
-- kind follows 035: poya for a full moon, mercantile for a day that is also a
-- mercantile holiday, public for the rest.

insert into attend_holidays (day, name, kind) values
  -- 2026, the public holidays not yet on the list
  ('2026-02-15', 'Maha Sivarathri Day',                         'public'),
  ('2026-03-21', 'Id-Ul-Fitr (Ramazan Festival Day)',           'public'),
  ('2026-04-03', 'Good Friday',                                 'public'),
  ('2026-05-28', 'Id-Ul-Alha (Hadji Festival Day)',             'public'),
  ('2026-11-08', 'Deepavali Festival Day',                      'public'),
  -- 2027
  ('2027-01-15', 'Tamil Thai Pongal Day',                       'mercantile'),
  ('2027-01-22', 'Duruthu Full Moon Poya Day',                  'poya'),
  ('2027-02-04', 'Independence Day',                            'mercantile'),
  ('2027-02-20', 'Navam Full Moon Poya Day',                    'poya'),
  ('2027-03-06', 'Maha Sivarathri Day',                         'public'),
  ('2027-03-10', 'Id-Ul-Fitr (Ramazan Festival Day)',           'public'),
  ('2027-03-22', 'Medin Full Moon Poya Day',                    'poya'),
  ('2027-03-26', 'Good Friday',                                 'public'),
  ('2027-04-13', 'Day prior to Sinhala & Tamil New Year',       'mercantile'),
  ('2027-04-14', 'Sinhala & Tamil New Year Day',                'mercantile'),
  ('2027-04-20', 'Bak Full Moon Poya Day',                      'poya'),
  ('2027-05-01', 'May Day (International Workers'' Day)',       'mercantile'),
  ('2027-05-17', 'Id-Ul-Alha (Hadji Festival Day)',             'public'),
  ('2027-05-19', 'Vesak Full Moon Poya Day',                    'poya'),
  ('2027-05-20', 'Day following Vesak Full Moon Poya Day',      'mercantile'),
  ('2027-06-18', 'Poson Full Moon Poya Day',                    'poya'),
  ('2027-07-18', 'Esala Full Moon Poya Day',                    'poya'),
  ('2027-08-15', 'Milad-Un-Nabi (Holy Prophet''s Birthday)',    'mercantile'),
  ('2027-08-16', 'Nikini Full Moon Poya Day',                   'poya'),
  ('2027-09-15', 'Binara Full Moon Poya Day',                   'poya'),
  ('2027-10-15', 'Vap Full Moon Poya Day',                      'poya'),
  ('2027-10-28', 'Deepavali Festival Day',                      'public'),
  ('2027-11-13', 'Il Full Moon Poya Day',                       'poya'),
  ('2027-12-13', 'Unduvap Full Moon Poya Day',                  'poya'),
  ('2027-12-25', 'Christmas Day',                               'mercantile')
on conflict (day) do nothing;
