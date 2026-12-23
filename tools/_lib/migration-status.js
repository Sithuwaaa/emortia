/* migration-status.js - ask the DATABASE which migrations have run, and
   never answer from memory.

     node tools/_lib/migration-status.js            probe and report
     node tools/_lib/migration-status.js --sql      print the probe SQL only
     node tools/_lib/migration-status.js --answers <file.json>
     node tools/_lib/migration-status.js --json     machine-readable report

   WHY THIS EXISTS. Four times now a status list has been written from
   memory and been wrong - most recently "yours to run: 083, 084, 085,
   087, 088" when four of the five were already applied and 087 had gone
   in an hour earlier. Corrections did not fix it, because the fault is
   not knowledge, it is that a remembered list is cheap to produce and
   looks exactly like a checked one. So the remembered list stops being
   available: the only way to state a status is to run this, and the only
   thing it reports is what the database answered.

   WHAT IT DOES NOT DO, deliberately:

     - It does not read a migrations table. There isn't one. Migrations
       are pasted into the SQL Editor by hand, so the only record of a
       migration is the thing it left behind.
     - It does not trust the repository for anything but the question.
       Every answer comes from pg_catalog.
     - It does not say "applied" when it could not check. A migration
       with nothing probeable is UNVERIFIABLE, which is neither applied
       nor missing, and the summary refuses to call a run clean while any
       remain unknown. That rule is copied from migrations.js on purpose.
     - WITH NO CREDENTIALS IT REPORTS NOTHING AT ALL. It exits 2 and the
       word for the state of every migration is "unverified". Not "the
       last thing I knew", not "probably applied".

   EVIDENCE, and why each kind is the kind it is:

     table / column       exists in pg_class / pg_attribute. pg_attribute
                          and not information_schema.columns: that view
                          lists views beside tables with nothing to tell
                          them apart, which is how 086 was written against
                          wh24_status and failed with "cannot update
                          view". relkind is carried through so a view is
                          never mistaken for a table again.
     function             prosrc contains a marker line taken from this
                          file's definition. Existence is not enough: the
                          function existing proves some version ran, not
                          this one.
     comment              the live comment contains this file's text. A
                          comment-only migration (085, 088) is otherwise
                          invisible, and those are exactly the ones that
                          get misreported.
     policy               exists by name, AND the predicate functions this
                          file names appear in the live qual. 087 rewrites
                          policies that 048 created, so existence alone
                          cannot tell the two apart - what distinguishes
                          them is that 087's read is_owner() where 048's
                          read may_read().
     index / constraint   exists by name.
     / trigger
     data                 UNPROVABLE, and named as such. Rows can be
                          edited, inserted by hand, or removed after the
                          migration ran, so their presence is not evidence
                          that a file was executed. 080 inserts holidays
                          and nothing else; it is honest to say so.

   SUPERSESSION. If a later migration redefines the same function, or
   re-comments the same object, then this file's text CANNOT be in the
   database even though the file ran. That is reported as superseded, not
   as missing - the distinction the first draft of migrations-live.js got
   wrong in the one direction that matters.

   CREDENTIALS. SUPABASE_ACCESS_TOKEN (a personal access token) and a
   project ref, taken from SUPABASE_PROJECT_REF or read out of
   supabase-config.js. This is deliberately not available in CI: the
   repository is public. Run it by hand before saying anything about
   migration status.

   NO TOKEN TO HAND? --sql prints the one query it would run; paste that
   into the SQL Editor, save the JSON reply, and pass it back with
   --answers. Same report, same rules, no token anywhere. */

'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..', '..');
const SQLDIR = path.join(ROOT, 'supabase');

/* ===================================================================
   1. WHAT EACH MIGRATION LEFT BEHIND, read out of the file
   =================================================================== */

function files() {
  return fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
}

/* A FUNCTION BODY IS STORED TEXT, NOT EXECUTED DDL. `create or replace
   function f() ... $$ ... create policy ... $$;` does not create a
   policy; it writes one line of a function that might. 086 builds DDL
   with execute format() inside such a body, and scanning it would invent
   a dozen objects that no migration creates.

   An anonymous `do $$ ... $$` block is the opposite: it runs on the
   spot, and most of this repository's idempotent guards are written as
   one. So named function bodies are blanked and `do` blocks are kept.

   Blanking preserves length, so every offset found afterwards still
   points at the right place in the original text. */
function stripFunctionBodies(sql) {
  const rx = /(create\s+or\s+replace\s+function\s+[a-z_][a-z0-9_]*\s*\([^)]*\)[\s\S]*?as\s*\$\$)([\s\S]*?)(\$\$)/gi;
  return sql.replace(rx, (m, head, body, tail) => head + body.replace(/[^\n]/g, ' ') + tail);
}

/* PROSE IS NOT DDL. 037 explains itself with the line

     -- create or replace view will accept new columns added at the end

   and the first run of this duly reported a view called "will", then
   another called "accepts" out of 039. A checker that invents objects no
   migration creates will report them missing for ever.

   Comments are blanked rather than cut, so every offset found afterwards
   still points at the right place - the add-column scan pairs each
   column with the nearest ALTER TABLE before it by position. A -- inside
   a quoted string is not a comment, so the scan tracks whether it is in
   one; the comment TEXT of a comment-on statement lives inside such a
   string and has to survive intact. */
function stripComments(sql) {
  const out = sql.split('');
  let i = 0;
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== NL) out[k] = ' '; };
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'") {                        // a string: skip it whole, '' included
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue; }
        if (sql[i] === "'") { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '-' && sql[i + 1] === '-') {
      let j = sql.indexOf(NL, i);
      if (j < 0) j = sql.length;
      blank(i, j); i = j; continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 1, j = i + 2;              // Postgres nests block comments
      while (j < sql.length && depth) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth++; j += 2; continue; }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; continue; }
        j++;
      }
      blank(i, j); i = j; continue;
    }
    i++;
  }
  return out.join('');
}

/* Adjacent string literals in Postgres concatenate when a newline
   separates them, which is how 088's column comment is written as three
   lines. Read them as one string, and collapse whitespace: prosrc and
   comments both come back CRLF when something was pasted through the SQL
   Editor while the files are LF, and a comparison that does not
   normalise reads every one of them as different. */
function readLiteral(sql, from) {
  let i = from, out = '', seen = false;
  while (i < sql.length) {
    while (i < sql.length && /\s/.test(sql[i])) i++;
    if (sql[i] !== "'") break;
    i++;
    let s = '';
    while (i < sql.length) {
      if (sql[i] === "'" && sql[i + 1] === "'") { s += "'"; i += 2; continue; }
      if (sql[i] === "'") { i++; break; }
      s += sql[i++];
    }
    out += s; seen = true;
    const save = i;
    while (i < sql.length && /\s/.test(sql[i])) i++;
    if (sql[i] !== "'") { i = save; break; }
  }
  return seen ? { text: out, end: i } : null;
}

/* `using (` and `with check (` match "an identifier followed by a
   paren" as readily as `is_owner(` does, and the first run of this
   reported every 087 policy as calling using(), is_owner() and check().
   A predicate's evidence is the FUNCTIONS it calls, so the grammar words
   that can sit in front of a paren are named and dropped. */
const NOT_A_CALL = new Set(['using', 'check', 'with', 'for', 'to', 'and', 'or', 'not',
  'in', 'is', 'as', 'on', 'case', 'when', 'then', 'else', 'end', 'cast',
  'select', 'values', 'exists', 'coalesce', 'array', 'any', 'all']);

const flat = s => String(s == null ? '' : s).replace(/\r/g, '').replace(/\s+/g, ' ').trim();

/* The marker rule, same as migrations-live.js: a line that appears in
   THIS definition of the function and in no earlier one. A declare line
   is identical across versions, so a database still running the old
   function would match a marker taken from the new one and be called up
   to date - confidently wrong, in the direction this whole file exists to
   prevent. */
function bodyLines(body) {
  return body.replace(/\/\*[\s\S]*?\*\//g, '\n').split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('--')
      && !/^(begin|end|declare)$/i.test(l)
      && !/^language\s/i.test(l)
      && !/^as\s*\$\$|^\$\$/.test(l)
      && !/^returns\s/i.test(l)
      && !/^(security\s+definer|set\s+search_path|stable|volatile|immutable)\b/i.test(l));
}

/* HOW MANY MARKER LINES TO CARRY, and why it is not one.

   The first run of this reported attend_log, attend_work_log and wh_log
   as older versions than the migrations that created them. They were
   not. 086 rewrites function bodies IN PLACE - it reads
   pg_get_functiondef, swaps (select username from profiles ...) for a
   display_name form, and executes the result - so one line of each of
   those bodies no longer matches the file it came from, while every
   other line does and the migration certainly ran.

   One marker line makes that look like a stale database, which is being
   confidently wrong in the exact direction this file exists to prevent.
   Several candidates fix it without weakening anything: every candidate
   is, by construction, absent from EVERY earlier version of the same
   function, so a match on any one of them still proves the database is
   running this version rather than an older one.

   Five survives a substitution and keeps the query short enough to
   paste. */
const MARKERS = 5;

/* src is [{file, sql}] - supabase/ when left out. The test passes its own
   so that the marker rules can be exercised on SQL written to break them,
   rather than only on migrations that happen to exist. */
function functionDefs(src) {
  const all = new Map();                       // fn -> [{file, body}]
  for (const item of (src || files().map(f => ({ file: f })))) {
    const f = item.file;
    const sql = item.sql != null ? item.sql
      : fs.readFileSync(path.join(SQLDIR, f), 'utf8');
    const rx = /create\s+or\s+replace\s+function\s+([a-z_][a-z0-9_]*)\s*\([^)]*\)([\s\S]*?)\$\$;/gi;
    let m;
    while ((m = rx.exec(sql))) {
      const k = m[1].toLowerCase();
      if (!all.has(k)) all.set(k, []);
      all.get(k).push({ file: f, body: m[2] });
    }
  }
  return all;
}

/* Evidence for one migration file. Each item: { kind, rel, name, want,
   why } - rel/name identify the object, want is the text that must be
   present where a text comparison is the evidence. */
/* Blank what is inside single quotes, keeping the quotes and the length.
   stripComments already knows not to read a -- inside a literal as a
   comment, which left the literal's text in place for the object scans
   to find: insert into t values ('create table fake (x int)') invented a
   table called fake. Comment evidence still reads the text, so the two
   copies are kept apart - comments from sql, objects from ddl. */
function stripLiterals(sql) {
  const out = sql.split('');
  let i = 0;
  while (i < sql.length) {
    if (sql[i] !== "'") { i++; continue; }
    i++;
    while (i < sql.length) {
      if (sql[i] === "'" && sql[i + 1] === "'") { out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (sql[i] === "'") { i++; break; }
      if (out[i] !== NL) out[i] = ' ';
      i++;
    }
  }
  return out.join('');
}

function evidenceFor(file, sqlRaw, fnDefs, commentOwners, drops) {
  const sql = stripComments(stripFunctionBodies(sqlRaw));
  const ddl = stripLiterals(sql);
  const ev = [];
  const seen = new Set();
  const gone = (k, n) => (drops ? droppedAfter(drops, k, n, file) : null);
  const add = e => {
    const k = e.kind + '|' + (e.rel || '') + '|' + (e.name || '');
    if (seen.has(k)) return;
    seen.add(k); ev.push(e);
  };
  let m;

  /* ---- tables and views ---- */
  const tbl = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi;
  while ((m = tbl.exec(ddl)))
    add({ kind: 'table', rel: m[1].toLowerCase(), relkind: 'r', superseded: gone('table', m[1]) });
  const vw = /create\s+(?:or\s+replace\s+)?view\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi;
  while ((m = vw.exec(ddl)))
    add({ kind: 'table', rel: m[1].toLowerCase(), relkind: 'v', superseded: gone('table', m[1]) });

  /* ---- columns ---- A column is written as `alter table T ... add
     column C`, and one alter can add several. Pair each add with the
     nearest alter-table before it rather than assuming one of each. */
  const alters = [];
  const at = /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi;
  while ((m = at.exec(ddl))) alters.push({ at: m.index, rel: m[1].toLowerCase() });
  const relAt = i => { let r = null; for (const a of alters) if (a.at < i) r = a.rel; return r; };
  const col = /add\s+column\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi;
  while ((m = col.exec(ddl))) {
    const rel = relAt(m.index);
    if (rel) add({ kind: 'column', rel, name: m[1].toLowerCase() });
  }

  /* ---- functions ---- */
  const fn = /create\s+or\s+replace\s+function\s+([a-z_][a-z0-9_]*)\s*\(/gi;
  while ((m = fn.exec(sqlRaw))) {
    const name = m[1].toLowerCase();
    const defs = fnDefs.get(name) || [];
    const mine = defs.filter(d => d.file === file);
    if (!mine.length) continue;
    const idx = defs.indexOf(mine[mine.length - 1]);
    /* ABSENT THE WAY THE PROBE WILL LOOK FOR IT. The first version of
       this compared whole trimmed lines, which is not what the query
       does: the query asks position(flat(marker) in flat(prosrc)), a
       substring test over text with every run of whitespace collapsed.
       A line that is not an exact earlier line can still sit inside an
       earlier body that broke it differently, and 14 of the markers in
       this repo did. Each of those would have matched an older live
       function and called a stale database current. */
    let earlier = '';
    for (let i = 0; i < idx; i++) earlier += ' ' + flat(defs[i].body);
    const cand = bodyLines(mine[mine.length - 1].body)
      .filter(l => l.length >= 40 && !earlier.includes(flat(l)));
    const superseded = defs.length - 1 > idx ? defs[defs.length - 1].file : null;
    add({ kind: 'function', name, want: cand.slice(0, MARKERS), superseded,
          why: cand.length ? null
            : (defs.length > 1
               ? 'every line in it also appears in an earlier version, so no line can tell them apart'
               : 'no line in it is long enough to be a marker') });
  }

  /* ---- policies ---- Existence is weak evidence on its own, because
     several migrations recreate the same policy by name. What separates
     them is the predicate: 087's policies read is_owner() where the ones
     they replace read may_read(). So the function names inside using()
     and with check() are carried as part of the evidence. */
  const pol = /create\s+policy\s+"([^"]+)"\s+on\s+(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)([\s\S]*?);/gi;
  while ((m = pol.exec(ddl))) {
    const calls = [...new Set((m[4].match(/\b([a-z_][a-z0-9_]*)\s*\(/g) || [])
      .map(s => s.replace(/\s*\($/, '').toLowerCase())
      .filter(s => !NOT_A_CALL.has(s)))];
    const after = drops ? lastWordAfter(drops, 'policy', m[1], file) : null;
    add({ kind: 'policy', sch: (m[2] || 'public').toLowerCase(),
          rel: m[3].toLowerCase(), name: m[1], calls,
          superseded: after ? after.file : null,
          wasDropped: !!(after && after.act === 'drop') });
  }

  /* ---- indexes, constraints, triggers ---- */
  const ix = /create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi;
  while ((m = ix.exec(ddl)))
    add({ kind: 'index', name: m[1].toLowerCase(), superseded: gone('index', m[1]) });
  const con = /add\s+constraint\s+([a-z_][a-z0-9_]*)/gi;
  while ((m = con.exec(ddl)))
    add({ kind: 'constraint', name: m[1].toLowerCase(), superseded: gone('constraint', m[1]) });
  /* The table comes after the timing clause - "after insert on
     auth.users" - so it is read too, within a bounded window so the
     scan cannot wander into the next statement. */
  const trg = /create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+([a-z_][a-z0-9_]*)[\s\S]{0,120}?\bon\s+(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)/gi;
  while ((m = trg.exec(ddl)))
    add({ kind: 'trigger', name: m[1].toLowerCase(),
          sch: (m[2] || 'public').toLowerCase(), rel: m[3].toLowerCase(),
          superseded: gone('trigger', m[1]) });

  /* ---- comments ---- The only thing a comment-only migration leaves. */
  const cc = /comment\s+on\s+column\s+(?:public\.)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s+is/gi;
  while ((m = cc.exec(sql))) {
    const lit = readLiteral(sql, m.index + m[0].length);
    const key = m[1].toLowerCase() + '.' + m[2].toLowerCase();
    add({ kind: 'comment-col', rel: m[1].toLowerCase(), name: m[2].toLowerCase(),
          want: lit ? flat(lit.text) : null,
          superseded: lastOwner(commentOwners, 'col:' + key, file) });
  }
  const ct = /comment\s+on\s+table\s+(?:public\.)?([a-z_][a-z0-9_]*)\s+is/gi;
  while ((m = ct.exec(sql))) {
    const lit = readLiteral(sql, m.index + m[0].length);
    add({ kind: 'comment-table', rel: m[1].toLowerCase(),
          want: lit ? flat(lit.text) : null,
          superseded: lastOwner(commentOwners, 'tbl:' + m[1].toLowerCase(), file) });
  }

  /* ---- data ---- Named, and never counted as evidence. */
  const ins = /insert\s+into\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi;
  while ((m = ins.exec(ddl))) add({ kind: 'data', rel: m[1].toLowerCase() });
  const upd = /^\s*update\s+(?:public\.)?([a-z_][a-z0-9_]*)\b[\s\S]{0,80}?\bset\b/gim;
  while ((m = upd.exec(ddl))) add({ kind: 'data', rel: m[1].toLowerCase() });
  const del = /^\s*delete\s+from\s+(?:public\.)?([a-z_][a-z0-9_]*)/gim;
  while ((m = del.exec(ddl))) add({ kind: 'data', rel: m[1].toLowerCase() });

  return ev;
}

/* WHAT A LATER MIGRATION TOOK AWAY.

   015 adds the constraint profiles_role_shape; 021 drops it and does not
   put it back, because by then the check lives under another name. The
   constraint is therefore absent from a database in which 015 certainly
   ran, and reading that absence as "015 is not applied" is the same
   mistake as reading a rewritten function body as a stale one.

   So every add and drop of a named constraint, policy, index and trigger
   is read across the whole folder in order, and an object whose last
   word is a drop is reported as superseded by the file that dropped it -
   not as missing.

   Same-file drop-then-create is the ordinary idempotent pattern in this
   repository and is not a removal: only the LAST event for a name
   decides, and within one file a create after a drop wins. */
function dropOwnership() {
  const ev = new Map();                        // kind|name -> [{file, act}]
  const at = (sql, rx, act, kind) => {
    let m; const out = [];
    while ((m = rx.exec(sql))) out.push({ at: m.index, name: m[1].toLowerCase(), act, kind });
    return out;
  };
  for (const f of files()) {
    const sql = stripLiterals(
      stripComments(stripFunctionBodies(fs.readFileSync(path.join(SQLDIR, f), 'utf8'))));
    const seen = [].concat(
      at(sql, /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi, 'add', 'table'),
      at(sql, /create\s+(?:or\s+replace\s+)?view\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi, 'add', 'table'),
      at(sql, /drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi, 'drop', 'table'),
      at(sql, /drop\s+view\s+(?:if\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi, 'drop', 'table'),
      at(sql, /add\s+constraint\s+([a-z_][a-z0-9_]*)/gi, 'add', 'constraint'),
      at(sql, /drop\s+constraint\s+(?:if\s+exists\s+)?([a-z_][a-z0-9_]*)/gi, 'drop', 'constraint'),
      at(sql, /create\s+policy\s+"([^"]+)"/gi, 'add', 'policy'),
      at(sql, /drop\s+policy\s+(?:if\s+exists\s+)?"([^"]+)"/gi, 'drop', 'policy'),
      at(sql, /create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)/gi, 'add', 'index'),
      at(sql, /drop\s+index\s+(?:if\s+exists\s+)?([a-z_][a-z0-9_]*)/gi, 'drop', 'index'),
      at(sql, /create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+([a-z_][a-z0-9_]*)/gi, 'add', 'trigger'),
      at(sql, /drop\s+trigger\s+(?:if\s+exists\s+)?([a-z_][a-z0-9_]*)/gi, 'drop', 'trigger')
    ).sort((a, b) => a.at - b.at);
    for (const e of seen) push(ev, e.kind + '|' + e.name, f + '#' + e.act);
  }
  return ev;
}
/* WHO HAD THE LAST WORD AFTER THIS FILE, and which way.

   { file, act: 'drop' }  a later migration took the object away
   { file, act: 'add'  }  a later migration replaced it
   null                   this file's version is still the current one

   Both kinds matter, and the second is the one the first draft missed.
   036 creates wh24_m_insert with may_read; 040 drops it and creates it
   again with is_owner. The object exists, so it is not missing - but its
   predicate is 040's, not 036's, and a checker that only knows about
   removals reads that as "036 was never applied". Which it plainly was,
   because 040 could not have replaced a policy that did not exist. */
function lastWordAfter(ev, kind, name, file) {
  const l = ev.get(kind + '|' + String(name).toLowerCase()) || [];
  const mine = l.findIndex(x => x.startsWith(file + '#'));
  if (mine < 0) return null;
  for (let i = l.length - 1; i > mine; i--) {
    const [f, act] = l[i].split('#');
    if (f !== file) return { file: f, act };
  }
  return null;
}
/* The file that removed this object after the given one, or null. An
   object that exists is not missing however often it was replaced, so
   only a removal changes the answer for a kind whose evidence is mere
   existence. */
function droppedAfter(ev, kind, name, file) {
  const w = lastWordAfter(ev, kind, name, file);
  return w && w.act === 'drop' ? w.file : null;
}

/* Which file has the last word on each comment. Built across the whole
   folder before any file is judged, because a file cannot know on its own
   that a later one overwrote it. */
function commentOwnership() {
  const owners = new Map();                     // key -> [files in order]
  for (const f of files()) {
    const sql = stripComments(stripFunctionBodies(fs.readFileSync(path.join(SQLDIR, f), 'utf8')));
    let m;
    const cc = /comment\s+on\s+column\s+(?:public\.)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s+is/gi;
    while ((m = cc.exec(sql))) push(owners, 'col:' + m[1].toLowerCase() + '.' + m[2].toLowerCase(), f);
    const ct = /comment\s+on\s+table\s+(?:public\.)?([a-z_][a-z0-9_]*)\s+is/gi;
    while ((m = ct.exec(sql))) push(owners, 'tbl:' + m[1].toLowerCase(), f);
  }
  return owners;
}
function push(map, k, v) { if (!map.has(k)) map.set(k, []); if (!map.get(k).includes(v)) map.get(k).push(v); }
function lastOwner(owners, key, file) {
  const l = owners.get(key) || [];
  const last = l[l.length - 1];
  return last && last !== file ? last : null;
}

function plan() {
  const fnDefs = functionDefs();
  const owners = commentOwnership();
  const drops = dropOwnership();
  return files().map(f => ({
    file: f,
    evidence: evidenceFor(f, fs.readFileSync(path.join(SQLDIR, f), 'utf8'), fnDefs, owners, drops),
  }));
}

/* ===================================================================
   2. ONE QUESTION TO THE DATABASE

   One row goes out per piece of evidence and one short answer comes
   back. The first draft asked for the objects themselves, which meant
   every function body in the schema travelling back to be compared
   here - a megabyte to answer 589 yes-or-no questions, and too much to
   paste through the SQL Editor when there is no token to hand.

   So the comparison happens where the text lives. What crosses the wire
   is a verdict word per item: 'yes', '' for absent, 'old' for a function
   running an earlier version, 'other' for a comment that says something
   different. The JS still decides applied / not applied / superseded
   from those words, so the rule stays here and stays testable with no
   database at all.

   BOTH SIDES ARE NORMALISED BEFORE ANY COMPARISON. prosrc and comments
   come back CRLF whenever something was pasted through the SQL Editor,
   while the files on disk are LF; a comparison that does not strip
   chr(13) and collapse runs of whitespace reads every single one of them
   as different. That has cost a day before now.
   =================================================================== */

const NL = String.fromCharCode(10);
const lit = s => "'" + String(s == null ? '' : s).replace(/'/g, "''") + "'";

/* Normalise a text expression the same way flat() does in JS. */
const norm = x => "btrim(regexp_replace(replace(" + x + ", chr(13), ''), '" + "\\" + "s+', ' ', 'g'))";

/* THE QUESTION IS SENT SHORT. Spelling out "083_attend_work_notes.sql"
   and "comment-table" 589 times put 20 KB of punctuation on the wire to
   ask 589 yes-or-no questions, and a query that has to be pasted into
   the SQL Editor by hand is a query whose length is a correctness
   problem. A migration is identified by its number and a kind by one
   letter; both are mapped straight back on the way in.

   'data' items are not asked at all. Their answer does not depend on
   anything the database could say - rows can be edited after the fact,
   so their presence is never evidence - and asking would only invite the
   reply to be read as proof. */
const KIND = { table: 't', column: 'c', function: 'f', policy: 'p', index: 'i',
               constraint: 'k', trigger: 'g', 'comment-col': 'm', 'comment-table': 'M' };
const fileNo = f => String(f).slice(0, 3);
const answerKey = (file, e) => [fileNo(file), KIND[e.kind] || '?', e.rel || '', e.name || ''].join('|');

function probeSql(P) {
  const rows = [];
  for (const p of P) for (const e of p.evidence) {
    if (!KIND[e.kind]) continue;
    /* Several marker lines travel as one value joined by chr(1) - a
       character no SQL source or comment contains. It is spelled out as
       ||chr(1)|| rather than embedded raw, because a query with an
       invisible control character in it cannot be read or checked by
       anyone, and this one has to be pasteable by hand. */
    const parts = (Array.isArray(e.want) ? e.want : [e.want])
      .filter(x => x != null && x !== '').map(flat).filter(Boolean);
    const want = parts.length ? parts.map(lit).join(' || chr(1) || ') : "''";
    rows.push('(' + [lit(fileNo(p.file)), lit(KIND[e.kind]), lit(e.rel || ''), lit(e.name || ''),
                     want, lit(e.relkind || ''),
                     lit((e.calls || []).join(' ')), lit(e.sch || 'public')].join(', ') + ')');
  }
  if (!rows.length) rows.push("('', '', '', '', '', '', '', '')");
  return [
    'with want(file, kind, rel, nm, txt, rk, calls, sch) as (values',
    '  ' + rows.join(',' + NL + '  '),
    '),',
    'rel as (select c.oid, n.nspname as sch, c.relname, c.relkind::text as kind from pg_class c',
    '          join pg_namespace n on n.oid = c.relnamespace',
    "          where n.nspname in ('public', 'auth', 'storage'))",
    'select w.file, w.kind, w.rel, w.nm, case w.kind',
    "  when 't' then coalesce((select kind from rel where sch = w.sch and relname = w.rel), '')",
    "  when 'c' then coalesce((select 'yes' from pg_attribute a join rel r on r.oid = a.attrelid",
    '                                where r.sch = w.sch and r.relname = w.rel and a.attname = w.nm',
    "                                  and a.attnum > 0 and not a.attisdropped limit 1), '')",
    /* EVERY OVERLOAD, not the first one pg_proc happens to return.
       track_signin exists twice - 025 takes four arguments, 026 adds
       p_platform - and a `limit 1` over pg_proc picked the four-argument
       body, found none of 026's lines in it, and reported 026 as an older
       version. 026 is in the database; the query was looking at its
       predecessor. A marker in any overload counts, because each overload
       is a function its migration really created. */
    "  when 'f' then case",
    '         when not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace',
    "                           where n.nspname = 'public' and p.proname = w.nm) then ''",
    "         when w.txt = '' then 'exists'",
    '         when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace,',
    '                           unnest(string_to_array(w.txt, chr(1))) mk',
    "                       where n.nspname = 'public' and p.proname = w.nm",
    '                         and position(' + norm('mk') + ' in ' + norm('p.prosrc') + ") > 0) then 'yes'",
    "         else 'old' end",
    "  when 'p' then coalesce((select " + norm("coalesce(qual, '') || ' ' || coalesce(with_check, '')"),
    '       from pg_policies',
    "      where schemaname = w.sch and policyname = w.nm and tablename = w.rel limit 1), '')",
    "  when 'i' then coalesce((select 'yes' from pg_indexes",
    "      where schemaname = 'public' and indexname = w.nm limit 1), '')",
    "  when 'k' then coalesce((select 'yes' from pg_constraint c",
    '       join pg_namespace n on n.oid = c.connamespace',
    "      where n.nspname = 'public' and c.conname = w.nm limit 1), '')",
    "  when 'g' then coalesce((select 'yes' from pg_trigger t join rel r on r.oid = t.tgrelid",
    "      where not t.tgisinternal and t.tgname = w.nm",
    "        and r.sch = w.sch and r.relname = w.rel limit 1), '')",
    "  when 'm' then coalesce((select case",
    '         when position(' + norm('w.txt') + ' in ' + norm('col_description(r.oid, a.attnum)') + ") > 0 then 'yes'",
    "         else 'other' end",
    '       from pg_attribute a join rel r on r.oid = a.attrelid',
    "      where r.sch = 'public' and r.relname = w.rel and a.attname = w.nm and a.attnum > 0",
    "        and not a.attisdropped and col_description(r.oid, a.attnum) is not null limit 1), '')",
    "  when 'M' then coalesce((select case",
    '         when position(' + norm('w.txt') + ' in ' + norm("obj_description(r.oid, 'pg_class')") + ") > 0 then 'yes'",
    "         else 'other' end",
    '       from rel r',
    "      where r.sch = 'public' and r.relname = w.rel",
    "        and obj_description(r.oid, 'pg_class') is not null limit 1), '')",
    "  else 'n/a' end as got",
    '  from want w',
    " where w.file <> ''",
    ' order by w.file, w.kind, w.rel, w.nm',
  ].join(NL);
}

/* The reply, keyed the same way the evidence is. */
function indexAnswers(rows) {
  const A = new Map();
  for (const r of (rows || [])) {
    A.set([r.file, r.kind, r.rel || '', r.nm || ''].join('|'), String(r.got == null ? '' : r.got));
  }
  return A;
}

/* ===================================================================
   3. THE VERDICT
   =================================================================== */

/* yes / no / superseded / unprovable, one evidence item at a time. The
   database has already done every comparison; what is decided here is
   what its answer MEANS, which is the part that was got wrong before:
   a function that exists is not a function that is up to date, and a
   comment that a later migration rewrote is superseded, not missing. */
/* A MISSING ANSWER IS NOT A MISSING OBJECT. The first run of this with a
   hand-pasted answer set dropped one row - 055's wh_inbound - and the
   report said the function "is not in the database at all". It is there;
   nobody had asked about it. Every kind now goes through one guard, and a
   file with an unanswered item is unverifiable, never applied: a partial
   probe must not be able to read as a clean bill of health. */
function judge(e, got, where) {
  const g = got == null ? undefined : String(got);
  const at = where ? where + '.' : '';
  if (g === undefined && e.kind !== 'data')
    return { v: 'unanswered', say: 'NO ANSWER for ' + e.kind + ' '
             + (e.name || e.rel || '?') + ' - the probe did not cover it' };
  switch (e.kind) {
    case 'table':
      if (!g) return e.superseded
        ? { v: 'superseded', say: e.rel + ' was dropped by ' + e.superseded }
        : { v: 'no', say: 'no ' + e.rel + ' in the schema' };
      if (e.relkind && g !== e.relkind)
        return { v: 'no', say: e.rel + " exists but is relkind '" + g + "', not '" + e.relkind + "'" };
      return { v: 'yes', say: e.rel + " (relkind '" + g + "')" };
    case 'column':
      return g === 'yes' ? { v: 'yes', say: e.rel + '.' + e.name }
                         : { v: 'no', say: 'no column ' + e.rel + '.' + e.name };
    case 'function':
      if (!g) return { v: 'no', say: e.name + '() is not in the database at all' };
      if (g === 'exists' || !(Array.isArray(e.want) ? e.want.length : e.want))
        return { v: 'unprovable', say: e.name + '() exists, but ' + (e.why || 'it has no usable marker') };
      if (g === 'yes') return { v: 'yes', say: e.name + '()' };
      if (e.superseded) return { v: 'superseded', say: e.name + '() was redefined by ' + e.superseded };
      return { v: 'no', say: e.name + '() is an OLDER version - none of its '
               + (Array.isArray(e.want) ? e.want.length : 1) + ' marker lines is in the live body'
               + ', e.g. ' + String(Array.isArray(e.want) ? e.want[0] : e.want).slice(0, 60) };
    case 'policy': {
      if (!g) return e.wasDropped
        ? { v: 'superseded', say: 'policy "' + e.name + '" was dropped by ' + e.superseded }
        : { v: 'no', say: 'no policy "' + e.name + '" on ' + e.rel };
      const missing = (e.calls || []).filter(c => !g.includes(c));
      if (missing.length)
        return e.superseded
          ? { v: 'superseded', say: 'policy "' + e.name + '" was rewritten by ' + e.superseded }
          : { v: 'no', say: '"' + e.name + '" on ' + e.rel + ' exists but its predicate does not call '
                   + missing.join(', ') + ' - an older version of the policy' };
      return { v: 'yes', say: '"' + e.name + '" on ' + e.rel
               + ((e.calls || []).length ? ' (' + e.calls.join(', ') + ')' : '') };
    }
    case 'index':
      if (g === 'yes') return { v: 'yes', say: 'index ' + e.name };
      return e.superseded
        ? { v: 'superseded', say: 'index ' + e.name + ' was dropped by ' + e.superseded }
        : { v: 'no', say: 'no index ' + e.name };
    case 'constraint':
      if (g === 'yes') return { v: 'yes', say: 'constraint ' + e.name };
      return e.superseded
        ? { v: 'superseded', say: 'constraint ' + e.name + ' was dropped by ' + e.superseded }
        : { v: 'no', say: 'no constraint ' + e.name };
    case 'trigger':
      if (g === 'yes') return { v: 'yes', say: 'trigger ' + e.name + ' on ' + (e.sch || 'public') + '.' + e.rel };
      return e.superseded
        ? { v: 'superseded', say: 'trigger ' + e.name + ' was dropped by ' + e.superseded }
        : { v: 'no', say: 'no trigger ' + e.name + ' on ' + (e.sch || 'public') + '.' + e.rel };
    case 'comment-col': case 'comment-table': {
      const what = e.kind === 'comment-col'
        ? 'the comment on ' + e.rel + '.' + e.name
        : 'the comment on table ' + e.rel;
      if (!e.want) return { v: 'unprovable', say: what + " - this file's text could not be read" };
      if (g === 'yes') return { v: 'yes', say: what };
      if (e.superseded) return { v: 'superseded', say: what + ' was rewritten by ' + e.superseded };
      if (g === 'other') return { v: 'no', say: what + ' says something else - the file does not match the database' };
      return { v: 'no', say: what + ' is not set in the database' };
    }
    case 'data':
      return { v: 'unprovable', say: 'writes rows into ' + e.rel
               + ' - rows can be edited afterwards, so finding them proves nothing' };
    default:
      return { v: 'unprovable', say: at + 'no probe for ' + e.kind };
  }
}

/* PARTLY APPLIED IS A REAL STATE, and leaving it out would have
   misreported the only divergence this has found so far. 044 adds
   wh24_tickets.prev_state and comments it; the column is there and the
   comment is not. "Not applied" would send somebody to run a migration
   that is almost entirely in place, and "applied" would hide a line that
   never took. Both are worse than saying which part is missing. */
function verdict(p, A) {
  const seen = p.evidence.map(e => ({ e, r: judge(e, A.get(answerKey(p.file, e))) }));
  const gaps = seen.filter(s => s.r.v === 'unanswered').length;
  const hard = seen.filter(s => s.r.v !== 'unprovable' && s.r.v !== 'unanswered');
  const bad = hard.filter(s => s.r.v === 'no').length;
  let state;
  if (gaps) state = 'unverifiable';
  else if (!hard.length) state = 'unverifiable';
  else if (!bad) state = 'applied';
  else if (bad === hard.length) state = 'NOT APPLIED';
  else state = 'PARTLY APPLIED';
  return { file: p.file, state, seen };
}

/* ===================================================================
   4. RUNNING IT
   =================================================================== */

function projectRef() {
  if (process.env.SUPABASE_PROJECT_REF) return process.env.SUPABASE_PROJECT_REF;
  try {
    const cfg = fs.readFileSync(path.join(__dirname, 'supabase-config.js'), 'utf8');
    const m = cfg.match(/https:\/\/([a-z0-9]+)\.supabase\.co/);
    if (m) return m[1];
  } catch (e) {}
  return null;
}

function query(sql, token, ref) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ query: sql });
    const req = https.request({
      host: 'api.supabase.com', method: 'POST',
      path: '/v1/projects/' + ref + '/database/query',
      headers: { 'Authorization': 'Bearer ' + token,
                 'Content-Type': 'application/json',
                 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let t = '';
      res.on('data', d => t += d);
      res.on('end', () => {
        if (res.statusCode !== 200 && res.statusCode !== 201)
          return reject(new Error('HTTP ' + res.statusCode + ': ' + t.slice(0, 200)));
        try { resolve(JSON.parse(t)); } catch (e) { reject(new Error('unreadable reply: ' + t.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/* The one sentence the caller is allowed to repeat. It names the
   migrations and the state and nothing else, and when the database could
   not be reached it is the word "unverified" and no list. */
function report(V, opts) {
  const o = opts || {};
  const by = s => V.filter(v => v.state === s).map(v => v.file);
  const out = [];
  out.push('--- migration status, as of what the database answered ---');
  out.push('');
  for (const v of V) {
    const tag = v.state === 'applied' ? 'applied       '
              : v.state === 'NOT APPLIED' ? 'NOT APPLIED   '
              : v.state === 'PARTLY APPLIED' ? 'PARTLY APPLIED'
              : 'unverifiable  ';
    out.push('  ' + tag + '  ' + v.file);
    if (o.verbose || v.state !== 'applied')
      for (const s of v.seen) out.push('                  ' + pad(s.r.v) + s.r.say);
  }
  const notApplied = by('NOT APPLIED'), partly = by('PARTLY APPLIED'), unknown = by('unverifiable');
  out.push('');
  out.push(by('applied').length + ' applied, ' + partly.length + ' partly applied, '
    + notApplied.length + ' not applied, ' + unknown.length + ' unverifiable');
  out.push('');
  if (notApplied.length) out.push('TO RUN: ' + notApplied.join(', '));
  else out.push('TO RUN: nothing - every migration with probeable evidence is in the database.');
  if (partly.length) {
    out.push('');
    out.push('PARTLY APPLIED (' + partly.length + ') - some of what each of these creates is in the');
    out.push('database and some is not. Read the lines above before rerunning one:');
    out.push('  ' + partly.join(', '));
  }
  if (unknown.length) {
    out.push('');
    out.push('UNVERIFIABLE (' + unknown.length + ') - these left nothing behind that can be probed,');
    out.push('so they are neither applied nor missing. Do not report them as either:');
    out.push('  ' + unknown.join(', '));
  }
  return out.join('\n');
}
const pad = v => (v === 'yes' ? 'ok        ' : v === 'no' ? 'MISSING   '
                : v === 'superseded' ? 'superseded ' : 'unprovable ');

/* --from / --to narrow the run to a range of migration numbers. Asking
   "has 087 landed?" should not cost 589 probes, and the query is pasted
   by hand when there is no token, where its length is a correctness
   problem of its own. The range changes which migrations are ASKED
   about; it never changes how an answer is read. */
function inRange(file, argv) {
  const n = parseInt(file, 10);
  const num = flag => { const i = argv.indexOf(flag); return i > -1 ? parseInt(argv[i + 1], 10) : null; };
  const lo = num('--from'), hi = num('--to');
  if (lo != null && n < lo) return false;
  if (hi != null && n > hi) return false;
  return true;
}

async function main() {
  const argv = process.argv.slice(2);
  const P = plan().filter(p => inRange(p.file, argv));
  const sql = probeSql(P);

  if (argv.includes('--sql')) { console.log(sql); process.exit(0); }

  let rows = null;
  const ai = argv.indexOf('--answers');
  if (ai > -1 && argv[ai + 1]) {
    const raw = JSON.parse(fs.readFileSync(argv[ai + 1], 'utf8'));
    rows = Array.isArray(raw) ? raw : (raw.rows || raw.result || null);
    if (!rows) { console.log('--answers: expected an array of rows, or {rows:[...]}'); process.exit(2); }
  } else {
    const token = process.env.SUPABASE_ACCESS_TOKEN, ref = projectRef();
    if (!token || !ref) {
      console.log('MIGRATION STATUS: UNVERIFIED.');
      console.log('');
      console.log('  The database was not reachable from here, so there is no status to');
      console.log('  report. Not "probably applied", not the last list anyone remembers -');
      console.log('  unverified, for all ' + P.length + ' migrations.');
      console.log('');
      console.log('  To get an answer: set SUPABASE_ACCESS_TOKEN (a personal access token)');
      console.log('  and run this again. With no token to hand, run it with --sql, paste');
      console.log('  that query into the SQL Editor, save the JSON reply and pass it back');
      console.log('  with --answers <file>.');
      process.exit(2);
    }
    try { rows = await query(sql, token, ref); }
    catch (e) {
      console.log('MIGRATION STATUS: UNVERIFIED - ' + e.message);
      console.log('  No status is reported when the probe did not run.');
      process.exit(2);
    }
  }

  const A = indexAnswers(rows);
  const V = P.map(p => verdict(p, A));
  if (argv.includes('--json')) { console.log(JSON.stringify(V, null, 1)); process.exit(0); }
  console.log(report(V, { verbose: argv.includes('--all') }));
  process.exit(0);
}

module.exports = { files, stripFunctionBodies, stripComments, stripLiterals, readLiteral,
                   flat, bodyLines, functionDefs,
                   evidenceFor, commentOwnership, lastOwner, dropOwnership,
                   lastWordAfter, plan, probeSql,
                   indexAnswers, judge, verdict, report };
if (require.main === module) main();
