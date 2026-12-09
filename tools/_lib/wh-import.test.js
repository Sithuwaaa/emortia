/* wh-import.test.js - what the importer does with a row that is short
   of something.

     node tools/_lib/wh-import.test.js

   WHY THIS EXISTS. The importer grew a fallback - a material code with
   no description becomes its own name - and the reason given for it was
   that 96 rows of his inbound sheet were in that state. None were. The
   96 came from a reader that was pulling every value one column left of
   where the file put it (fixed in xlsx.js; asserted in xlsx.test.js), so
   reservation numbers were being read as codes and codes as
   descriptions. With the reader right, his inbound sheet has 1032 rows
   with a code and a description, 129 with a description and no code,
   and none at all with a code and no description.

   So the fallback was kept on its merits rather than on that evidence:
   a sheet of codes without descriptions is an ordinary thing to be
   handed, and the alternative is refusing the whole upload over it.
   That decision is only honest if the thing it preserves actually
   works, which is what this file is for. A feature kept "just in case"
   and never exercised is indistinguishable from dead code.

   AND NOTHING SHORT OF A NAME SHOULD STOP THE REST. He asked for this
   directly: a row missing a site ID, a date, a reservation or a serial
   is imported with that space left empty, not refused. The assertions
   below hold the importer to it field by field, because "it seemed to
   work on the sheet I had" is how the last fault survived.

   Nothing here touches his spreadsheets. Every site ID, material code,
   reservation and serial below comes from the reserved synthetic
   ranges, which identifiers.test.js knows by shape - the ranges are
   written out in that file rather than here, because spelling a code
   prefix out in prose puts a seven-digit run in the file that reads as
   a reservation and trips the very guard it was describing. */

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

/* the real functions, lifted out of the page and run here */
const grab = (re, what) => {
  const m = src.match(re);
  if (!m) { console.log('FAIL could not find ' + what + ' in warehouse.js'); fail++; return ''; }
  return m[0];
};
const sandbox = [
  grab(/const IMP_FIELDS=\[[\s\S]*?\n\];/, 'IMP_FIELDS'),
  grab(/const impNorm=[^\n]*/, 'impNorm'),
  grab(/function impField\(header\)\{[\s\S]*?\n\}/, 'impField'),
  grab(/function impDate\(v\)\{[\s\S]*?\n\}/, 'impDate'),
  grab(/const impCountsRow=[\s\S]*?\n\};/, 'impCountsRow'),
  grab(/function impPlan\(rows\)\{[\s\S]*?\n\}/, 'impPlan'),
  grab(/function impRows\(plan\)\{[\s\S]*?\n\}/, 'impRows'),
  grab(/const IMP_ORDER=[^\n]*/, 'IMP_ORDER')
].join('\n');

const MC = new Map();
const made = new Function('MC', 'siteLookup', 'shortCat', 'pad', 'nIn',
  sandbox + '; return {impPlan,impRows,impField};');
const { impPlan, impRows, impField } = made(MC, c => (c === 'ZZ0001' ? 'Synthetic site one' : ''),
  c => c || 'Other', (n, w = 2) => String(n).padStart(w, '0'), { type: 'IN' });

const HEAD = ['Site ID', 'Material Code', 'Description', 'UOM', 'Qty', 'SN',
  'Reservation No/Box No', 'Inbound Date', 'Project', 'WH'];
/* one row in, the parsed row out */
const one = cells => { const plan = impPlan([HEAD, cells]); return { plan, rows: impRows(plan) }; };

console.log('--- a code with no description keeps the sheet moving ---');
{
  MC.clear();
  const { rows } = one(['ZZ0001', '1000000301', '', 'EA', '2', '', '1700001', '', 'Demo One', 'ZZWH-A']);
  is('the row is not thrown away', rows.length, 1);
  is('the code stands in as the name', rows[0].name, '1000000301');
  is('and it is flagged, not silently renamed', rows[0].namedFromCode, true);
  is('it is marked as not yet known', rows[0].known, false);
  is('the code itself is untouched', rows[0].code, '1000000301');
}

console.log('\n--- but only when nothing better is available ---');
{
  MC.clear();
  MC.set('1000000302', { code: '1000000302', name: 'Synthetic radio', cat: 'RRU' });
  const known = one(['ZZ0001', '1000000302', '', 'EA', '1', '', '', '', '', '']).rows[0];
  is('a code the catalogue knows takes the catalogue name', known.name, 'Synthetic radio');
  is('so the fallback does not fire for it', !!known.namedFromCode, false);
  is('and the row counts as known', known.known, true);

  const described = one(['ZZ0001', '1000000303', 'Synthetic antenna', 'EA', '1', '', '', '', '', '']).rows[0];
  is('a row with a description keeps it', described.name, 'Synthetic antenna');
  is('and the fallback leaves it alone', !!described.namedFromCode, false);

  /* 129 of his inbound rows and 116 outbound: a description, no code */
  const noCode = one(['ZZ0001', '', 'Synthetic duct', 'EA', '3', '', '', '', '', '']).rows[0];
  is('a description with no code is imported as it stands', [noCode.name, noCode.code],
     ['Synthetic duct', '']);
  is('and is not pretending to be named from a code', !!noCode.namedFromCode, false);
}

console.log('\n--- a missing field is left empty, it does not stop the row ---');
{
  MC.clear();
  /* everything optional blank at once: no site, no serial, no
     reservation, no date, no project, no warehouse */
  const r = one(['', '1000000304', 'Synthetic bracket', '', '', '', '', '', '', '']).rows[0];
  is('the row survives with only a description', !!r, true);
  is('site is empty, not missing', r.site, '');
  is('serial is empty', r.sn, '');
  is('reservation is empty', r.res, '');
  is('date is empty', r._date, '');
  is('project is empty', r._project, '');
  is('warehouse is empty', r._wh, '');
  is('unit falls back to EA rather than blocking', r.uom, 'EA');
  is('a blank quantity becomes one, not zero', r.qty, 1);

  /* and the fields that ARE there still land */
  const s = one(['ZZ0001', '', 'Synthetic duct', 'M', '60', 'ZZSN0001', '1700009', '2026-03-02', 'Demo One', 'ZZWH-B']).rows[0];
  is('a full row keeps every value it was given',
     [s.site, s.name, s.uom, s.qty, s.sn, s.res, s._date, s._project, s._wh],
     ['ZZ0001', 'Synthetic duct', 'M', 60, 'ZZSN0001', '1700009', '2026-03-02', 'Demo One', 'ZZWH-B']);
  is('and a known site fills its name in', s.siteName, 'Synthetic site one');
}

console.log('\n--- an empty line is dropped, and said so ---');
{
  MC.clear();
  const plan = impPlan([HEAD,
    ['ZZ0001', '1000000305', 'Synthetic panel', 'EA', '1', '', '', '', '', ''],
    ['ZZ0002', '', '', '', '', '', '', '', '', ''],
    ['', '', '', 'EA', '2', '', '', '', '', ''],
    ['ZZ0003', '', 'Synthetic strut', 'EA', '1', '', '', '', '', '']]);
  const rows = impRows(plan);
  is('only the rows with something in them come back', rows.length, 2);
  is('they are the right two', rows.map(r => r.name), ['Synthetic panel', 'Synthetic strut']);
  /* THE POINT: the two that went are counted, so the preview can say
     so. A silent drop makes the sheet and the preview disagree with
     nothing to explain the difference. */
  is('and the ones that went are counted on the plan', plan.empty, 2);
}

console.log('\n--- the counts row under his header is still skipped ---');
{
  MC.clear();
  const plan = impPlan([HEAD,
    ['839', '1032', '1161', '1161', '1161', '880', '684', '1127', '1161', '1161'],
    ['ZZ0001', '1000000306', 'Synthetic clamp', 'EA', '1', '', '', '', '', '']]);
  const rows = impRows(plan);
  is('the tally line is not imported as stock', rows.length, 1);
  is('and it is reported', plan.counts, 1);
}

/* ====================================================================
   MATCHING AN OUTBOUND ROW TO WHAT IS ON THE SHELF
   ====================================================================
   An imported outbound row used to be filed as a direct issue every
   time: the note recorded that the material left, but no stock row was
   drawn down, so the warehouse went on holding things it had already
   issued. The importer now matches each row to a stock line.

   The rules are deliberately timid, and these assertions are mostly
   about what it must REFUSE to match, because the cost of a wrong
   match is the wrong physical object leaving the building. A test that
   only proves the happy case would pass just as well on a matcher that
   grabs the first line sharing a code. */
{
  /* bestLoose comes with it: the matcher asks it which of several
     interchangeable loose lines to take, and dClose asks the same
     helper the same question, which is the point of it being one. */
  const impOutMatch = new Function('lines',
    (src.match(/const today=\(\)=>[^\n]*/) || [''])[0] + '\n'
    + (src.match(/function impDate\(v\)\{[\s\S]*?\n\}/) || [''])[0] + '\n'
    + (src.match(/const impOutAvail=[^\n]*/) || [''])[0] + '\n'
    + (src.match(/const outAsOf=[^\n]*/) || [''])[0] + '\n'
    + (src.match(/function bestLoose\(cands, leftOf\)\{[\s\S]*?\n\}/) || [''])[0] + '\n'
    + (src.match(/function impOutMatch\(rows,all\)\{[\s\S]*?\n\}/) || [''])[0]
    + '; return impOutMatch;')();

  const L = (id, code, sn, qty, extra) => Object.assign(
    { id, code, sn: sn || '', qty, status: 'in', party: '', drum: null }, extra || {});
  const stock = [
    L(1, '1000000601', '', 10),                 /* loose, no serial */
    L(2, '1000000601', '', 4),                  /* a second of the same */
    L(3, '1000000602', 'ZZSN0001', 1),          /* serialised */
    L(4, '1000000602', 'ZZSN0002', 1),          /* and another */
    L(5, '1000000603', '', 25, { drum: { name: 'ZZDRUM1', cur: 25 } }),
    L(6, '1000000604', '', 7, { status: 'out' }),
    L(7, '1000000605', '', 3, { party: 'ZZ Party A' })
  ];
  const row = o => Object.assign({ code: '', sn: '', qty: 1 }, o);

  console.log('\n--- an outbound row is matched to a stock line ---');
  {
    const r = impOutMatch([row({ code: '1000000601', qty: 2 })], stock);
    is('a loose line with the same code is taken', r[0].lineId, 1);
    is('and how much is on it comes back too', r[0].stockQty, 10);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'ZZSN0002' })], stock);
    is('a serial matches its own line, not the first with that code', r[0].lineId, 4);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'zzsn0001' })], stock);
    is('and the serial match ignores case', r[0].lineId, 3);
  }

  console.log('\n--- and these it must refuse ---');
  {
    const r = impOutMatch([row({ code: '1000000602' })], stock);
    is('a row with no serial does not take a serialised line', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'ZZSN9999' })], stock);
    is('a serial the shelf has never seen is not in stock', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000603', qty: 5 })], stock);
    is('cable on a drum is never matched automatically', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000604' })], stock);
    is('a line already issued is not in stock', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000605' })], stock);
    is('nor is one sitting with a third party', r[0].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000699' })], stock);
    is('a code the shelf does not carry is not in stock', r[0].lineId, null);
  }

  /* THIS BLOCK USED TO ASSERT THE DEFECT. It read "two rows for one
     code take two different lines" and "the third finds nothing left
     to claim", and line 1 here carries TEN of the thing. Three rows
     wanting one each is three units out of ten, and the rule it was
     holding in place sent the third away empty - which in the live
     load meant twelve rows filing as direct issues against a 9,000 m
     line and 9,872 units of stock invented across the sheet.

     He asked for the rule to change: a loose line stays claimable
     while it has quantity left. So these assertions are rewritten to
     the new rule, not relaxed - a serial is still one claim, a line
     with nothing left is still not a candidate, and the drawing-down
     is pinned unit by unit. wh-out-match.test.js carries the fuller
     case. */
  console.log('\n--- a loose line serves rows until it runs out ---');
  {
    const r = impOutMatch([row({ code: '1000000601', qty: 1 }),
                           row({ code: '1000000601', qty: 1 }),
                           row({ code: '1000000601', qty: 1 })], stock);
    is('three rows wanting one each all come off the ten-unit line',
       [r[0].lineId, r[1].lineId, r[2].lineId], [1, 1, 1]);
    is('and each sees what the one before it left',
       [r[0].stockQty, r[1].stockQty, r[2].stockQty], [10, 9, 8]);
    is('none of them is sent away as a direct issue',
       r.filter(x => !x.lineId).length, 0);
  }
  {
    /* the largest goes first, so the 4 is untouched while the 10 can
       still answer - and the row that arrives after both are empty is
       the only one that goes direct */
    const r = impOutMatch([row({ code: '1000000601', qty: 10 }),
                           row({ code: '1000000601', qty: 4 }),
                           row({ code: '1000000601', qty: 1 })], stock);
    is('the first row empties the larger line', [r[0].lineId, r[0].stockQty], [1, 10]);
    is('the second falls to the smaller one', [r[1].lineId, r[1].stockQty], [2, 4]);
    is('and only once both are empty does a row go direct', r[2].lineId, null);
  }
  {
    const r = impOutMatch([row({ code: '1000000602', sn: 'ZZSN0001' }),
                           row({ code: '1000000602', sn: 'ZZSN0001' })], stock);
    is('the same serial cannot be issued twice either',
       [r[0].lineId, r[1].lineId], [3, null]);
  }
}

/* ====================================================================
   THE OTHER TWO NOTE KINDS
   ====================================================================
   Only new stock and issues to a site could be imported. A return from
   site and an issue to a 3rd party had to be typed in by hand, which
   for a sheet of any size means they were not done.

   They go down the same path as the other two - same header matching,
   same row-3 start with a totals row at 2, same batching, same
   per-note refusal report, same "skipped N empty rows". What each
   needs on top is a handful of columns the reader did not know, and a
   different thing to group by: a return comes back FROM A SITE, and a
   3rd-party issue goes TO A COMPANY.

   No sheet was supplied for either, so nothing here is reverse
   engineered from a file. The columns are what the two forms already
   ask for, and the dialog prints the header row it expects so a sheet
   can be shaped to it rather than guessed at. */
{
  const HEAD2 = ['Site ID', 'Site Name', 'Removed on', 'Inbound Date', 'Project',
    'Material Code', 'Description', 'UOM', 'Qty', 'SN', 'Condition',
    'Company', 'Purpose', 'Their ref'];
  const row2 = cells => { const plan = impPlan([HEAD2, cells]); return impRows(plan)[0]; };

  console.log('\n--- the columns the two new kinds need ---');
  {
    MC.clear();
    const r = row2(['ZZ0001', 'Synthetic site', '2026-04-01', '2026-04-02', 'Demo One',
      '1000000861', 'Synthetic radio', 'EA', '1', 'ZZSN0011', 'Faulty',
      'ZZ Repairs Ltd', 'Repair', 'RMA-ZZ-01']);
    is('condition is read, and it belongs to the item', r.cond, 'Faulty');
    is('removed-on is read, and belongs to the note', r._removed, '2026-04-01');
    is('the company is read', r._party, 'ZZ Repairs Ltd');
    is('the purpose is read', r._purpose, 'Repair');
    is('their reference is read', r._partyRef, 'RMA-ZZ-01');
    is('and none of it disturbed the columns that were already there',
       [r.site, r.code, r.name, r.uom, r.qty, r.sn, r._date, r._project],
       ['ZZ0001', '1000000861', 'Synthetic radio', 'EA', 1, 'ZZSN0011', '2026-04-02', 'Demo One']);
  }
  {
    /* every one of these is optional, like the rest */
    const r = row2(['', '', '', '', '', '1000000862', 'Synthetic duct', '', '', '', '', '', '', '']);
    is('a sheet without any of them still imports',
       [r.cond, r._removed, r._party, r._purpose, r._partyRef], ['', '', '', '', '']);
    is('and the row survives on its description alone', r.name, 'Synthetic duct');
  }

  console.log('\n--- "ref" is not taken for the party reference ---');
  {
    /* an inbound sheet carries a supplier DN/PO under that word, and
       quietly feeding it to a 3rd-party reference would be the silent
       mis-mapping this importer exists to avoid */
    const plan = impPlan([['Material Code', 'Description', 'Ref'],
                          ['1000000863', 'Synthetic panel', 'DN-123']]);
    is('a column called Ref is reported, not guessed at', plan.ignored, ['Ref']);
  }

  console.log('\n--- and the wiring that decides which kind is filed ---');
  {
    /* the switch already on each form decides, so the sheet does not
       have to carry a column saying what kind of note it is */
    is('a return is recognised from the inbound form, not the sheet',
       /const impIsReturn=\(\)=>[^\n]*nIn\.type==='RT'/.test(src), true);
    is('and a 3rd-party issue from the outbound form',
       /const impIsParty=\(\)=>[^\n]*nDn\.dest==='party'/.test(src), true);
    is('a return files as an SRN', /kind:rt\?'SRN':'GRN'/.test(src), true);
    is('and carries the day it came off', /removed_on:rt\?\(grp\.removed\|\|''\):''/.test(src), true);
    is('and a condition per item, defaulting to Good',
       /cond:rt\?\(CONDS\.indexOf\(r\.cond\)>=0\?r\.cond:'Good'\):null/.test(src), true);
    is('a 3rd-party note files as dest party', /dest:pty\?'party':'site'/.test(src), true);
    is('with the company, the purpose and their reference',
       /party:pty\?grp\.party:'', purpose:pty\?grp\.purpose:'', party_ref:pty\?grp\.partyRef:''/.test(src), true);
    is('and no site on it', /site_id:pty\?'':grp\.site/.test(src), true);
    /* grouping: by where it came back from, or who it went to */
    is('a return groups by site', /\[impDate\(r\._date\)[^\n]*\(r\.site\|\|''\)\.toUpperCase\(\)/.test(src), true);
    is('a 3rd-party issue groups by company',
       /\[\(r\._party\|\|''\)\.trim\(\)\.toLowerCase\(\)/.test(src), true);
    /* and the field the server will not do without, whichever it is */
    is('one predicate decides what cannot be blank',
       /const impOutHas=g=>impIsParty\(\)\?!!g\.party:!!g\.site/.test(src), true);
  }

  console.log('\n--- the dialog says what it expects before anything is pasted ---');
  {
    const h = (src.match(/const IMP_HEADERS=\{[\s\S]*?\n\};/) || [''])[0];
    is('there is a header row for each of the four kinds',
       ['GRN:', 'SRN:', 'OBN:', 'TP:'].filter(k => !h.includes(k)), []);
    /* THE FORMATS WERE SETTLED ON 6 DECEMBER and these two assertions
       were rewritten to them, not loosened. They used to require
       "Removed on" on the return sheet and a Company / Purpose /
       Their ref trio on the 3rd-party one. His final sheets have
       neither: a return carries Vendor and Returned by and dates the
       note from Inbound Date, and a 3rd-party issue uses the same
       sheet as an issue to a site. Asserting the old shape would now
       be asserting that his format had not been adopted. */
    is('the return sheet names the columns only it has',
       h.includes("'Returned by'") && h.includes("'Condition'"), true);
    is('and it has no warehouse or reservation column, as his does not',
       /SRN:\[[^\]]*\]/.test(h) && !/SRN:\[[^\]]*'WH'/.test(h)
         && !/SRN:\[[^\]]*Reservation/.test(h), true);
    /* compared as lists, because the two are written with different
       indentation and this is about the columns, not the layout */
    const cols = k => [...((h.match(new RegExp(k + ':\\s*\\[([^\\]]*)\\]')) || [, ''])[1]
      .matchAll(/'([^']+)'/g))].map(m => m[1]);
    is('the two outbound kinds print the same sheet', cols('OBN'), cols('TP'));
    is('and it names the two columns that were added',
       h.includes("'Issued By'") && h.includes("'Reservation No'"), true);
    is('new stock names its vendor column', /GRN:\[[^\]]*'Vendor'/.test(h), true);
    /* THE COMPANY IS NOT IN THAT HEADER ROW, so the dialog has to say
       out loud that a 3rd-party sheet needs one - otherwise the
       printed format would be telling him a sheet is complete when
       filing it will refuse for want of a company. */
    is('so the dialog asks for a Company column on top, in words',
       /kind==='TP'\?'<small class="imptp">To a 3rd party, add a <b>Company<\/b> column too/.test(src), true);
    /* every name printed must be one the reader actually accepts, or
       the dialog would be telling him to write a column that then gets
       reported as unrecognised */
    const named = [...h.matchAll(/'([^']+)'/g)].map(m => m[1]).filter(x => !/^(GRN|SRN|OBN|TP)$/.test(x));
    const unknown = [...new Set(named)].filter(n => !impField(n));
    is('and every name it prints is one the reader knows', unknown, []);
  }
}

/* ---- ONE SHEET ROW IS ONE ITEM, WHATEVER THE MATERIAL --------------

   THE REPORT, AND WHAT IT TURNED OUT TO BE. One 9,000 m row of power
   cable was said to have become fifteen items on import, and
   canSplit/splitPlan - the manual form's "Split into units", which
   turns one bulk length into several named drums - was the suspect.

   IT WAS NOT THAT, and the database says so plainly. The inbound note
   carries ONE line for that code. The item the import created still
   exists and is the only one of the fifteen whose quantity has ever
   been reduced. And no item in the warehouse has a drum name or a
   reading at all - applySplit always writes a drum name, so it has
   never run on this data.

   The other fourteen rows are PART-ISSUES. 071's outbound branch takes
   a length off the line it came from and inserts a row carrying what
   left, keeping the inbound note on it, which is why all fifteen read
   as one delivery. Six outbound notes over six days; nine of those
   pieces have since come back from site, which is why they are in
   stock rather than out. 3,690 m is what is left of the 9,000, and
   3,690 plus the fourteen pieces comes to 9,000 exactly.

   So nothing is being changed here, because nothing split. What is
   being added is the assertion that was missing: that one row in means
   one item out, for EVERY material and not only cable. A guard written
   only around cable would not have noticed the next one. */
{
  const sandbox2 = [
    grab(/const CABLECATS=[^\n]*/, 'CABLECATS'),
    grab(/const isCableRow=[^\n]*/, 'isCableRow'),
    grab(/const SPLIT_KINDS=[^\n]*/, 'SPLIT_KINDS'),
    grab(/const canSplit=[^\n]*/, 'canSplit'),
    grab(/const impIsReturn=[^\n]*/, 'impIsReturn'),
    grab(/function impDate\(v\)\{[\s\S]*?\n\}/, 'impDate'),
    grab(/function impInGroups\(rows\)\{[\s\S]*?\n\}/, 'impInGroups'),
    grab(/function impInPayload\(grp\)\{[\s\S]*?\n\}/, 'impInPayload'),
    grab(/const impInKey=[\s\S]*?\.join\('\|'\);/, 'impInKey')
  ].join('\n');
  const made2 = new Function('MC', 'CONDS', 'today', 'ME', 'nIn',
    sandbox2 + '; return {canSplit,isCableRow,impInPayload,impInGroups};');
  const F = made2(MC, ['Good', 'Faulty', 'Scrap'], () => '2026-12-07', () => 'ZZ Tester',
    { type: 'IN' });

  /* the sheet row, in his shape: a bulk power cable length in metres.
     Reserved code; the real one is not written down here. */
  const bulk = ['ZZ0001', '1000000861', 'ZZ_PWR_CABLE_10AWG_2CORE_SYNTH', 'M', '9000', ''];

  console.log('\n--- a 9,000 m row makes one item of 9,000 ---');
  {
    MC.clear();
    const { rows } = one(bulk);
    is('the sheet row is read as one row', rows.length, 1);
    is('with the whole quantity on it', rows[0].qty, 9000);
    is('in metres', rows[0].uom, 'M');
    is('and nothing made it a drum', rows[0].drum ?? null, null);
    is('nor gave it a pack', rows[0].pack ?? null, null);
    /* the importer does not carry the form's split state at all */
    is('no split was begun on it', rows[0]._split ?? null, null);
    is('and it is not a piece OF a split', rows[0].splitOf ?? null, null);

    const grp = F.impInGroups(rows)[0];
    const p = F.impInPayload(grp);
    is('the note it files has one item', p.items.length, 1);
    is('of nine thousand', p.items[0].qty, 9000);
    is('with no drum, no pack and no reading',
       [p.items[0].pack, p.items[0].drum_name, p.items[0].drum_lower,
        p.items[0].drum_upper, p.items[0].read_start, p.items[0].read_end],
       [null, null, null, null, null, null]);
  }

  console.log('\n--- the split button exists, and the importer still does not use it ---');
  {
    /* THIS IS THE POINT OF THE PAIR. That same row, in the manual form,
       IS offered the split - it is a plain cable length whose name says
       PWR, which is exactly what canSplit was written for. So the guard
       above is not true because the row is ineligible; it is true
       because the import path never asks. */
    MC.clear();
    const r = one(bulk).rows[0];
    is('the form would offer this very row a split', F.canSplit(r), true);
    is('because it is a cable row', F.isCableRow(r), true);

    /* and the import functions contain no route to it */
    const impSrc = ['impPlan', 'impRows', 'impInGroups', 'impInPayload', 'impOutGroups',
      'impOutPayload', 'impApply', 'impFileNotes', 'impScan', 'impoScan']
      .map(n => grab(new RegExp('(function|async function) ' + n + '\\([^)]*\\)\\{[\\s\\S]*?\\n\\}'), n))
      .join('\n');
    for (const bad of ['applySplit', 'splitPlan', 'canSplit', 'openSplit', '_split', 'splitOf', 'splitTotal'])
      is('no import function mentions ' + bad, impSrc.includes(bad), false);

    /* ONE OF THEM DOES TOUCH THE FORM, and that is the design: a sheet
       that makes a single note lands in the form to be checked before
       it is saved. So the assertion is not "nothing touches nIn.rows" -
       that would be false and would have to be loosened the moment
       anybody read it. It is that the only thing done to those rows is
       to append the imported ones, one for one. A row cannot become
       fifteen through a concat. */
    const apply = grab(/async function impApply\(\)\{[\s\S]*?\n\}/, 'impApply');
    is('exactly one import function hands rows to the form',
       ['impPlan', 'impRows', 'impInGroups', 'impInPayload', 'impOutGroups',
        'impOutPayload', 'impFileNotes', 'impScan', 'impoScan']
         .filter(n => grab(new RegExp('(function|async function) ' + n +
           '\\([^)]*\\)\\{[\\s\\S]*?\\n\\}'), n).includes('nIn.rows')).length, 0);
    is('and all it does to them is append the imported ones',
       /nIn\.rows=nIn\.rows\.filter\(r=>Object\.keys\(r\)\.length>0\)\.concat\(IMP\.rows\);/.test(apply), true);
    is('there is no other assignment to them in it',
       (apply.match(/nIn\.rows\s*=/g) || []).length, 1);
  }

  console.log('\n--- and it holds for every material, not just cable ---');
  {
    /* one row of each shape the sheets actually carry, each asserted to
       come out as exactly one item of exactly what the sheet said */
    const cases = [
      ['a bulk cable length', 'ZZ_PWR_CABLE_SYNTH', 'M', '9000', 9000],
      ['a short cable length', 'ZZ_IF_CABLE_SYNTH', 'M', '50', 50],
      ['a roll', 'ZZ_EARTH_CABLE_SYNTH', 'ROLL', '12', 12],
      ['a count of radios', 'ZZ RRU SYNTH B2', 'EA', '42', 42],
      ['a single radio', 'ZZ RRU SYNTH B2', 'EA', '1', 1],
      ['a set', 'ZZ ANT BRACKET SYNTH', 'SET', '6', 6],
      ['a quantity with a separator', 'ZZ_PWR_CABLE_SYNTH', 'M', '1,280', 1280],
      ['a fractional length', 'ZZ_PWR_CABLE_SYNTH', 'M', '2.5', 2.5],
      ['no quantity at all', 'ZZ RRU SYNTH B2', 'EA', '', 1]
    ];
    for (const [what, name, uom, cell, want] of cases) {
      MC.clear();
      const { rows } = one(['ZZ0001', '1000000861', name, uom, cell, '']);
      const p = F.impInPayload(F.impInGroups(rows)[0]);
      is(what + ' is one item', p.items.length, 1);
      is(what + ' carries ' + want, p.items[0].qty, want);
    }
  }

  console.log('\n--- and N rows are N items, never more ---');
  {
    MC.clear();
    const body = [];
    for (let i = 0; i < 15; i++)
      body.push(['ZZ0001', '100000086' + (i % 10), 'ZZ_PWR_CABLE_SYNTH', 'M', String(600), '']);
    const plan = impPlan([HEAD, ...body]);
    const rows = impRows(plan);
    is('fifteen rows read as fifteen', rows.length, 15);
    const p = F.impInPayload(F.impInGroups(rows)[0]);
    is('and file as fifteen items', p.items.length, 15);
    is('coming to nine thousand between them',
       p.items.reduce((n, it) => n + it.qty, 0), 9000);
    is('with none of them a drum', p.items.filter(it => it.drum_name).length, 0);
  }
}

/* ---- THE THREE SHEETS, READ END TO END -----------------------------

   WHAT CHANGED ON 6 DECEMBER. He settled the three sheet formats he
   will keep, and two of them gained a column: Inbound gained Vendor,
   Outbound gained Issued By. Return From Site has neither a WH nor a
   Reservation column, because a return does not come from a warehouse
   and carries no reservation, and three of its columns - Returned by,
   WH location, Notes - are empty in his file.

   NONE OF THAT NEEDED A CODE CHANGE, which is worth writing down
   rather than discovering again. impNorm flattens a header to letters
   and digits with single spaces, so "Inbound  Date" with two spaces
   and "Inbound Date" with one are the same column; Vendor, Issued By,
   WH location and Notes were already names the reader knew; and a
   column the sheet does not have is left empty rather than refused.
   What was missing was the assertion that the formats parse as wholes.

   WHY END TO END AND NOT PER NAME. The block above already checks that
   every name the dialog prints is one impField accepts. That is not
   the same question. The bug that actually cost a day was a column
   SLIDING - every value read one place to the left, so reservations
   arrived as codes and codes as descriptions, and no name was wrong
   anywhere. So these assertions put a known value in every column of
   the real header row and check each one comes out of the field it was
   put into. A slide of one moves all of them and cannot pass.

   HIS FILES ARE NOT IN HERE. The header rows are read from IMP_HEADERS
   in the page, so they cannot drift from what the dialog prints, and
   every value in the body rows is synthetic - reserved site, reserved
   code, reserved reservation number. */
{
  const H = grab(/const IMP_HEADERS=\{[\s\S]*?\n\};/, 'IMP_HEADERS');
  const HEADERS = new Function(H + '; return IMP_HEADERS;')();

  /* one known value per column name, so each can be traced to a field */
  const CELL = {
    'Site ID': 'ZZ0041', 'Site Name': 'Synthetic site forty one',
    'Inbound Date': '2026-12-01', 'Outbound Date': '2026-12-01',
    'Vendor': 'ZZ Synth Vendor', 'Project': 'ZZ Synth D1',
    'Received by': 'ZZ Receiver', 'Returned by': 'ZZ Returner',
    'Issued By': 'ZZ Issuer', 'Requested by': 'ZZ Requester', 'Receiver': 'ZZ Receiver',
    'WH': 'ZZWH', 'Reservation No/Box No': '1700041', 'Reservation No': '1700041',
    'Material Code': '1000000861', 'Description': 'ZZ_PWR_CABLE_SYNTH',
    'UOM': 'M', 'Qty': '320', 'SN': '', 'Condition': 'Faulty',
    'WH location': 'DY-01', 'Notes': 'synthetic row'
  };
  const WANT = {
    'Site ID': 'site', 'Site Name': 'siteName', 'Inbound Date': '_date',
    'Outbound Date': '_date', 'Vendor': '_vendor', 'Project': '_project',
    'Received by': '_receiver', 'Returned by': '_receiver', 'Issued By': '_issuedBy',
    'Requested by': '_requestedBy', 'Receiver': '_receiver', 'WH': '_wh',
    'Reservation No/Box No': 'res', 'Reservation No': 'res', 'Material Code': 'code',
    'Description': 'name', 'UOM': 'uom', 'Qty': 'qty', 'SN': 'sn',
    'Condition': 'cond', 'WH location': 'loc', 'Notes': 'remarks'
  };

  for (const kind of ['GRN', 'SRN', 'OBN', 'TP']) {
    console.log('\n--- the ' + kind + ' sheet, header to field ---');
    const head = HEADERS[kind];
    MC.clear();
    /* row 1 header, row 2 the counts row his exports carry, row 3 the
       first real row - which is the shape he asked for and the shape
       the dialog promises */
    const counts = head.map(() => '97');
    const body = head.map(h => CELL[h] ?? '');
    const plan = impPlan([head, counts, body]);
    is(kind + ' header is recognised as a header', plan.header, true);
    is(kind + ' has no unrecognised column', plan.ignored, []);
    is(kind + ' skips the counts row at 2', plan.counts, 1);
    const rows = impRows(plan);
    is(kind + ' leaves exactly the row at 3', rows.length, 1);
    const r = rows[0];
    for (const h of head) {
      if (CELL[h] === '' || CELL[h] == null) continue;
      const field = WANT[h];
      is(kind + ' "' + h + '" lands in ' + field,
         String(r[field] ?? ''), h === 'Qty' ? '320' : String(CELL[h]));
    }
    is(kind + ' made no drum of it', r.drum ?? null, null);
  }

  console.log('\n--- what the return sheet does NOT have ---');
  {
    /* no warehouse, no reservation, and three columns he leaves empty.
       A missing column must be empty and harmless; an empty cell must
       not take the row down with it. */
    MC.clear();
    const head = HEADERS.SRN;
    is('the return format carries no WH column', head.includes('WH'), false);
    is('nor a reservation column', head.some(h => /Reservation/.test(h)), false);
    const body = head.map(h => (['Returned by', 'WH location', 'Notes'].includes(h) ? '' : (CELL[h] ?? '')));
    const plan = impPlan([head, head.map(() => '97'), body]);
    is('it still parses clean', plan.ignored, []);
    const r = impRows(plan)[0];
    is('the row survives its three empty columns', !!r, true);
    is('the warehouse comes out empty, not guessed', r._wh, '');
    is('the reservation comes out empty too', r.res, '');
    is('returned-by is empty rather than invented', r._receiver, '');
    is('the bin is empty', r.loc, '');
    is('and the remarks are empty', r.remarks, '');
    is('while everything it DOES carry is still read',
       [r.site, r.code, r.name, r.uom, r.qty, r.cond, r._date, r._project],
       ['ZZ0041', '1000000861', 'ZZ_PWR_CABLE_SYNTH', 'M', 320, 'Faulty', '2026-12-01', 'ZZ Synth D1']);
  }

  console.log('\n--- the two spellings of his date column are one column ---');
  {
    /* his earlier export writes "Inbound  Date" with two spaces and the
       settled format writes one. Both must be the date, and a test is
       cheaper than finding out from 1,200 rows filed under today. */
    is('one space', impField('Inbound Date'), 'date');
    is('two spaces', impField('Inbound  Date'), 'date');
    is('a trailing space', impField('Inbound Date '), 'date');
    is('shouting', impField('INBOUND DATE'), 'date');
    is('and the outbound one, the same way', impField('Outbound  Date'), 'date');
    is('Vendor is known', impField('Vendor'), 'vendor');
    is('Issued By is known', impField('Issued By'), 'issuedBy');
    is('and is not mistaken for the receiver', impField('Issued By') === 'receiver', false);
    is('WH location is the bin, not the warehouse', impField('WH location'), 'loc');
    is('while WH on its own is the warehouse', impField('WH'), 'wh');
  }
}

/* ---- AND THE OTHER HALF OF IT IS IN THE DATABASE -------------------

   The block above proves the PAGE sends one item per sheet row. It
   cannot prove what the database does with one. wh_add_inbound_line is
   the only thing that books an inbound item, and if it ever looped - on
   a quantity, on a drum count, on anything - one item sent would become
   several items held, and every assertion above would still be green.

   That is the vector a client-side test cannot see, so it is read here
   from the last definition of the function, which is the one the
   database has. One insert, no loop, no generate_series. */
{
  const SQLDIR = path.join(__dirname, '..', '..', 'supabase');
  const sqlFiles = fs.readdirSync(SQLDIR).filter(f => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  const lastSql = fn => {
    let body = null, from = null;
    for (const f of sqlFiles) {
      const m = fs.readFileSync(path.join(SQLDIR, f), 'utf8').replace(/\r/g, '')
        .match(new RegExp('create or replace function ' + fn + '\\([^)]*\\)[\\s\\S]*?\\$\\$;', 'i'));
      if (m) { body = m[0]; from = f; }
    }
    return { body, from };
  };
  const strip = x => (x || '').replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').map(l => l.replace(/--.*$/, '')).join('\n');

  console.log('\n--- one item sent is one item booked ---');
  const al = lastSql('wh_add_inbound_line');
  const A = strip(al.body);
  is('wh_add_inbound_line was found', A.length > 200, true);
  console.log('  it lives in ' + al.from);
  is('it books exactly one item', (A.match(/insert into wh_items/g) || []).length, 1);
  is('and writes exactly one line against the note', (A.match(/insert into wh_lines/g) || []).length, 1);
  is('it does not loop', /\bloop\b/.test(A), false);
  is('nor generate a series of anything', /generate_series/.test(A), false);
  is('nor divide the quantity by anything', /\bq\s*\/|\/\s*q\b/.test(A), false);
  is('the quantity it books is the quantity it was given',
     /q := coalesce\(nullif\(it->>'qty',''\)::numeric, 1\)/.test(A), true);
  is('and nothing in it mentions a split', /split/i.test(A), false);

  /* the inbound note function calls it once per item in the payload and
     not once per unit of anything */
  const inb = strip(lastSql('wh_inbound').body);
  is('wh_inbound walks the items it was sent, one at a time',
     /for it in select \* from jsonb_array_elements\(p->'items'\) loop/.test(inb), true);
  is('and hands each to wh_add_inbound_line once',
     (inb.match(/wh_add_inbound_line\(/g) || []).length, 1);
  is('with a line number that counts items, not units',
     /ln := ln \+ 1;/.test(inb), true);
}

/* ---- THE SHEET IS THE KIND THE FORM IS -----------------------------

   HIS REPORT: "return from site cannot upload the excel, it used as
   new one". Choosing Return from site and then pressing Paste from
   Excel imported the sheet as a delivery.

   WHY. The button ran newInbound() before openImport, because
   openImport refuses when there is no form for the rows to land in.
   newInbound() builds a NEW STOCK form - that is the whole of what it
   does - so the kind was put back before the importer ever looked at
   it. impIsReturn was reading nIn.type correctly; the value had
   already been overwritten.

   This is the kind of defect that source-reading does not catch,
   because every piece of it is right on its own: newInbound creates a
   new inbound, openImport needs a form, impIsReturn reads the type.
   Only the order was wrong. So the assertions below run the sequence
   rather than describing it. */
{
  /* BOTH OF THESE CLOSE MID-LINE, so the \n} the other grabs in this
     file use does not end them - it runs on to the next function whose
     brace IS at column 0, which was openImport, and the real openImport
     then overrode the stub below and swallowed the call. The test failed
     loudly rather than passing on the wrong code, which is the only
     reason this is a note and not a bug. Each is ended on its own last
     statement instead. */
  const kindSrc = [
    grab(/function importInbound\(\)\{[^\n]*/, 'importInbound'),
    grab(/function impKind\(t\)\{[\s\S]*?drawImport\(\); \}/, 'impKind')
  ].join('\n');
  is('the two functions were lifted, and nothing else came with them',
     /function (openImport|drawImport|newInbound)\(/.test(kindSrc), false);

  const run = start => {
    const calls = [];
    const F = new Function('log',
      'let nIn = ' + JSON.stringify(start) + ';' +
      'function newInbound(){ log.push("newInbound"); nIn={type:"IN",rows:[{}]}; }' +
      'function openImport(){ log.push("openImport"); }' +
      'function keepHead(){ log.push("keepHead"); }' +
      'function drawInbound(){ log.push("drawInbound"); }' +
      'function drawImport(){ log.push("drawImport"); }' +
      'function setTimeout(f){ f(); }' +
      kindSrc +
      '; return { importInbound, impKind, get: () => nIn };')(calls);
    return { F, calls };
  };

  console.log('\n--- Paste from Excel keeps the kind that was chosen ---');
  {
    /* the sequence he described: a return form is open, and he reaches
       for the sheet */
    const { F, calls } = run({ type: 'RT', rows: [{}] });
    F.importInbound();
    is('the form is not rebuilt', calls.includes('newInbound'), false);
    is('the importer is opened', calls.includes('openImport'), true);
    is('and the kind is still Return from site', F.get().type, 'RT');
  }
  {
    /* and the same for new stock, so this is about not touching it
       rather than about preferring returns */
    const { F, calls } = run({ type: 'IN', rows: [{}] });
    F.importInbound();
    is('a new stock form is left alone too', calls.includes('newInbound'), false);
    is('and stays new stock', F.get().type, 'IN');
  }
  {
    /* an edit in progress was also being thrown away by the old button */
    const { F, calls } = run({ edit: 'TW-IBN-26-12-0001', type: 'IN', rows: [{ code: '1000000861' }] });
    F.importInbound();
    is('an open edit is not discarded', calls.includes('newInbound'), false);
    is('it is still the same note', F.get().edit, 'TW-IBN-26-12-0001');
    is('with its row still on it', F.get().rows.length, 1);
  }
  {
    /* with nothing open there is still nowhere for rows to land, so one
       is made - that part of the old behaviour was right */
    const { F, calls } = run(null);
    F.importInbound();
    is('with no form open, one is made', calls.includes('newInbound'), true);
    is('before the importer opens', calls.indexOf('newInbound') < calls.indexOf('openImport'), true);
    is('and it starts on new stock, as it always did', F.get().type, 'IN');
  }

  console.log('\n--- and the dialog can change it, so a cold open is not a trap ---');
  {
    const { F, calls } = run({ type: 'IN', rows: [{}] });
    F.impKind('RT');
    is('the kind changes', F.get().type, 'RT');
    is('the form behind is redrawn', calls.includes('drawInbound'), true);
    is('and so is the dialog', calls.includes('drawImport'), true);
    is('the header fields are kept first', calls.indexOf('keepHead') < calls.indexOf('drawInbound'), true);
  }
  {
    const { F, calls } = run({ edit: 'TW-IBN-26-12-0001', type: 'IN', rows: [{}] });
    F.impKind('RT');
    is('a filed note being edited cannot change kind', F.get().type, 'IN');
    is('and nothing is redrawn over it', calls.length, 0);
  }
  {
    const { F, calls } = run({ type: 'RT', rows: [{}] });
    F.impKind('RT');
    is('choosing the kind it already is does nothing', calls.length, 0);
  }
  {
    const { F, calls } = run(null);
    F.impKind('RT');
    is('and with no form at all it does nothing rather than throwing', calls.length, 0);
  }

  console.log('\n--- the button and the dialog, in the page ---');
  {
    const html = fs.readFileSync(path.join(__dirname, '..', 'warehouse', 'index.html'), 'utf8');
    is('the button calls importInbound', /onclick="importInbound\(\)"/.test(html), true);
    is('and no longer rebuilds the form first',
       /newInbound\(\);setTimeout\(openImport/.test(html), false);

    is('the dialog offers the two kinds', /onclick="impKind\(\\'IN\\'\)/.test(src), true);
    is('both of them', /onclick="impKind\(\\'RT\\'\)/.test(src), true);
    is('only while the note is unfiled', /nIn&&!nIn\.edit/.test(src), true);
    /* the paste has to survive the redraw the toggle causes, or
       switching kind would silently empty the box IMP still holds */
    is('the textarea is drawn with what was pasted',
       /resize:vertical">'\+esc\(\(IMP&&IMP\.text\)\|\|''\)\+'<\/textarea>/.test(src), true);
    is('and the preview is recomputed after the rebuild',
       /if\(IMP&&\(IMP\.text\|\|IMP\.grid\)\) impScan\(\);/.test(src), true);
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
