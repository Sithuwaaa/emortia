/* owner-branch.test.js - which of the two things makes somebody the owner.

   There are two, and they are not peers. access.js ownerBy() says which:

     'role'  profiles.role came back 'owner'. is_owner() in the database
             agrees, so the writes go through as well as the drawing.
     'list'  only the local ACCESS_OWNERS list matched. The database has
             never heard of that list - it cannot, it is a browser global -
             so owner mode is provisional and every write still meets RLS.
     null    not the owner.

   WHY THIS FILE EXISTS. The Owner page tells the user which branch lit
   owner mode, in those terms, so that nobody reads an unlocked interface
   as an entitlement. That message is only true while ownerBy() keeps
   telling them apart, and the 'list' branch is the one nobody would notice
   breaking: it fires when the server has NOT answered, which on a healthy
   day is never. A silent collapse of 'list' into 'role' would leave the
   page claiming server confirmation it does not have.

   WHAT IT CANNOT CHECK. The same limit as policy-shape.test.js, one level
   up: this reads what the BROWSER decides, and the browser decides nothing
   that matters. Owner status is enforced by is_owner() inside the write
   policies, and a faked session unlocks the interface while every write is
   still refused. Nothing here proves the database refuses anything - that
   is supabase/probes/rls-probe.sql, run by hand with its control.

   THE ROLL-CALL, so the next sweep does not re-derive it. Every owner gate
   on the site was enumerated on 25 December. All but three end in a write
   the policies check, and no table in `public` has RLS off or a write
   policy of `true`, so a faked owner flag cannot become a write the
   database would refuse. The three that never reach it at all:

     index.html "Write the lyrics" / "Edit words"
       saveWords() writes localStorage['emortia_words_<slug>']. BENIGN -
       it changes the lyrics in that one browser and nowhere else.

     index.html the sync panel, #sync
       saveDraft() writes localStorage['emortia_lrc_<slug>'], plus Copy and
       Download .lrc. BENIGN - the export carries the public .lrc the page
       already fetched plus the user's own typing, nothing RLS protects,
       and the panel says itself that the file is pasted into the repo by
       hand afterwards.

     tools/_lib/db.js trackVisit() / trackSignIn()
       Inverted: the owner check SUPPRESSES a write, and track_visit refuses
       the owner's rows server-side anyway. BENIGN - a faked owner omits
       their own visit from the analytics, which costs them only data about
       themselves.

   And one file that the first sweep MISSED, because its gates are spelled
   isOwner() rather than IS_OWNER and the search pattern differed between
   the .html files and the .js files:

     tools/esn/index.html - seven references, six of them canEdit /
       editableFor paths that reach the database. The seventh, line 347,
       appends the RAW error text of the viewer's own failed request beside
       the friendly message. BENIGN - self-caused and self-scoped: it is
       their request that failed and their browser that shows it.

   Search for BOTH spellings next time.

   HOW IT RUNS. ownerBy() lives inside access.js's IIFE, which does a great
   deal of DOM work at load that no test wants. So the function is lifted
   out of the source by name and run in a vm against a stubbed session().
   That is deliberate: it executes the REAL source text, so changing the
   logic changes the result here, and changing its shape so the lift fails
   is itself a failure rather than a silent pass.

   No browser and no network. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'tools/_lib/access.js'), 'utf8');
const CFG = fs.readFileSync(path.join(ROOT, 'tools/_lib/access-config.js'), 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- lift a named function out of the source, braces balanced ---- */
function lift(name) {
  const head = SRC.indexOf('function ' + name + '(');
  if (head < 0) throw new Error('access.js no longer declares ' + name +
    ' - the lift failed, which is a failure and not a pass');
  let i = SRC.indexOf('{', head), depth = 0;
  for (let j = i; j < SRC.length; j++) {
    if (SRC[j] === '{') depth++;
    else if (SRC[j] === '}') { depth--; if (!depth) return SRC.slice(head, j + 1); }
  }
  throw new Error(name + ' has no balanced body in access.js');
}

/* A list of this shape and not the real one: the mechanism is what is under
   test, not today's membership. The membership is checked separately below. */
const LIST = ['testowner', 'testowner@example.invalid'];

function ownerByWith(sess, list) {
  const ctx = {
    window: { ACCESS_OWNERS: list || LIST },
    session: function () { return sess; },
    String: String, JSON: JSON
  };
  vm.createContext(ctx);
  vm.runInContext(lift('owners') + '\n' + lift('ownerBy') + '\nownerBy();', ctx);
  return vm.runInContext('ownerBy()', ctx);
}

/* ---- the three returns, on real values out of the real function ---- */
is("the server said owner -> 'role'",
  ownerByWith({ user: 'someone', email: 'someone@example.invalid', role: 'owner' }), 'role');

is("no server role, but the name is on the local list -> 'list'",
  ownerByWith({ user: 'testowner', email: 'other@example.invalid', role: null }), 'list');

is("no server role, but the ADDRESS is on the local list -> 'list'",
  ownerByWith({ user: 'somebodyelse', email: 'testowner@example.invalid', role: null }), 'list');

is('signed in, no role, not on the list -> null',
  ownerByWith({ user: 'nobody', email: 'nobody@example.invalid', role: null }), null);

is('a staff role is not an owner role -> null',
  ownerByWith({ user: 'nobody', email: 'nobody@example.invalid', role: 'staff' }), null);

is('no session at all -> null', ownerByWith(null), null);

/* Case and padding: the same person signs up as "Sithuwaaa" or as their
   inbox and is the owner either way. TWO lowercasings do that, in two
   different functions, and one assertion only reaches one of them - which
   is how the first draft of this file passed while owners() had its
   .toLowerCase() stripped out. Both directions, separately:

     the SESSION side, lowercased in ownerBy()  - mixed-case user, plain list
     the LIST side,    lowercased in owners()   - plain user, mixed-case list

   The list in access-config.js is lower case today, so the second one is
   dormant. It is asserted anyway: the day somebody adds "Sithuwaaa" to that
   file with a capital S, it is the only thing that makes it work. */
is("mixed case and whitespace in the SESSION still reach the list -> 'list'",
  ownerByWith({ user: '  TestOwner ', email: '', role: null }), 'list');

is("a mixed-case entry in the LIST is still matched -> 'list'",
  ownerByWith({ user: 'testowner', email: '', role: null },
    [' TestOwner ', 'Other@Example.invalid']), 'list');

is('and a mixed-case list entry matches on the address too',
  ownerByWith({ user: 'nobody', email: 'other@example.invalid', role: null },
    [' TestOwner ', 'Other@Example.invalid']), 'list');

/* 'role' must win when BOTH would match, or the page would call a confirmed
   owner provisional - the failure this file was written to catch. */
is("server role wins over a list match -> 'role'",
  ownerByWith({ user: 'testowner', email: 'testowner@example.invalid', role: 'owner' }), 'role');

/* ---- the two cannot drift apart ---- */
is('isOwner() is derived from ownerBy() and holds no second copy of the rule',
  /function isOwner\(\)\s*\{\s*return ownerBy\(\) !== null;\s*\}/.test(SRC), true);

/* ---- the fallback is not quietly dead ---- */
is('access-config.js still defines ACCESS_OWNERS as a non-empty list',
  /window\.ACCESS_OWNERS\s*=\s*\[\s*'[^']/.test(CFG), true);

/* ---- the page still says which branch, in both states ---- */
{
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  is('the Owner page asks which branch lit owner mode',
    /a\.ownerBy\(\)\) === 'role'/.test(page), true);
  is('it names the confirmed state as the server confirming it',
    /Confirmed by the server: your account carries the owner role\./.test(page), true);
  is('and the fallback state as provisional, not as an entitlement',
    /provisional and the database decides every write/.test(page), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
