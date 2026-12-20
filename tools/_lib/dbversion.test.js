/* dbversion.test.js - one cache key for db.js, across every page that loads it.

     node tools/_lib/dbversion.test.js            check
     node tools/_lib/dbversion.test.js --write    bump the version everywhere
     node tools/_lib/dbversion.test.js --write 16 set it to 16 everywhere

   WHY THIS EXISTS. db.js is one file. A ?v= on the end of its src selects
   nothing on static hosting - it is a cache key, and nothing more. Three
   keys were measured against the live site, ?v=14, ?v=15 and a random one
   that had never existed, and all three returned byte-identical content.
   What a stale key does is let a browser keep an OLD db.js while the repo
   has a new one, and it does that per page, so the pages drift apart: by
   the time this was written, 20 pages asked for v=14, one for v=15 and one
   for v=16, which is three different cached copies of one file in the wild.

   WHAT IT GUARDS. Change tools/_lib/db.js and leave the pages alone, and
   this fails. That is the whole point: the fingerprint below is of db.js
   itself, so the only way to make the suite green again is to move every
   page's key together. It also fails if the pages disagree with each
   other, which is the drift that prompted it.

   THE PAGE LIST IS NOT WRITTEN DOWN. It is scanned out of the HTML every
   run. A hard-coded array is the next thing to go stale - a new tool would
   simply not be in it, and would escape the check in silence. The scan is
   also why this covers 22 pages and not the 19 under tools/: index.html,
   Emortia.html and attendance/index.html load db.js too.

   WHAT IS LEFT OUT, AND WHY IT IS A RULE RATHER THAN A LIST. Generated
   __fixture.html files load db.js with no key at all. They are written by
   mkfixture.js and nobody's browser caches them, so a key there would be
   noise that the generator would overwrite anyway. Anything else carrying
   an unversioned tag is a finding, not an exemption. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const DBJS = path.join(__dirname, 'db.js');
const DATA = path.join(__dirname, 'dbversion.data.js');

let pass = 0, fail = 0;
const is = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fail++; console.log('FAIL ' + label + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- the scan -------------------------------------------------------
   Every .html in the checkout, minus dot-directories (.work holds old
   copies of pages and is not even tracked) and node_modules. */
function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

/* A <script src="…/_lib/db.js"> or "…/_lib/db.js?v=N". Only a script tag
   counts: two pages mention the path in a comment, and a comment is not a
   request. */
const TAG = /<script\b[^>]*\bsrc\s*=\s*"([^"]*_lib\/db\.js(?:\?v=(\d+))?)"/g;

function scan() {
  const live = [], unkeyed = [];
  for (const file of walk(ROOT, []).sort()) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    const src = fs.readFileSync(file, 'utf8');
    TAG.lastIndex = 0;
    let m;
    while ((m = TAG.exec(src))) {
      if (m[2] === undefined) { if (!/__fixture\.html$/.test(rel)) unkeyed.push(rel); }
      else live.push({ page: rel, v: Number(m[2]), tag: m[1] });
    }
  }
  return { live, unkeyed };
}

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const dbHash = sha(fs.readFileSync(DBJS, 'utf8').replace(/\r/g, ''));
const { live, unkeyed } = scan();

/* ---- --write --------------------------------------------------------
   Bumps every page past the highest key in use and records what db.js
   looked like when it happened. Doing the rewrite here is deliberate:
   22 pages is enough hand-editing that somebody would do 21 of them.

   A number after --write sets that version instead of stepping past the
   highest. That is how the pages were first brought together: the newest
   db.js was already shipping as v=16 on one page, so 16 was the key that
   matched the file, and stepping to 17 would have expired a cache entry
   that was already correct. */
if (process.argv.includes('--write')) {
  const given = process.argv[process.argv.indexOf('--write') + 1];
  const next = /^\d+$/.test(given || '') ? Number(given)
                                         : Math.max(0, ...live.map(p => p.v)) + 1;
  const touched = new Set();
  for (const p of live) {
    const file = path.join(ROOT, p.page);
    const before = fs.readFileSync(file, 'utf8');
    const after = before.split(p.tag).join(p.tag.replace(/\?v=\d+$/, '?v=' + next));
    if (after !== before) { fs.writeFileSync(file, after); touched.add(p.page); }
  }
  fs.writeFileSync(DATA,
    '/* GENERATED by dbversion.test.js - do not edit by hand.\n' +
    '   Run: node tools/_lib/dbversion.test.js --write\n' +
    '   version: the ?v= every page must carry on its db.js script tag.\n' +
    '   db: sha256 of tools/_lib/db.js, newlines normalised, as it stood when\n' +
    '   that version was set. db.js changing without the version changing is\n' +
    '   the failure this pair exists to cause. */\n' +
    '(function (root, factory) {\n' +
    "  if (typeof module === 'object' && module.exports) module.exports = factory();\n" +
    '  else root.DBVERSION = factory();\n' +
    "}(typeof self !== 'undefined' ? self : this, function () {\n" +
    '  return ' + JSON.stringify({ version: next, db: dbHash }, null, 2).split('\n').join('\n  ') + ';\n' +
    '}));\n');
  console.log('db.js is now v=' + next + ' on ' + touched.size + ' page(s); fingerprint recorded.');
  process.exit(0);
}

/* ---- the checks ------------------------------------------------------ */
console.log('--- one cache key for db.js ---');

/* A scan that finds nothing must fail, not pass quietly. Every check below
   is over a list, and an empty list makes them all vacuously true. */
is('the scan found pages loading db.js', live.length > 0, true);
console.log('  pages found: ' + live.length +
            '  (' + live.filter(p => p.page.startsWith('tools/')).length + ' under tools/, ' +
            live.filter(p => !p.page.startsWith('tools/')).map(p => p.page).join(', ') + ')');

is('no page loads db.js without a cache key', unkeyed, []);

const versions = [...new Set(live.map(p => p.v))].sort((a, b) => a - b);
if (versions.length > 1) {
  const by = {};
  for (const p of live) (by[p.v] = by[p.v] || []).push(p.page);
  for (const v of versions) console.log('  v=' + v + ': ' + by[v].join(', '));
}
is('every page asks for the same version', versions.length, 1);

let DATA_OK = true;
let rec = null;
try { rec = require(DATA); } catch (e) { DATA_OK = false; }
is('the fingerprint file is there', DATA_OK, true);

if (DATA_OK) {
  is('the pages carry the recorded version', versions[0], rec.version);

  /* THE ONE THAT CATCHES A FORGOTTEN BUMP. If db.js has been edited since
     the version was last set, this is the only check that notices. */
  if (dbHash !== rec.db)
    console.log('  db.js has changed since v=' + rec.version + ' was set.\n' +
                '  Bump every page together: node tools/_lib/dbversion.test.js --write');
  is('db.js is the file that version was set for', dbHash, rec.db);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
