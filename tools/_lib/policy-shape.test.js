/* policy-shape.test.js - a write policy that can be entered but not checked.

     node tools/_lib/policy-shape.test.js

   WHAT THIS CATCHES. A row-level security policy has two halves and they do
   different jobs:

     using      which existing rows the caller may see, change or delete
     with check which rows the caller may leave behind, after an insert or an
                update

   Write them both and a non-owner can neither reach an existing row nor put a
   new one there. Write "for all using (is_owner())" and leave the second half
   out, and the table looks guarded while a plain INSERT walks straight in:
   there is no existing row for `using` to refuse, so nothing refuses it. The
   same policy also lets an UPDATE move a row it could reach into a shape it
   could not have created.

   Postgres does not warn about this. It is a correct policy that answers a
   question nobody asked.

   WHAT THIS FILE CANNOT DO, and it is most of the subject. It reads the SHAPE
   of a policy out of the migration files. It cannot read what the policy
   DEPENDS ON, and that is usually where the strength actually lives:

     - profiles_update is correctly shaped - using and with check, both
       ((id = auth.uid()) OR is_owner()) - and on its own it would let any
       signed-in account rewrite its own role to 'owner' and become the owner
       everywhere. What stops that is profiles_role_guard, a BEFORE UPDATE
       trigger that silently puts the old role back. This file cannot see that
       trigger, and would say nothing if somebody dropped it.
     - is_owner() is the whole of what most of these policies mean. This file
       does not know what it reads or whether it is SECURITY DEFINER.
     - a policy that exists in the database but in no migration file is
       invisible here, and so is a file that was never run.

   So a green run here means one specific thing: no migration in this
   repository ships a write policy with a hole of that one shape. It does not
   mean the tables are safe. The live probe in supabase/probes/ is what
   exercises an actual refusal against an actual database, and it is run by
   hand before any migration that touches policies. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.join(ROOT, 'supabase');

let pass = 0, fail = 0;
function is(what, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('ok   ' + what); }
  else { fail++; console.log('FAIL ' + what + '\n  got  ' + a + '\n  want ' + b); }
}

/* ------------------------------------------------------- reading them out */

/* A policy statement runs to the first semicolon at paren depth 0. Some of
   these are written inside execute $p$ ... $p$ blocks, which changes nothing
   here: the text is the same and the quoting falls outside the statement. */
function policies(sql) {
  const out = [];
  const re = /create\s+policy\s+/gi;
  let m;
  while ((m = re.exec(sql))) {
    let i = m.index, depth = 0, end = -1;
    for (let j = m.index; j < sql.length; j++) {
      const ch = sql[j];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ';' && depth <= 0) { end = j; break; }
    }
    if (end < 0) end = sql.length;
    out.push(sql.slice(i, end));
    re.lastIndex = end;
  }
  return out;
}

function nameOf(stmt) {
  const m = stmt.match(/create\s+policy\s+(?:"([^"]+)"|([A-Za-z0-9_]+))/i);
  return m ? (m[1] || m[2]) : '(unnamed)';
}
function tableOf(stmt) {
  const m = stmt.match(/\bon\s+(?:public\.)?(?:"([^"]+)"|([A-Za-z0-9_]+))/i);
  return m ? (m[1] || m[2]) : '(unknown)';
}
/* no "for" clause at all means FOR ALL - the Postgres default, and the one
   that most needs both halves */
function cmdOf(stmt) {
  const m = stmt.match(/\bfor\s+(all|select|insert|update|delete)\b/i);
  return m ? m[1].toLowerCase() : 'all';
}
const hasUsing = s => /\busing\s*\(/i.test(s);
const hasCheck = s => /\bwith\s+check\s*\(/i.test(s);

const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort();
const all = [];
for (const f of files) {
  const sql = fs.readFileSync(path.join(DIR, f), 'utf8');
  for (const stmt of policies(sql)) {
    all.push({ file: f, name: nameOf(stmt), table: tableOf(stmt), cmd: cmdOf(stmt), stmt });
  }
}

is('there are policies to check at all', all.length > 0, true);
console.log('     ' + all.length + ' policies across ' +
  new Set(all.map(p => p.file)).size + ' migration files');

/* ------------------------------------------------------------- the checks */

const where = p => p.file + ' · ' + p.table + ' · ' + p.name;

/* ALL and UPDATE can both reach an existing row AND leave a new shape behind,
   so they need both halves. An INSERT policy has no existing row to reach and
   takes with check alone; Postgres rejects `using` on one. */
const bothNeeded = all.filter(p => p.cmd === 'all' || p.cmd === 'update');
const halfOpen = bothNeeded.filter(p => hasUsing(p.stmt) && !hasCheck(p.stmt)).map(where);
is('no FOR ALL or FOR UPDATE policy has using without with check', halfOpen, []);

/* the mirror of it: a write policy with neither half is open to everyone */
const naked = bothNeeded.filter(p => !hasUsing(p.stmt) && !hasCheck(p.stmt)).map(where);
is('no FOR ALL or FOR UPDATE policy is written with neither half', naked, []);

const inserts = all.filter(p => p.cmd === 'insert');
const uncheckedInserts = inserts.filter(p => !hasCheck(p.stmt)).map(where);
is('every FOR INSERT policy says with check', uncheckedInserts, []);

/* and the one this whole review was about, named rather than left to the
   general rule, so that a change to it fails loudly and by name */
const locks = all.filter(p => p.table === 'feature_locks' && p.cmd !== 'select');
is('feature_locks still has a write policy in the migrations', locks.length > 0, true);
is('every feature_locks write policy carries both halves',
  locks.filter(p => !(hasUsing(p.stmt) && hasCheck(p.stmt))).map(where), []);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
