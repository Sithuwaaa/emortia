/* migration-status.test.js - everything in migration-status.js that can be
   checked without the database.

     node tools/_lib/migration-status.test.js

   The probe itself needs credentials, so CI cannot run it. What CI CAN
   run is the half that was wrong at every step: how a migration's
   evidence is read out of its own file, and how an answer is turned into
   a verdict. Every assertion below is a mistake this code actually made
   against the live schema, kept so it cannot be made again.

   The direction that matters is one-way. A checker that says "not
   applied" about something that is applied wastes a paste. A checker
   that says "applied" about something that is not, or that says
   "applied" when it never asked, is the thing this whole file exists to
   prevent - so those cases are asserted hardest. */

const fs = require('fs');
const path = require('path');
const S = require('./migration-status.js');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

const SQLDIR = path.join(__dirname, '..', '..', 'supabase');
const NL = String.fromCharCode(10);

/* Evidence from one made-up file: its own function definitions, no
   earlier owners and no later drops. */
const ev1 = sql => S.evidenceFor('999_test.sql', sql,
  S.functionDefs([{ file: '999_test.sql', sql: sql }]), new Map(), new Map());
const kinds = (e, k) => e.filter(x => x.kind === k);

/* ===================================================================
   1. READING A FILE
   =================================================================== */

console.log('--- what a migration says it does ---');

{
  /* 037:50 and 039:70 both explain, in a comment, that "create or
     replace view" accepts new columns. The first version of the scanner
     read those two sentences as DDL and went looking for views called
     "will" and "accepts". */
  const sql = [
    '-- create or replace view will accept new columns, so this is safe',
    'create table if not exists real_one (id int);'
  ].join(NL);
  is('prose about DDL is not DDL',
     kinds(ev1(sql), 'table').map(e => e.rel), ['real_one']);
}

{
  /* ...but a -- inside a string literal is not a comment. */
  const sql = "create table if not exists t (id int);" + NL
            + "insert into t values ('-- create table fake (x int);');";
  is('a double dash inside a literal does not blank the rest of the line',
     kinds(ev1(sql), 'table').map(e => e.rel), ['t']);
}

{
  const sql = '/* create table outer_fake (/* create table inner_fake (x int); */ y int); */'
            + NL + 'create table if not exists kept (id int);';
  is('nested block comments close at the right place',
     kinds(ev1(sql), 'table').map(e => e.rel), ['kept']);
}

{
  /* A function body that mentions create table is describing what it
     does at call time, not what the migration leaves behind. */
  const sql = [
    'create or replace function f() returns void',
    'language plpgsql as $$',
    'begin',
    '  create table if not exists made_at_runtime (id int);',
    'end $$;',
    'create table if not exists made_by_the_migration (id int);'
  ].join(NL);
  is('a table created inside a function body is not the migration\u2019s own',
     kinds(ev1(sql), 'table').map(e => e.rel), ['made_by_the_migration']);
  is('the function itself is still evidence',
     kinds(ev1(sql), 'function').map(e => e.name), ['f']);
}

{
  /* An anonymous do $$ block DOES execute, so its contents count. */
  const sql = ['do $$ begin', '  create table if not exists from_a_do_block (id int);',
               'end $$;'].join(NL);
  is('a do block is not a function body',
     kinds(ev1(sql), 'table').map(e => e.rel), ['from_a_do_block']);
}

{
  /* 041 and others put 27 policies on storage.objects. Capturing
     "storage" as the table name sent the probe looking in the public
     schema, where it found nothing, and reported them all missing. */
  const sql = 'create policy "p_one" on storage.objects for select using (is_owner());';
  const p = kinds(ev1(sql), 'policy')[0];
  is('a policy on another schema keeps that schema',
     [p.sch, p.rel, p.name, p.calls], ['storage', 'objects', 'p_one', ['is_owner']]);
}

{
  /* using ( and with check ( look exactly like a function call. */
  const sql = 'create policy "p" on t for update using (is_owner())'
            + NL + '  with check (is_owner() and may_read(\'x\'));';
  is('grammar words are not read as function calls',
     kinds(ev1(sql), 'policy')[0].calls, ['is_owner', 'may_read']);
}

{
  /* 006 puts a trigger on auth.users, and the timing clause pushes the
     table onto the next line. */
  const sql = ['create trigger t_one', '  after insert on auth.users',
               '  for each row execute function f();'].join(NL);
  const g = kinds(ev1(sql), 'trigger')[0];
  is('a trigger\u2019s table is found past the timing clause',
     [g.sch, g.rel, g.name], ['auth', 'users', 't_one']);
}

{
  /* 043 updates wh24_tickets with the set on the following line. */
  const sql = 'update public.wh24_tickets t' + NL + '   set gins = 1 where id = 2;';
  is('an update whose set is on another line is seen',
     kinds(ev1(sql), 'data').map(e => e.rel), ['wh24_tickets']);
  is('a delete is seen too',
     kinds(ev1('delete from some_table where id = 1;'), 'data').map(e => e.rel),
     ['some_table']);
}

/* ===================================================================
   2. MARKERS - the 086 lesson
   =================================================================== */

console.log(NL + '--- choosing the lines that prove which version is live ---');

{
  /* Every candidate marker must be absent from EVERY earlier version of
     its own function. Carrying several is what makes 086 survivable:
     086 rewrites bodies in place, so one unlucky candidate can be gone
     from the live body while the function is perfectly up to date. */
  const files = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  const defs = S.functionDefs();
  let checked = 0, leaked = 0, thin = 0;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(SQLDIR, f), 'utf8');
    const e = S.evidenceFor(f, sql, defs, S.commentOwnership(), S.dropOwnership());
    for (const item of kinds(e, 'function')) {
      if (!item.want || !item.want.length) continue;
      const v = (defs.get(item.name) || []);
      const mine = v.findIndex(d => d.file === f);
      if (mine < 1) continue;            /* no earlier version to leak into */
      checked++;
      if (item.want.length < 2) thin++;
      for (const mk of item.want) {
        for (let i = 0; i < mine; i++) {
          const earlier = S.flat(v[i].body);
          if (earlier.includes(S.flat(mk))) leaked++;
        }
      }
    }
  }
  is('there are redefinitions to check', checked >= 30, true);
  is('no marker appears in an earlier version of its own function', leaked, 0);
  is('most redefinitions carry more than one marker', thin < checked / 2, true);
}

{
  /* The header lines are the same in every version, and prosrc does not
     even contain them. attend_names - language sql, body only - could
     never have matched while they were in the candidate list. */
  const sql = ['create or replace function g() returns text',
               'language sql stable security definer',
               'set search_path = public as $$',
               '  select coalesce(nullif(display_name, 1), username) from profiles p;',
               '$$;'].join(NL);
  is('header lines are not offered as markers',
     kinds(ev1(sql), 'function')[0].want,
     ['select coalesce(nullif(display_name, 1), username) from profiles p;']);
}

/* ===================================================================
   3. SUPERSESSION - applied, then replaced, is still applied
   =================================================================== */

console.log(NL + '--- what a later migration did to it ---');

{
  const drops = S.dropOwnership();
  /* 015 adds profiles_role_shape; 021 drops it and never puts it back.
     Reporting 015 as unapplied for that is wrong - it ran, and then
     something after it took the constraint away. */
  is('a constraint a later file dropped is owned by the drop',
     S.lastWordAfter(drops, 'constraint', 'profiles_role_shape', '015_roles_and_tiers.sql'),
     { file: '021_admin_scope.sql', act: 'drop' });

  /* 036 creates wh24_m_insert with may_read; 040 drops it and creates it
     again with is_owner. The policy exists - with 040's predicate. */
  is('a policy a later file recreated is owned by the recreate',
     S.lastWordAfter(drops, 'policy', 'wh24_m_insert', '036_wh24.sql'),
     { file: '040_wh24_read_only.sql', act: 'add' });

  /* 059 folds four lookup tables into one and drops them. */
  is('a table a later file dropped is owned by the drop',
     S.lastWordAfter(drops, 'table', 'wh_projects', '048_tooway_warehouse.sql'),
     { file: '059_warehouse_one_lookup.sql', act: 'drop' });

  is('a file nothing touched afterwards owns its own object',
     S.lastWordAfter(drops, 'table', 'wh_lookups', '059_warehouse_one_lookup.sql'), null);
}

{
  const P = S.plan();
  const f036 = P.find(p => p.file.startsWith('036'));
  const m = f036.evidence.find(e => e.kind === 'policy' && e.name === 'wh24_m_insert');
  is('036 knows its wh24_marks policies were rewritten by 040',
     [m.superseded, m.wasDropped], ['040_wh24_read_only.sql', false]);
  is('a rewritten policy reads as superseded, not as a wrong predicate',
     S.judge(m, 'is_owner()').v, 'superseded');

  const f015 = P.find(p => p.file.startsWith('015'));
  const k = f015.evidence.find(e => e.kind === 'constraint' && e.name === 'profiles_role_shape');
  is('a dropped constraint reads as superseded when absent',
     S.judge(k, '').v, 'superseded');
}

/* ===================================================================
   4. THE VERDICT
   =================================================================== */

console.log(NL + '--- turning answers into a word ---');

const plain = (kind, extra) => Object.assign({ kind: kind, rel: 't', name: 'n' }, extra || {});

is('a column that is there is yes', S.judge(plain('column'), 'yes').v, 'yes');
is('a column that is not there is no', S.judge(plain('column'), '').v, 'no');
is('a table of the wrong relkind is no',
   S.judge(plain('table', { relkind: 'r' }), 'v').v, 'no');
is('a view asked for as a view is yes',
   S.judge(plain('table', { relkind: 'v' }), 'v').v, 'yes');
is('a function whose markers are all absent is old, not missing',
   S.judge(plain('function', { name: 'f', want: ['x'] }), 'old').v, 'no');
is('a function with no usable marker cannot be judged',
   S.judge(plain('function', { name: 'f', want: [] }), 'exists').v, 'unprovable');
is('a comment that says something else is a mismatch, not an absence',
   S.judge(plain('comment-col', { want: 'hello' }), 'other').say.includes('says something else'),
   true);
is('rows written into a table prove nothing either way',
   S.judge(plain('data'), undefined).v, 'unprovable');

{
  /* The one that nearly got through: a hand-assembled answer set with a
     row missing said a live function "is not in the database at all". */
  const r = S.judge(plain('function', { name: 'wh_inbound', want: ['x'] }), undefined);
  is('an answer that never came back is not an absence', r.v, 'unanswered');
  is('and it says so plainly', r.say.includes('NO ANSWER'), true);
}

const mk = (file, ev) => ({ file: file, evidence: ev });
const ans = rows => S.indexAnswers(rows);

{
  const p = mk('900_x.sql', [plain('column', { rel: 'a', name: 'b' })]);
  is('one yes and nothing else is applied',
     S.verdict(p, ans([{ file: '900', kind: 'c', rel: 'a', nm: 'b', got: 'yes' }])).state,
     'applied');
  is('one no and nothing else is NOT APPLIED',
     S.verdict(p, ans([{ file: '900', kind: 'c', rel: 'a', nm: 'b', got: '' }])).state,
     'NOT APPLIED');
  is('no answer at all is unverifiable, never applied',
     S.verdict(p, ans([])).state, 'unverifiable');
}

{
  /* 044 is real: the column is there and its comment is not. Neither
     "applied" nor "not applied" would have sent anyone to the right
     place. */
  const p = mk('900_x.sql', [
    plain('column', { rel: 'a', name: 'b' }),
    plain('comment-col', { rel: 'a', name: 'b', want: 'something' })
  ]);
  is('some of it in and some of it out is PARTLY APPLIED',
     S.verdict(p, ans([
       { file: '900', kind: 'c', rel: 'a', nm: 'b', got: 'yes' },
       { file: '900', kind: 'm', rel: 'a', nm: 'b', got: '' }
     ])).state, 'PARTLY APPLIED');
}

{
  const p = mk('900_x.sql', [
    plain('column', { rel: 'a', name: 'b' }),
    plain('column', { rel: 'a', name: 'c' })
  ]);
  is('a gap beside a yes still cannot be called applied',
     S.verdict(p, ans([{ file: '900', kind: 'c', rel: 'a', nm: 'b', got: 'yes' }])).state,
     'unverifiable');
}

{
  const p = mk('900_x.sql', [plain('data', { rel: 'a' })]);
  is('a migration that only writes rows is unverifiable',
     S.verdict(p, ans([])).state, 'unverifiable');
}

/* ===================================================================
   5. THE QUESTION IT ASKS
   =================================================================== */

console.log(NL + '--- the query it hands to the SQL Editor ---');

{
  const P = S.plan();
  const sql = S.probeSql(P);

  /* A raw control character in the query text is invisible, which means
     it cannot be read, checked or retyped by the person pasting it. */
  is('the query holds no raw control characters',
     /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(sql), false);
  is('it separates several markers with a visible chr(1)',
     sql.includes("|| chr(1) ||"), true);

  /* Overloads: track_signin exists twice, and a limit 1 over pg_proc
     picked the four-argument body and called 026 stale. */
  is('the function arm looks at every overload',
     /not exists \(select 1 from pg_proc[\s\S]{0,200}?then ''/.test(sql), true);
  is('the function arm does not stop at the first row',
     / and p.proname = w.nm limit 1\), ''\)/.test(sql), false);

  /* CRLF: prosrc comes back with chr(13) in it because the SQL Editor
     converts on paste, while the files are LF. */
  is('every text comparison strips chr(13) first',
     sql.split('position(').length - 1 > 0
       && sql.split('position(').slice(1).every(s => s.slice(0, 60).includes('chr(13)')),
     true);

  const rows = sql.split(NL).filter(l => /^ {2}\('\d\d\d', '/.test(l));
  const want = P.reduce((a, p) => a + p.evidence.filter(e => e.kind !== 'data').length, 0);
  is('one row per probeable evidence item, and no more', rows.length, want);
  is('rows that only write data are left out of the question',
     P.reduce((a, p) => a + p.evidence.filter(e => e.kind === 'data').length, 0) > 0, true);
}

/* ===================================================================
   6. THE REPO AS IT STANDS
   =================================================================== */

console.log(NL + '--- against the migrations actually in the repo ---');

{
  const P = S.plan();
  is('every supabase/NNN_*.sql file is accounted for',
     P.length, fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f)).length);
  is('no migration file is left with nothing to look for',
     P.filter(p => !p.evidence.length).map(p => p.file), []);
  is('there is a useful amount of evidence',
     P.reduce((a, p) => a + p.evidence.length, 0) >= 500, true);

  /* Only four migrations in the repo are pure data, and a report that
     quietly turned one of those into "applied" would be inventing a
     fact. Named, so that changing it is a decision. */
  const dataOnly = P.filter(p => p.evidence.every(e => e.kind === 'data'))
    .map(p => p.file.slice(0, 3));
  is('the data-only migrations are the ones we think they are',
     dataOnly, ['029', '043', '077', '080']);
}

console.log(NL + pass + ' passed, ' + fail + ' failed' + NL);
process.exit(fail ? 1 : 0);
