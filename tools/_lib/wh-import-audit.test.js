/* wh-import-audit.test.js - the importer's intended-vs-actual
   comparison: whether what the sheet asked for is what the database
   holds afterwards.

     node tools/_lib/wh-import-audit.test.js

   WHY THIS EXISTS. The import used to end with "Filed 97 of 97" and a
   list of refusals, and that sentence says less than it sounds like.
   It counts calls the server accepted. It says nothing about what is
   in the notes those calls created, and the server is entitled to
   store something other than what was sent - the clearest case being
   a row asking for 60 of a line that holds 50: 60 is not less than 50,
   so it is not a part-issue, the whole 50 goes out, and the missing 10
   is never mentioned by anything again.

   So the page now reads the notes back and lays the sheet beside the
   database. This file holds that comparison to two things:

     THE ARITHMETIC IS RIGHT. Rows read, rows grouped, rows filed and
     rows refused have to balance, and when they do not the report has
     to say so in numbers rather than quietly report a success.

     A DIFFERENCE IS NEVER NETTED AWAY. Two notes out by +10 and -10
     make a total that agrees perfectly. Both are still listed, and
     the verdict is still "not the same" - because the case this whole
     comparison exists for is a quantity nobody can account for later,
     and a sum that happens to cancel is exactly that.

   The figures below are invented. Nothing here comes from his sheets
   or from the database - note numbers use the synthetic note shape and
   the quantities are small round numbers chosen to make the
   arithmetic readable. */

const fs = require('fs');
const path = require('path');

const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
const src = fs.readFileSync(W, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};
const has = (name, hay, needle) => {
  if (String(hay).includes(needle)) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  looking for ' + JSON.stringify(needle)
                      + '\n  in           ' + JSON.stringify(String(hay)));
};

/* the real functions, lifted out of the page and run here */
const grab = (re, what) => {
  const m = src.match(re);
  if (!m) { console.log('FAIL could not find ' + what + ' in warehouse.js'); fail++; return ''; }
  return m[0];
};
const sandbox = [
  grab(/const impQ = [^\n]*/, 'impQ'),
  grab(/const impRowQty = [^\n]*/, 'impRowQty'),
  grab(/function impHeld\(noteId\)\{[\s\S]*?\n\}/, 'impHeld'),
  grab(/function impReconcile\(o\)\{[\s\S]*?\n\}/, 'impReconcile'),
  grab(/function impAuditHtml\(rec\)\{[\s\S]*?\n\}/, 'impAuditHtml'),
  grab(/function impAuditSub\(rec,f\)\{[\s\S]*?\n\}/, 'impAuditSub')
].join('\n');

/* the page's own esc and fmt, so the report reads here as it reads there */
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = n => Number(n || 0).toLocaleString();
const MID = '·';   /* the separator the page uses between figures */

let TICKETS = [], LQ = new Map();
const made = new Function('esc', 'fmt', 'tById', 'LQ',
  sandbox + '; return {impQ,impRowQty,impHeld,impReconcile,impAuditHtml,impAuditSub};');
const { impQ, impRowQty, impHeld, impReconcile, impAuditHtml, impAuditSub } =
  made(esc, fmt, id => TICKETS.find(t => t.id === id), { get: k => LQ.get(k) });

/* a group as the importer builds one: rows carrying a qty, and a date */
const grp = (qtys, date) => ({ key: 'k' + qtys.join('-'), date: date || '2026-01-02',
  rows: qtys.map(q => ({ qty: q })) });
/* a plan as impPlan returns one. body is what is under the header after
   the counts rows are skipped; empty is what impRows dropped out of it. */
const plan = (o) => ({ header: o.header !== false, counts: o.counts || 0,
  empty: o.empty || 0, body: new Array(o.body).fill(0).map(() => []) });

console.log('\n--- every row is accounted for ---');
{
  const g = grp([10, 20, 30]);
  const r = impReconcile({ plan: plan({ counts: 2, body: 3 }), groups: [g],
    filed: [{ note: 'TW-TEST-0001', grp: g }], refused: [],
    held: () => ({ lines: 3, qty: 60 }) });
  is('a header and two counts rows are part of what was read', r.sheet.read, 6);
  is('and the rows under them are what goes to the database', r.sheet.inGroups, 3);
  is('the rows balance', r.sheet.rowsBalance, true);
  is('the groups balance', r.sheet.groupsBalance, true);
  is('so the sheet and the database agree', r.agree, true);
  is('and nothing is listed as different', r.differs.length, 0);
  has('and the breakdown adds up to the headline - 1 + 2 + 3 = 6',
      impAuditHtml(r), '1 header '+MID+' 2 counts '+MID+' 3 to file');
}
{
  /* 12 rows under the header, 7 grouped, 2 dropped as empty: 3 are
     unaccounted for, which is the case this sum exists to catch */
  const g = grp([1, 1, 1, 1, 1, 1, 1]);
  const r = impReconcile({ plan: plan({ body: 12, empty: 2 }), groups: [g],
    filed: [{ note: 'TW-TEST-0002', grp: g }], refused: [],
    held: () => ({ lines: 7, qty: 7 }) });
  is('rows that went nowhere break the row sum', r.sheet.rowsBalance, false);
  is('every note still matched, so this is the only fault', r.differs.length, 0);
  is('and the run is not called agreed on the strength of that', r.agree, false);
  const html = impAuditHtml(r);
  has('the report says how many are unaccounted for', html, '3 unaccounted for');
  has('and prints both sides of the sum', html, '12 under the header, but 7 grouped and 2 dropped as empty');
  /* 1 header + 2 empty + 3 unaccounted + 7 to file = the 13 it read.
     A breakdown that does not come to the headline is the fault being
     reported appearing a second time as a typo. */
  has('the shortfall is an item in the breakdown, so that adds up too', html,
      '1 header '+MID+' 2 empty '+MID+' 3 unaccounted for '+MID+' 7 to file');
  is('and the headline is the 13 rows the sheet actually held', r.sheet.read, 13);
}
{
  /* 10 rows in groups, 6 filed, 2 refused - 2 groups went missing
     between the preview and the loop */
  const a = grp([1, 1, 1, 1, 1, 1]), b = grp([1, 1]), c = grp([1, 1]);
  const r = impReconcile({ plan: plan({ body: 10 }), groups: [a, b, c],
    filed: [{ note: 'TW-TEST-0003', grp: a }], refused: [b],
    held: () => ({ lines: 6, qty: 6 }) });
  is('the row sum is fine - all ten were grouped', r.sheet.rowsBalance, true);
  is('but filed plus refused does not come to ten', r.sheet.groupsBalance, false);
  is('and that alone is enough to withhold agreement', r.agree, false);
  has('the report prints that sum too', impAuditHtml(r),
      '10 rows grouped, but 6 filed and 2 refused');
}

console.log('\n--- every quantity sent is in the database ---');
{
  /* the 60-of-a-50-line case, which is the reason the comparison was
     written: the note is filed, the server stored less, and before
     this nothing said so */
  const g = grp([60]);
  const r = impReconcile({ plan: plan({ body: 1 }), groups: [g],
    filed: [{ note: 'TW-TEST-0004', grp: g }], refused: [],
    held: () => ({ lines: 1, qty: 50 }) });
  is('the note is listed as different', r.differs.length, 1);
  is('by name', r.differs[0].note, 'TW-TEST-0004');
  is('with what was sent', r.differs[0].want, { lines: 1, qty: 60 });
  is('and what is stored', r.differs[0].got, { lines: 1, qty: 50 });
  is('the run does not agree', r.agree, false);
  has('and the report prints both figures rather than the gap alone',
      impAuditHtml(r), 'sent 1 line / 60, holds 1 line / 50');
}
{
  /* fewer lines stored than sent, with the quantity unchanged - a line
     merged into another is still a line nobody asked to lose */
  const g = grp([10, 10]);
  const r = impReconcile({ plan: plan({ body: 2 }), groups: [g],
    filed: [{ note: 'TW-TEST-0005', grp: g }], refused: [],
    held: () => ({ lines: 1, qty: 20 }) });
  is('a missing line is a difference even when the quantity matches', r.differs.length, 1);
  is('and it is not reported as agreed', r.agree, false);
}
{
  const g = grp([5]);
  const r = impReconcile({ plan: plan({ body: 1 }), groups: [g],
    filed: [{ note: 'TW-TEST-0006', grp: g }], refused: [],
    held: () => null });
  is('a note the database does not have is its own case', r.differs[0].v, 'gone');
  is('not a quantity of nothing', r.differs[0].got, null);
  has('and it is said plainly', impAuditHtml(r), 'it was filed, and it is not in the database');
}
{
  /* THE ONE THAT MATTERS. One note short by 10, another over by 10.
     Every total agrees. Both are still listed and the verdict still
     refuses - a sum that cancels is exactly the quantity nobody can
     account for later. */
  const a = grp([30], '2026-01-02'), b = grp([30], '2026-01-03');
  const held = id => id === 'TW-TEST-0007' ? { lines: 1, qty: 20 } : { lines: 1, qty: 40 };
  const r = impReconcile({ plan: plan({ body: 2 }), groups: [a, b],
    filed: [{ note: 'TW-TEST-0007', grp: a }, { note: 'TW-TEST-0008', grp: b }],
    refused: [], held: held });
  is('the totals cancel exactly', [r.totals.wantQty, r.totals.gotQty], [60, 60]);
  is('and the line counts match', [r.totals.wantLines, r.totals.gotLines], [2, 2]);
  is('both notes are still listed', r.differs.length, 2);
  is('and the run is still not agreed', r.agree, false);
  const html = impAuditHtml(r);
  has('the first is named with its own figures', html, 'sent 1 line / 30, holds 1 line / 20');
  has('the second with its own', html, 'sent 1 line / 30, holds 1 line / 40');
  has('and the total line says it is the same, because it is', html, '60 sent, 60 stored - the same');
}
{
  /* a tenth of a metre is a real quantity on cable, and binary
     floating point would otherwise report 0.1+0.2 against 0.3 as a
     difference of 5.5e-17 */
  const g = grp([0.1, 0.2]);
  const r = impReconcile({ plan: plan({ body: 2 }), groups: [g],
    filed: [{ note: 'TW-TEST-0009', grp: g }], refused: [],
    held: () => ({ lines: 2, qty: 0.3 }) });
  is('0.1 and 0.2 come to 0.3', impRowQty(g), 0.3);
  is('and that matches 0.3 in the database', r.agree, true);
  is('while a real difference of a tenth does not', impQ(0.30001) === impQ(0.4), false);
}

console.log('\n--- what the database holds, read back ---');
{
  /* an outbound note: its items are objects and carry the quantity */
  TICKETS = [{ id: 'TW-TEST-0010', type: 'DN',
    items: [{ lineId: 11, qty: 40 }, { lineId: 12, qty: 2 }] }];
  LQ = new Map();
  is('an outbound note is counted off its own line objects',
     impHeld('TW-TEST-0010'), { lines: 2, qty: 42 });
}
{
  /* an inbound note: its items are bare ids, and only LQ knows how
     much of each went on the note */
  TICKETS = [{ id: 'TW-TEST-0011', type: 'IN', items: [21, 22] }];
  LQ = new Map([['TW-TEST-0011|21', 100], ['TW-TEST-0011|22', 5]]);
  is('an inbound note is counted out of LQ',
     impHeld('TW-TEST-0011'), { lines: 2, qty: 105 });
  is('a note the load did not bring back is null, not empty',
     impHeld('TW-TEST-9999'), null);
}
{
  /* a line present on the note with no quantity recorded against it
     must not quietly read as the quantity that was sent */
  TICKETS = [{ id: 'TW-TEST-0012', type: 'IN', items: [31, 32] }];
  LQ = new Map([['TW-TEST-0012|31', 10]]);
  is('a line with no quantity in LQ contributes nothing',
     impHeld('TW-TEST-0012'), { lines: 2, qty: 10 });
  const g = grp([10, 10]);
  const r = impReconcile({ plan: plan({ body: 2 }), groups: [g],
    filed: [{ note: 'TW-TEST-0012', grp: g }], refused: [], held: impHeld });
  is('so it shows up as a difference rather than as a match', r.agree, false);
}

console.log('\n--- what the report says over the figures ---');
{
  const ok = { agree: true }, no = { agree: false };
  has('with nothing refused and everything matching, it says so',
      impAuditSub(ok, 0), 'Everything else is in the database as the sheet had it.');
  has('a refusal is reported as a refusal',
      impAuditSub(ok, 3), '3 were refused');
  has('and a difference is reported as a different thing',
      impAuditSub(no, 0), 'are not the same');
  has('and says that nothing was corrected',
      impAuditSub(no, 0), 'nothing has been corrected');
  is('one refusal reads as one', impAuditSub(ok, 1).includes('1 was refused'), true);
}

console.log('\n--- wired into both importers, after the read-back ---');
{
  const after = (fn) => {
    const m = src.match(new RegExp('async function ' + fn + '\\(\\)\\{[\\s\\S]*?\\n\\}'));
    return m ? m[0] : '';
  };
  for (const fn of ['impoApply', 'impFileNotes']) {
    const body = after(fn);
    is(fn + ' is found', body.length > 0, true);
    is(fn + ' compares before it reports', body.indexOf('impReconcile(') > body.indexOf('await reload()'), true);
    has(fn + ' reads the database for what is held', body, 'held:impHeld');
    has(fn + ' passes the plan and the groups it filed from', body, 'plan:plan,groups:groups');
    has(fn + ' passes what was refused as well as what was filed', body, 'filed:done,refused:refused');
    has(fn + ' only reports a plain success when the two agree', body, "if(!f&&rec.agree){ toast(");
    has(fn + ' shows the figures when they do not', body, 'impAuditHtml(rec)');
    is(fn + ' no longer claims a clean run on the refusal count alone',
       /if\(!f\)\{ toast\(/.test(body), false);
  }
  /* each note's id has to come back with the group it was filed from,
     or the comparison has nothing to compare it against */
  has('the outbound loop keeps the group beside the note number', src,
      'done.push({note:id,grp:g});');
  is('and so does the inbound one',
     (src.match(/done\.push\(\{note:id,grp:g\}\);/g) || []).length, 2);
}

console.log('\n--- it counts, it does not correct ---');
{
  const block = [grab(/function impHeld\(noteId\)\{[\s\S]*?\n\}/, 'impHeld'),
                 grab(/function impReconcile\(o\)\{[\s\S]*?\n\}/, 'impReconcile'),
                 grab(/function impAuditHtml\(rec\)\{[\s\S]*?\n\}/, 'impAuditHtml')].join('\n');
  is('nothing in the comparison calls the database', /\bDB\./.test(block), false);
  is('nothing in it awaits anything', /\bawait\b/.test(block), false);
  is('and nothing in it assigns to a ticket or a line',
     /\b(tickets|lines)\s*(\[[^\]]*\])?\s*=[^=]/.test(block), false);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
