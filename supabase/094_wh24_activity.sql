-- 094_wh24_activity.sql  ·  WorkHub24: what each sync moved, written down instead of worked out
--
-- Run once in Supabase - SQL Editor. Safe to re-run. Needs wh24_tickets (036) and prev_state (044).
--
-- WHAT WAS WRONG. The Inbox had no history. It RE-DERIVED one, every time it was opened, from the
-- tickets as they stand now: each ticket carries a single prev_state, so each ticket could account
-- for exactly one event - its most recent. When a later sync rewrote a ticket, its synced_at moved
-- to the new run and its prev_state was overwritten, so the ticket left the older run's group and
-- took its movement with it. Only the newest sync could ever show movements. Every older one decayed
-- into "Nothing moved - N rows re-synced", which is why a month of syncs read as a month of nothing.
-- The 31 Dec 2026 run wrote 614 rows in one pass and flattened everything behind it.
--
-- One prev_state column is one transition of history. A log is the only thing that keeps more.
--
-- WHAT THIS DOES NOT DO. It cannot recover what was lost. Those movements were never written down -
-- prev_state was overwritten in place - so the log starts empty and fills from the next sync. The
-- Inbox goes on deriving the stretch before that, and says so rather than letting "Nothing moved"
-- pass for a fact.
--
-- WHY A NEW COLUMN. The Inbox's vocabulary - ready, collected, reserving, shortage - is computed in
-- the page from stage, workflow and the marks. The database has never held it, only the PREVIOUS
-- value of it, in prev_state. A trigger therefore knew where a ticket came from and not where it
-- went. Rather than reimplement that mapping in SQL, where it would drift from the page's copy the
-- first time either changed, the sync now writes the state it computed onto the row beside the
-- prev_state it already writes, at the same moment, from the same function. The trigger reads both
-- and does no mapping of its own.
--
-- HOW IT IS FILLED. A trigger on wh24_tickets, not the page - the same rule wh_activity (084) sets
-- out: the history cannot be edited from the page and cannot miss a change made some other way, by
-- an import or in the SQL editor. The page's only part is wh24_runs below, which records what a run
-- COMPARED - a count only the page can know, because rows it found unchanged are never written.
--
-- IT NEVER LOSES A ROW. No update or delete policy, and a trigger refuses UPDATE, DELETE and
-- TRUNCATE for everybody, the owner and the service role included, as wh_activity does.
--
-- WHO MAY READ IT. Whoever may read the tool - may_read('tool:wh24'), the same test as wh24_tickets'
-- own read policy. Nobody may insert directly.

-- ---- the state the page computed, beside the previous one it already writes ------------------
alter table wh24_tickets add column if not exists state text;

comment on column wh24_tickets.state is
  'The Inbox state the PAGE computed for this row - ready, collected, reserving, shortage and the '
  'rest - written by the sync at the same moment it writes prev_state, from the same function. '
  'NULL means no sync has written this row since migration 094: unknown, not a state. Nothing '
  'derives it in SQL on purpose; the mapping lives in one place, in the page.';

-- ---- the log ----------------------------------------------------------------------------------
create table if not exists wh24_activity (
  id         bigserial primary key,
  at         timestamptz not null,   -- the RUN's stamp (the row's synced_at), so a run groups by it
  ticket     bigint not null,
  stream     text,
  site       text,
  site_name  text,
  kind       text not null,          -- new | move
  from_state text,                   -- null for new, and for a row whose previous state was unknown
  to_state   text not null,
  logged_at  timestamptz not null default now()
);
create index if not exists wh24_activity_at on wh24_activity (at desc, id desc);
create index if not exists wh24_activity_ticket on wh24_activity (ticket);

alter table wh24_activity enable row level security;
drop policy if exists "wh24_activity_read" on wh24_activity;
create policy "wh24_activity_read" on wh24_activity for select using (may_read('tool:wh24'));
revoke insert, update, delete, truncate on wh24_activity from anon, authenticated;

-- the guard: nothing written here is ever changed or taken away
create or replace function wh24_activity_keep() returns trigger
language plpgsql as $$
begin
  raise exception 'The WorkHub24 inbox keeps every movement - it cannot be changed or deleted.';
end $$;
drop trigger if exists wh24_activity_keep_rows on wh24_activity;
drop trigger if exists wh24_activity_keep_all  on wh24_activity;
create trigger wh24_activity_keep_rows before update or delete on wh24_activity
  for each row execute function wh24_activity_keep();
create trigger wh24_activity_keep_all before truncate on wh24_activity
  for each statement execute function wh24_activity_keep();

-- ---- what writes it ---------------------------------------------------------------------------
-- A row is logged when the state the page computed is NOT the state it computed last time. Three
-- things are deliberately not logged:
--   * new.state IS NULL - a write from a page that predates this migration. Unknown, not a move.
--   * old.state IS NULL on an update - we do not know it changed, so we do not say it did. It is
--     logged as a 'move' only once old.state exists, which is the sync after this one.
--   * state unchanged - a corrected title, a stored document, WorkHub's own timestamp. The run's
--     quiet count in wh24_runs says these happened; they are not movements.
create or replace function wh24_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  k text;
  f text;
begin
  if new.state is null then return new; end if;

  if tg_op = 'INSERT' then
    -- prev_state '' is the page saying "this ticket arrived"; anything else is a first sighting
    -- of a row that already existed, which is not an arrival and has no known before.
    k := case when coalesce(new.prev_state, '') = '' then 'new' else 'move' end;
    f := case when k = 'new' then null else new.prev_state end;
  else
    if old.state is null or old.state = new.state then return new; end if;
    k := 'move';
    f := old.state;
  end if;

  insert into wh24_activity (at, ticket, stream, site, site_name, kind, from_state, to_state)
  values (coalesce(new.synced_at, now()), new.id, new.stream, new.site, new.site_name, k, f, new.state);
  return new;
end $$;

drop trigger if exists wh24_log_rows on wh24_tickets;
create trigger wh24_log_rows after insert or update on wh24_tickets
  for each row execute function wh24_log();

-- ---- what a run compared ----------------------------------------------------------------------
-- wh24_sync is ONE row that every sync overwrites - a "last checked" marker, not a history, and it
-- stays that way because the page reads it for "Worth a sync, 14h ago". This is the per-run record
-- beside it. It is written by the page because only the page knows how many rows it compared and
-- found unchanged: a row that did not move is never written, so the database cannot count them.
-- A run with no row here still shows its movements, grouped by their shared stamp.
create table if not exists wh24_runs (
  at       timestamptz primary key,  -- the same stamp the run's rows carry
  tickets  integer not null default 0,   -- rows compared
  moved    integer not null default 0,   -- rows that changed in any way
  quiet    integer not null default 0,   -- rows re-synced with nothing different
  by       text,
  made_at  timestamptz not null default now()
);
create index if not exists wh24_runs_at on wh24_runs (at desc);

alter table wh24_runs enable row level security;
drop policy if exists "wh24_runs_read"  on wh24_runs;
drop policy if exists "wh24_runs_write" on wh24_runs;
create policy "wh24_runs_read"  on wh24_runs for select using (may_read('tool:wh24'));
create policy "wh24_runs_write" on wh24_runs for all using (is_owner()) with check (is_owner());

comment on table wh24_runs is
  'One row per sync run: what it compared, what moved, what was re-synced unchanged. Written by the '
  'page after a publish. The movements themselves are in wh24_activity, written by a trigger.';
