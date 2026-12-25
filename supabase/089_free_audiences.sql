-- 089_free_audiences.sql  ·  who can open a tool is a set of ticks, not one rung on a ladder
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 015 and 022.
--
-- WHAT CHANGES
--
-- feature_locks.tier is one word - public, tooway, admin or mine - and the Owner page showed it as
-- four segments, one lit. That cannot say "Tooway and me, but not the admins", or "the admins and
-- the team": choosing one audience always meant a particular combination came with it.
--
-- So each feature now carries a set: feature_locks.audiences, any of 'public', 'tooway', 'admin'.
-- The owner is never in it because the owner is never shut out. An empty set is "only me".
--
--   public   anyone, signed out included
--   tooway   an account carrying the staff role
--   admin    an account carrying the admin role
--
-- may_read() reads the set. The admins still keep Daily Attendance and Team Directory whenever
-- Tooway is ticked on them, exactly as 022 had it, through admin_tools().
--
-- THE OLD COLUMN STAYS, as a shadow. tier is rewritten from the set on every write (the widest
-- audience ticked, or 'mine'), so a page still reading tier keeps working. A page that still WRITES
-- only tier - an old copy held by the service worker - is translated the other way: change tier
-- alone and the set becomes what that tier used to mean.
--
-- Nothing moves. The backfill gives every feature the set that matches the tier it has today.

begin;

alter table feature_locks add column if not exists audiences text[] not null default '{}';

alter table feature_locks drop constraint if exists feature_locks_audiences_shape;
alter table feature_locks add constraint feature_locks_audiences_shape
  check (audiences <@ array['public', 'tooway', 'admin']::text[]);

create or replace function aud_from_tier(t text) returns text[]
  language sql immutable set search_path = public as $$
    select case t when 'public' then array['public']
                  when 'tooway' then array['tooway']
                  when 'admin'  then array['admin']
                  else '{}'::text[] end
$$;

create or replace function tier_from_aud(a text[]) returns text
  language sql immutable set search_path = public as $$
    select case when 'public' = any (a) then 'public'
                when 'tooway' = any (a) then 'tooway'
                when 'admin'  = any (a) then 'admin'
                else 'mine' end
$$;

-- the backfill: only rows that have never had a set written
update feature_locks set audiences = aud_from_tier(tier)
 where audiences = '{}' and coalesce(tier, 'mine') <> 'mine';

create or replace function feature_aud_sync() returns trigger language plpgsql
  set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.audiences is not distinct from old.audiences
     and new.tier is distinct from old.tier then
    new.audiences := aud_from_tier(new.tier);           -- an old page wrote the tier alone
  elsif tg_op = 'INSERT' and coalesce(new.audiences, '{}') = '{}'
     and coalesce(new.tier, 'mine') <> 'mine' then
    new.audiences := aud_from_tier(new.tier);
  end if;
  -- one spelling of each set: sorted, no repeats
  new.audiences := coalesce((select array_agg(distinct x order by x) from unnest(new.audiences) x), '{}');
  new.tier := tier_from_aud(new.audiences);
  return new;
end $$;

drop trigger if exists locks_aud_trg on feature_locks;
create trigger locks_aud_trg before insert or update on feature_locks
  for each row execute function feature_aud_sync();

-- the question every policy asks, now of the set. A feature with no row is shut.
create or replace function feature_audiences(f text) returns text[]
  language sql stable security definer set search_path = public as $$
    select coalesce((select audiences from feature_locks where feature = f), '{}'::text[])
$$;

create or replace function may_read(f text) returns boolean
  language sql stable security definer set search_path = public as $$
    select is_owner()
        or 'public' = any (a)
        or ('tooway' = any (a) and coalesce(my_role(), '') = 'staff')
        or ('admin'  = any (a) and coalesce(my_role(), '') = 'admin')
        or ('tooway' = any (a) and coalesce(my_role(), '') = 'admin' and f = any (admin_tools()))
      from (select feature_audiences(f) as a) s
$$;

grant execute on function feature_audiences(text), may_read(text),
  aud_from_tier(text), tier_from_aud(text[]) to anon, authenticated;

commit;

-- ═══════════════════════════════════════════════════════════════════ check
--
--   select feature, tier, audiences from feature_locks order by feature;
--   -- every row's set matches its tier; nothing has moved
--
-- Then tick Admin on a tool that has Tooway, on the Owner page, and read it back:
--   select tier, audiences from feature_locks where feature = 'tool:wh24';
--   -- tooway | {admin,tooway}
