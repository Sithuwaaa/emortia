-- 079_team_activity.sql  ·  what changed in the Team Directory, and who changed it
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs 012, 015, 020 and 028.
--
-- The Team Directory's bell opens an inbox that lists every change made to
-- the directory: a member or vehicle added or removed, a member edited or
-- moved to another team, a team added, renamed or removed, a record marked
-- checked or un-marked. Nothing kept that history before; the tables only
-- ever hold the latest state.
--
-- HOW IT IS FILLED. Triggers on the three directory tables write one row per
-- change. The page never writes here, so the log cannot be edited from the
-- page and cannot miss a change made some other way (the Excel import, the
-- SQL editor). It starts empty: changes made before this was run are not in it.
--
-- WHO MAY READ IT. Whoever may read the directory - may_read('tool:team'),
-- the same test as the directory's own read policies. Nobody may write to it
-- directly: there is no insert, update or delete policy, and the trigger
-- function is security definer.

create table if not exists team_activity (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      uuid,
  actor_name text,
  action     text not null,          -- add | remove | edit | move | verify | unverify
  kind       text not null,          -- person | vehicle | team
  name       text,
  team       text,
  detail     text
);
create index if not exists team_activity_at on team_activity (at desc);

alter table team_activity enable row level security;
drop policy if exists "team_activity_read" on team_activity;
create policy "team_activity_read" on team_activity for select using (may_read('tool:team'));

create or replace function team_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who   text := coalesce((select username from profiles where id = auth.uid()), '');
  tname text;
  told  text;
  diff  text[] := '{}';
begin
  if TG_TABLE_NAME = 'team_groups' then
    if TG_OP = 'INSERT' then
      insert into team_activity(actor, actor_name, action, kind, name) values (auth.uid(), who, 'add', 'team', new.team);
    elsif TG_OP = 'DELETE' then
      insert into team_activity(actor, actor_name, action, kind, name) values (auth.uid(), who, 'remove', 'team', old.team);
    elsif new.team is distinct from old.team then
      insert into team_activity(actor, actor_name, action, kind, name, detail)
        values (auth.uid(), who, 'edit', 'team', new.team, 'renamed from ' || coalesce(old.team, ''));
    end if;
    return null;
  end if;

  if TG_OP = 'DELETE' then
    tname := (select team from team_groups where id = old.team_id);
  else
    tname := (select team from team_groups where id = new.team_id);
  end if;

  if TG_TABLE_NAME = 'team_vehicles' then
    if TG_OP = 'INSERT' then
      insert into team_activity(actor, actor_name, action, kind, name, team) values (auth.uid(), who, 'add', 'vehicle', new.reg, tname);
    elsif TG_OP = 'DELETE' then
      insert into team_activity(actor, actor_name, action, kind, name, team) values (auth.uid(), who, 'remove', 'vehicle', old.reg, tname);
    elsif new.team_id is distinct from old.team_id then
      told := (select team from team_groups where id = old.team_id);
      insert into team_activity(actor, actor_name, action, kind, name, detail)
        values (auth.uid(), who, 'move', 'vehicle', new.reg, coalesce(told, '') || ' → ' || coalesce(tname, ''));
    elsif (new.reg, new.kind, new.driver) is distinct from (old.reg, old.kind, old.driver) then
      insert into team_activity(actor, actor_name, action, kind, name, team, detail)
        values (auth.uid(), who, 'edit', 'vehicle', new.reg, tname, 'details changed');
    end if;
    return null;
  end if;

  -- team_people
  if TG_OP = 'INSERT' then
    insert into team_activity(actor, actor_name, action, kind, name, team) values (auth.uid(), who, 'add', 'person', new.name, tname);
  elsif TG_OP = 'DELETE' then
    insert into team_activity(actor, actor_name, action, kind, name, team) values (auth.uid(), who, 'remove', 'person', old.name, tname);
  else
    if new.name    is distinct from old.name    then diff := diff || 'name'::text;    end if;
    if new.mobile  is distinct from old.mobile  then diff := diff || 'mobile'::text;  end if;
    if new.nic     is distinct from old.nic     then diff := diff || 'ID no'::text;   end if;
    if new.company is distinct from old.company then diff := diff || 'company'::text; end if;
    if new.role    is distinct from old.role    then diff := diff || 'role'::text;    end if;
    if array_length(diff, 1) > 0 then
      insert into team_activity(actor, actor_name, action, kind, name, team, detail)
        values (auth.uid(), who, 'edit', 'person', new.name, tname, array_to_string(diff, ', ') || ' changed');
    elsif new.team_id is distinct from old.team_id then
      told := (select team from team_groups where id = old.team_id);
      insert into team_activity(actor, actor_name, action, kind, name, detail)
        values (auth.uid(), who, 'move', 'person', new.name, coalesce(told, '') || ' → ' || coalesce(tname, ''));
    elsif (new.verified_at is null) <> (old.verified_at is null) then
      insert into team_activity(actor, actor_name, action, kind, name, team)
        values (auth.uid(), who, case when new.verified_at is null then 'unverify' else 'verify' end, 'person', new.name, tname);
    end if;
  end if;
  return null;
end $$;

drop trigger if exists team_groups_log   on team_groups;
drop trigger if exists team_people_log   on team_people;
drop trigger if exists team_vehicles_log on team_vehicles;
create trigger team_groups_log   after insert or update or delete on team_groups   for each row execute function team_log();
create trigger team_people_log   after insert or update or delete on team_people   for each row execute function team_log();
create trigger team_vehicles_log after insert or update or delete on team_vehicles for each row execute function team_log();
