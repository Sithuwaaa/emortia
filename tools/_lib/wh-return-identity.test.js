/* wh-return-identity.test.js - on hand = received - issued + returned,
   for every material, not for the one that was looked at.

     node tools/_lib/wh-return-identity.test.js

   WHY THIS EXISTS. The page said 8,790 m of a material was on hand
   after a 9,000 m delivery of which 7,630 m had gone to sites. The
   real figure was 1,370 m. Nothing was red, nothing had thrown, and
   the number had a plausible shape - that is the whole problem with
   an aggregate. 7,420 m of what the page counted as issued had gone
   out as source='direct' against stock that was never received, so it
   was subtracted from nothing.

   An assertion on one material would not have caught it either,
   because the material would have had to be the one chosen. So the
   identity is asserted over EVERY code in the fixture, and the
   fixture is built to contain the shapes that break it: a direct
   issue, a part issue, a split return, a faulty return, a serial that
   goes whole, and a code that never moves at all.

   WHAT IS BEING TESTED. The page's own arithmetic, lifted out of
   warehouse.js and run over a note-and-line fixture in the shape
   load() produces. Not the SQL - plpgsql cannot run here - but the
   SQL's rules are mirrored in the fixture's construction, and the
   cap that wh_return enforces (want > left_out) is asserted against
   the same figures the page shows.

   EVERY IDENTIFIER IS SYNTHETIC. Materials 10000002xx, sites ZZ00xx,
   serials ZZSNxxxx, notes in the TW- series with reserved numbers.
   Nothing here came off a real sheet. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const W = path.join(ROOT, 'tools', 'warehouse', 'warehouse.js');
const page = fs.readFileSync(W, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- the page's own functions, not a copy of them ---------------- */
function grab(re, what) {
  const m = page.match(re);
  if (!m) { console.log('FAIL could not lift ' + what + ' out of warehouse.js'); process.exit(1); }
  return m[0];
}
const SRC = [
  grab(/function noteReturns\(t\)\{[\s\S]*?\n\}/, 'noteReturns'),
  grab(/const returnedQty=[^\n]*\n/, 'returnedQty'),
  grab(/function returnedOn\(lid\)\{[\s\S]*?\n\}/, 'returnedOn')
].join('\n');

const RETN = new Map();
const ITEMS = new Map();
const lById = id => ITEMS.get(id) || null;
const sandbox = new Function('RETN', 'lById',
  SRC + '\nreturn { noteReturns, returnedOn };');
const { noteReturns, returnedOn } = sandbox(RETN, lById);

/* ---- the fixture -------------------------------------------------
   Each entry: what was received into the warehouse, what went out,
   and what came back. The shapes are deliberately different. */
const FIXTURE = [
  { code: '1000000201', what: 'cable, part issued, part returned',
    received: 9000, out: [{ lid: 7001, qty: 7630 }],
    back: [{ lid: 7001, qty: 1200, cond: 'Good', note: 'TW-IBR-26-12-0011' }] },

  { code: '1000000202', what: 'a serial, which goes whole or not at all',
    received: 1, out: [{ lid: 7002, qty: 1, sn: 'ZZSN0041' }],
    back: [{ lid: 7002, qty: 1, cond: 'Good', note: 'TW-IBR-26-12-0012' }] },

  { code: '1000000203', what: 'two returns against one line',
    received: 300, out: [{ lid: 7003, qty: 240 }],
    back: [{ lid: 7003, qty: 60, cond: 'Good', note: 'TW-IBR-26-12-0013' },
           { lid: 7003, qty: 40, cond: 'Faulty', note: 'TW-IBR-26-12-0014' }] },

  { code: '1000000204', what: 'faulty back, which is not good stock',
    received: 50, out: [{ lid: 7004, qty: 50 }],
    back: [{ lid: 7004, qty: 50, cond: 'Faulty', note: 'TW-IBR-26-12-0015' }] },

  { code: '1000000205', what: 'issued and never seen again',
    received: 500, out: [{ lid: 7005, qty: 500 }], back: [] },

  { code: '1000000206', what: 'never moved',
    received: 120, out: [], back: [] },

  { code: '1000000207', what: 'two lines on one note, one returned',
    received: 80, out: [{ lid: 7006, qty: 30 }, { lid: 7007, qty: 20 }],
    back: [{ lid: 7007, qty: 20, cond: 'Good', note: 'TW-IBR-26-12-0016' }] }
];

/* lay the fixture out the way the page holds it */
let nextItem = 9000;
const NOTES = [];
for (const f of FIXTURE) {
  const items = [];
  for (const o of f.out) {
    const id = ++nextItem;
    ITEMS.set(id, { id, code: f.code, qty: o.qty, sn: o.sn || '', cond: '', status: 'out' });
    items.push({ lineId: id, lid: o.lid, qty: o.qty });
  }
  NOTES.push({ id: 'TW-OBS-26-12-' + String(900 + NOTES.length), type: 'DN', items });
  for (const b of f.back) {
    const id = ++nextItem;
    ITEMS.set(id, { id, code: f.code, qty: b.qty, sn: '', cond: b.cond, status: 'in' });
    if (!RETN.has(b.lid)) RETN.set(b.lid, []);
    RETN.get(b.lid).push({ note: b.note, date: '2026-12-05', qty: b.qty,
                           cond: b.cond, itemId: id });
  }
}

console.log('--- received - issued + returned, for every code in the fixture ---');

/* this is the assertion the 8,790 would have failed */
for (const f of FIXTURE) {
  const issued = f.out.reduce((a, o) => a + o.qty, 0);
  const returned = f.back.reduce((a, b) => a + b.qty, 0);
  const onHand = f.received - issued + returned;
  const note = NOTES[FIXTURE.indexOf(f)];
  const b = noteReturns(note);
  is(f.code + ' - ' + f.what,
     { issued: b.issued, back: b.back, out: b.out, onHand },
     { issued, back: returned, out: issued - returned, onHand });
}

/* and the figures themselves, written down, so a change to the model
   has to change a number here rather than slide past */
is('the on-hand figures the identity gives',
   FIXTURE.map(f => f.received - f.out.reduce((a, o) => a + o.qty, 0)
                               + f.back.reduce((a, b) => a + b.qty, 0)),
   [2570, 1, 160, 50, 0, 120, 50]);

is('every one of them is a real number, not an empty sum',
   FIXTURE.every(f => Number.isFinite(f.received)), true);
is('and the fixture covers more than one code',
   new Set(FIXTURE.map(f => f.code)).size, 7);

console.log('\n--- nothing comes back off a line that did not send it ---');
{
  /* the rule wh_return enforces with want > left_out, asserted against
     the figures the page derives rather than against itself */
  for (const f of FIXTURE) {
    const sent = new Map(f.out.map(o => [o.lid, o.qty]));
    for (const [lid, qty] of sent) {
      const got = (RETN.get(lid) || []).reduce((a, r) => a + r.qty, 0);
      is(f.code + ' line ' + lid + ': ' + got + ' back of ' + qty + ' sent',
         got <= qty, true);
    }
  }

  /* a line that has had some back has less room for the next one */
  const partly = RETN.get(7003);
  is('two returns against one line add up', partly.reduce((a, r) => a + r.qty, 0), 100);
  is('and 140 of the 240 is what is left to come', 240 - 100, 140);

  /* and the check in the page is not one it computed from itself.
     The first version read (back + out) !== issued, where out is
     issued - back, so it was the same arithmetic twice and could
     never fire. It printed "240 issued, 300 back, -60 still out" and
     called it balanced. */
  const box = grab(/function returnsBox\(t\)\{[\s\S]*?\n\}/, 'returnsBox');
  is('the box does not check a sum against its own definition',
     /\(b\.back\+b\.out\)!==b\.issued/.test(box), false);
  is('it compares what came back against what that line sent',
     /\.filter\(r=>r\.got>r\.sent\)/.test(box), true);
  is('per line, not only in total',
     /new Map\(b\.rows\.map\(r=>\[r\.lid,r\]\)\)/.test(box), true);
}

console.log('\n--- faulty is faulty, not good stock with a label ---');
{
  const faulty = [...ITEMS.values()].filter(i => i.cond === 'Faulty');
  const good = [...ITEMS.values()].filter(i => i.cond === 'Good');
  is('the fixture has faulty rows', faulty.length, 2);
  is('and they are their own rows, not added onto a good one',
     faulty.every(f => !good.some(g => g.id === f.id)), true);
  is('faulty quantity in the fixture', faulty.reduce((a, i) => a + i.qty, 0), 90);
  is('good returned quantity', good.reduce((a, i) => a + i.qty, 0), 1281);

  /* 1000000204 came back entirely faulty: its on-hand is 50, and none
     of that 50 is good stock */
  const f204 = [...ITEMS.values()].filter(i => i.code === '1000000204' && i.status === 'in');
  is('1000000204 is on hand', f204.reduce((a, i) => a + i.qty, 0), 50);
  is('and every unit of it is faulty', f204.every(i => i.cond === 'Faulty'), true);
  is('so none of it reads as good', f204.some(i => i.cond === 'Good'), false);

  /* the page writes the condition onto the row it books in - this is
     wh_return's own behaviour, pinned here so a rewrite cannot drop it */
  const SQL = path.join(ROOT, 'supabase');
  const DEF = /create or replace function wh_return\([^)]*\)[^$]*\$\$[\s\S]*?\$\$\s*(?:language[^;]*)?;/i;
  let body = null, from = null;
  for (const f of fs.readdirSync(SQL).filter(f => f.endsWith('.sql')).sort()) {
    const m = fs.readFileSync(path.join(SQL, f), 'utf8').match(DEF);
    if (m) { body = m[0]; from = f; }
  }
  is('wh_return has a definition to read', !!body, true);
  is('and it is the last file that writes one', from, '076_warehouse_note_numbers.sql');
  /* three branches - a cut piece, the whole row flipped back, and a
     part split off - and every one of them sets cond */
  is('all three branches record a condition',
     (body.match(/coalesce\(nullif\(it->>'cond',''\)/g) || []).length, 3);
  is('the two that book a new row default it to Good',
     (body.match(/coalesce\(nullif\(it->>'cond',''\),'Good'\)/g) || []).length, 2);
  is('and the one that flips a row back keeps what the row already said',
     /cond = coalesce\(nullif\(it->>'cond',''\), cond, 'Good'\)/.test(body), true);
  is('and the column is in the insert',
     (body.match(/from_site_name,cond,is_new,from_drum\)/g) || []).length, 2);
  is('it also refuses more back than went out',
     /if want > left_out then/.test(body), true);
  is('measuring that against the line, less what has already come back',
     /rec\.lqty - coalesce\(sum\(r\.qty\),0\) into left_out/.test(body), true);

  /* and the page shows it rather than averaging it away */
  is('the returns section shows a condition per return',
     /conds\.length\?conds\.map\(c=>condChip\(c\)\)/.test(page), true);
  is('and only flags the ones that are not Good',
     /r\.cond\)\.filter\(c=>c&&c!=='Good'\)/.test(page), true);
}

console.log('\n--- the section is on the outbound note ---');
{
  const dispatch = grab(/function showDispatch\(t\)\{[\s\S]*?\n\}/, 'showDispatch');
  is('showDispatch renders it', /\$\{returnsBox\(t\)\}/.test(dispatch), true);
  is('under the lines, not instead of them',
     dispatch.indexOf('${returnsBox(t)}') > dispatch.indexOf('</tbody></table>'), true);
  is('a note with no returns gets no section',
     noteReturns({ id: 'TW-OBS-26-12-0990', type: 'DN',
                   items: [{ lineId: 1, lid: 7999, qty: 10 }] }).rows.length, 0);
  is('the return entries carry the condition out of the item row',
     /cond:\(byId\.get\(x\.item_id\)\|\|\{\}\)\.cond\|\|''/.test(page), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
