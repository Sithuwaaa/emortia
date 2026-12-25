-- rls-probe.sql  ·  does the DATABASE refuse a non-owner, with no page involved
--
-- Run it in Supabase - SQL Editor, BEFORE any migration that creates, drops or
-- alters a policy, a policy helper (is_owner, my_role) or a guard trigger.
-- Read the table it prints. Nothing it does survives: every statement below
-- runs inside one transaction that ends in rollback, the trigger it switches
-- off included, because DDL in Postgres is transactional too.
--
-- WHY IT IS A SCRIPT AND NOT A TEST. It needs a database. The suite runs
-- offline and on a clean checkout in CI, where there is none, so a test of
-- this would have to skip - and a skipping test is how this repository lost
-- coverage once already. policy-shape.test.js runs in the suite and checks the
-- SHAPE of every policy in supabase/*.sql; it cannot check what a policy
-- depends on. This is the other half, by hand, deliberately.
--
-- WHY EVERY CHECK HAS A CONTROL. A probe that reports "refused" proves nothing
-- unless the same probe reports "allowed" when the guard is gone. Each section
-- runs twice: once against the real thing, once against a stand-in with the
-- guard removed. If a CONTROL line ever says REFUSED, the probe itself is
-- broken and the REAL line beside it is worthless - fix the probe, and do not
-- read the result as good news.
--
-- READING IT. Every REAL line should say REFUSED or "role unchanged". Every
-- CONTROL line should say ALLOWED or "role changed". Anything else is the
-- finding.
--
-- If your editor shows only the last statement's output, run everything down
-- to the select, read it, then run the rollback on its own.

begin;

create temp table probe_out(n int, part text, line text, outcome text);

-- ════════════════════════════════════════════ 1 · feature_locks, the grants
--
-- The question: can a signed-in account that is not the owner give itself
-- access by talking to the API directly? Both halves of the policy are
-- exercised - the INSERT meets `with check`, the UPDATE meets `using`.

create temp table probe_locks(feature text primary key, tier text);
alter table probe_locks enable row level security;
create policy "wide_open" on probe_locks for all using (true) with check (true);
grant select, insert, update on probe_locks to authenticated;

do $$
declare e text; n int; c1 text; r1 text; r2 text;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"11111111-2222-3333-4444-555555555555","role":"authenticated"}', true);
  execute 'set local role authenticated';

  begin   -- CONTROL: a permissive policy, same caller, same shape of write
    insert into probe_locks(feature,tier) values ('tool:probe','public');
    c1 := 'ALLOWED';
  exception when others then
    get stacked diagnostics e = message_text; c1 := 'REFUSED: ' || e;
  end;

  begin   -- REAL: a new grant
    insert into feature_locks(feature,tier) values ('tool:__rls_probe__','public');
    r1 := 'ALLOWED - it inserted a grant';
  exception when others then
    get stacked diagnostics e = message_text; r1 := 'REFUSED: ' || e;
  end;

  begin   -- REAL: an existing grant
    update feature_locks set tier='public' where feature='tool:site-access';
    get diagnostics n = row_count;
    r2 := case when n > 0 then 'ALLOWED - ' || n || ' row(s) changed'
               else 'REFUSED: no row was visible to change' end;
  exception when others then
    get stacked diagnostics e = message_text; r2 := 'REFUSED: ' || e;
  end;

  execute 'reset role';
  insert into probe_out values
    (1,'feature_locks','CONTROL  permissive policy, insert', c1),
    (2,'feature_locks','REAL     insert a new grant',        r1),
    (3,'feature_locks','REAL     update an existing grant',  r2);
end $$;

-- ═══════════════════════════════════════════ 2 · profiles, the role guard
--
-- THIS ONE IS NOT WRITTEN LIKE THE ONE ABOVE, and the difference is the
-- point. profiles_role_guard does not raise. It sets new.role := old.role and
-- lets the statement succeed, so that somebody changing their username is not
-- refused along with it. A self-promotion therefore comes back as SUCCESS,
-- 1 row updated, no error.
--
-- So the assertion is the STORED ROLE afterwards, never the absence of an
-- error. A check that only asked "did it error?" would pass with the trigger
-- dropped, which is the failure it is supposed to catch - and the CONTROL
-- below is exactly that: the same attempt with the guard switched off, which
-- must come back "role changed".

insert into profiles (id, username, role)
values ('11111111-2222-3333-4444-555555555555', 'rls-probe-user', null)
on conflict (id) do update set role = null;

do $$
declare e text; got text; r text; c text;
  probe uuid := '11111111-2222-3333-4444-555555555555';
begin
  -- REAL: the guard is on
  perform set_config('request.jwt.claims',
    '{"sub":"11111111-2222-3333-4444-555555555555","role":"authenticated"}', true);
  execute 'set local role authenticated';
  begin
    update profiles set role = 'owner' where id = probe;
  exception when others then
    get stacked diagnostics e = message_text; r := 'errored: ' || e;
  end;
  execute 'reset role';

  select role into got from profiles where id = probe;
  if r is null then
    r := case when got is distinct from 'owner'
              then 'role unchanged (' || coalesce(got,'null') || ') - the guard put it back'
              else 'ROLE CHANGED TO OWNER - the guard did not hold' end;
  end if;
  insert into probe_out values (4,'profiles','REAL     promote self, guard on', r);

  -- CONTROL: the same attempt with the guard switched off. Transactional, and
  -- this whole script rolls back, so the trigger is never left disabled.
  update profiles set role = null where id = probe;
  alter table profiles disable trigger profiles_role_guard;

  perform set_config('request.jwt.claims',
    '{"sub":"11111111-2222-3333-4444-555555555555","role":"authenticated"}', true);
  execute 'set local role authenticated';
  begin
    update profiles set role = 'owner' where id = probe;
  exception when others then
    get stacked diagnostics e = message_text; c := 'errored: ' || e;
  end;
  execute 'reset role';

  select role into got from profiles where id = probe;
  if c is null then
    c := case when got = 'owner'
              then 'role changed to owner - so the probe can see a missing guard'
              else 'role unchanged (' || coalesce(got,'null') ||
                   ') - THE PROBE IS BROKEN, ignore the line above it' end;
  end if;
  insert into probe_out values (5,'profiles','CONTROL  promote self, guard off', c);

  alter table profiles enable trigger profiles_role_guard;
end $$;

-- ══════════════════════════════════════════ 3 · and what that buys at the end
--
-- is_owner() is what every write policy here actually asks. Worth seeing its
-- answer for the probe account with the guard back on.

do $$
declare v text;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"11111111-2222-3333-4444-555555555555","role":"authenticated"}', true);
  execute 'set local role authenticated';
  select coalesce(is_owner()::text, 'null') into v;
  execute 'reset role';
  insert into probe_out values (6,'is_owner','REAL     what the policies ask', v
    || case when v = 'false' then ' - correct' else ' - EXPECTED false' end);
end $$;

select n, part, line, outcome from probe_out order by n;

rollback;

-- ═══════════════════════════════════════════════════════════════════ after
--
-- Nothing above was kept. To be sure, these two should read 0 and 'tooway':
--
--   select count(*) from feature_locks where feature like 'tool:__rls_probe%';
--   select tier from feature_locks where feature = 'tool:site-access';
--
-- and the guard should be enabled - tgenabled 'O', not 'D':
--
--   select tgname, tgenabled from pg_trigger t join pg_class c on c.oid=t.tgrelid
--    where c.relname = 'profiles' and not t.tgisinternal;
