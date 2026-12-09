/* wh-import-date.test.js - an import of many notes takes the date he
   chose, or the dates in the sheet, and says which.

     node tools/_lib/wh-import-date.test.js

   WHAT WENT WRONG. He asked for 97 site returns dated 2026-12-01 and
   got notes dated from 2025-10-23 to 2026-12-08 - the dates in the
   sheet. Of the two things that could have been, it was the second:
   the override was not overwritten by the grouping, it was never read.

   impApply has two paths. ONE note lands in the open form, and there
   the form already wins: "if(IMP.lift.date && !nIn.date)" only fills a
   date in when the form has none. SEVERAL notes return to impFileNotes
   before that line is reached, and impFileNotes builds each payload
   from impInPayload(grp), which takes grp.date || today(). nIn.date is
   not named anywhere on that path. A 97-row sheet is always the second
   path, so the date on the form in front of him had no bearing on it.

   AND THE FORM'S OWN DATE FIELD CANNOT BE PROMOTED INTO THE JOB, which
   is why this is a control of its own rather than a cleverer reading
   of one that exists. The field renders as value="${nIn.date||today}"
   and keepHead() copies the box back into nIn.date on every redraw, so
   a date he typed and a date he never touched are the same value. Had
   the multi-note path simply read nIn.date, the first GRN import would
   have filed 1,215 rows of history under today.

   Both importers group BY date, so the override is applied to the rows
   before grouping - which also merges rows that differed only by date.
   That is asserted here, because going from 97 notes to 9 is not
   something to discover after the fact. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const page = fs.readFileSync(path.join(ROOT, 'tools', 'warehouse', 'warehouse.js'), 'utf8')
  .replace(/\r/g, '');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};
const grab = (re, what) => {
  const m = page.match(re);
  if (!m) { console.log('FAIL could not lift ' + what); process.exit(1); }
  return m[0];
};
/* prose about what the code does not do must not read as code that
   does it - the block above impSetOneDate names nIn.date in order to
   say the multi-note path never reads it */
const code = page.replace(/\/\*[\s\S]*?\*\//g, ' ')
                 .split('\n').map(l => l.replace(/^\s*\/\/.*$/, '')).join('\n');

const F = new Function([
  grab(/const today=\(\)=>[^\n]*/, 'today'),
  grab(/function impDate\(v\)\{[\s\S]*?\n\}/, 'impDate'),
  grab(/function impOneDate\(st\)\{[^\n]*/, 'impOneDate'),
  grab(/function impSetOneDate\(st,rescan,on,v\)\{[\s\S]*?\n\}/, 'impSetOneDate'),
  grab(/function impOneDateNote\(st,notes\)\{[\s\S]*?\n\}/, 'impOneDateNote'),
  grab(/const impInKey=r=>impIsReturn\(\)[\s\S]*?join\('\|'\);/, 'impInKey'),
  grab(/function impInGroups\(rows\)\{[\s\S]*?\n\}/, 'impInGroups'),
  "const $=()=>null;",
  "const esc=s=>String(s);",
  "let RT=true; const impIsReturn=()=>RT;",
  "return {today,impDate,impOneDate,impSetOneDate,impOneDateNote,impInGroups,setRT:v=>{RT=v}};"
].join('\n'))();

const sheetRows = () => [
  { site: 'ZZ0001', _date: '2025-10-23', code: '1000000201', qty: 2 },
  { site: 'ZZ0001', _date: '2026-09-08', code: '1000000201', qty: 1 },
  { site: 'ZZ0002', _date: '2026-11-14', code: '1000000202', qty: 3 },
  { site: 'ZZ0002', _date: '2026-12-08', code: '1000000202', qty: 1 },
  { site: 'ZZ0001', _date: '2026-12-08', code: '1000000203', qty: 50 }
];

console.log('--- off, every note keeps the date on its own rows ---');
{
  const st = { oneDate: '', rows: sheetRows() };
  F.impOneDate(st);
  is('no row is touched', st.rows.map(r => r._date),
     ['2025-10-23', '2026-09-08', '2026-11-14', '2026-12-08', '2026-12-08']);
  const g = F.impInGroups(st.rows);
  is('and the sheet makes five notes, one per date and site', g.length, 5);
  is('the preview says nothing about a single date', F.impOneDateNote(st, 5), '');
}

console.log('\n--- on, the sheet\'s dates are not used ---');
{
  const st = { oneDate: '2026-12-01', rows: sheetRows() };
  F.impOneDate(st);
  is('every row carries the date he chose',
     [...new Set(st.rows.map(r => r._date))], ['2026-12-01']);
  const g = F.impInGroups(st.rows);
  is('so what differed only by date is now one note, and the sites still are not',
     g.length, 2);
  is('and every note carries it', [...new Set(g.map(x => x.date))], ['2026-12-01']);
  is('the sites survive the merge', g.map(x => x.site).sort(), ['ZZ0001', 'ZZ0002']);
  is('and the rows are all still there', g.reduce((a, x) => a + x.rows.length, 0), 5);

  const note = F.impOneDateNote(st, 2);
  is('the preview says which date', /every note filed under <b>2026-12-01<\/b>/.test(note), true);
  is('and that the sheet\'s own dates are not used',
     /the dates in the sheet are not used/.test(note), true);
  is('and warns that notes were merged, when more than one survived',
     /differed only by date/.test(note), true);
  is('a single note has nothing to merge, so it is not warned about',
     /differed only by date/.test(F.impOneDateNote(st, 1)), false);
}

console.log('\n--- the control only takes a real date ---');
{
  const st = { oneDate: '', rows: [] };
  F.impSetOneDate(st, () => {}, true);
  is('ticking it starts from today', st.oneDate, F.today());
  F.impSetOneDate(st, () => {}, null, '2026-12-01');
  is('and then takes what is typed', st.oneDate, '2026-12-01');
  F.impSetOneDate(st, () => {}, null, 'not a date');
  is('something that is not a date clears it rather than being filed', st.oneDate, '');
  F.impSetOneDate(st, () => {}, false);
  is('unticking clears it', st.oneDate, '');

  let scans = 0;
  F.impSetOneDate(st, () => { scans++; }, true);
  F.impSetOneDate(st, () => { scans++; }, null, '2026-12-01');
  is('every change rescans, so the preview is never stale', scans, 2);
  is('and it does not throw with no state at all',
     (() => { try { F.impSetOneDate(null, () => {}, true); return 'fine'; } catch (e) { return 'threw'; } })(),
     'fine');
}

console.log('\n--- the override is applied before the grouping, not after ---');
{
  /* this is the whole reason it sets r._date rather than grp.date: the
     key is built from the row's date, so a payload-level override
     would date the notes correctly and still file 97 of them */
  const scan = grab(/function impScan\(\)\{[\s\S]*?\n\}/, 'impScan');
  const oneAt = scan.indexOf('impOneDate(IMP)');
  const groupAt = scan.indexOf('impInGroups(IMP.rows)');
  is('impScan overrides the rows', oneAt > -1, true);
  is('and it does so before it groups them', oneAt < groupAt, true);

  const oscan = grab(/function impoScan\(\)\{[\s\S]*?\n\}/, 'impoScan');
  is('the outbound import does the same', oscan.indexOf('impOneDate(IMPO)') > -1, true);
  is('and also before grouping',
     oscan.indexOf('impOneDate(IMPO)') < oscan.indexOf('impOutGroups(IMPO.rows)'), true);
}

console.log('\n--- and the diagnosis itself, so it cannot quietly come back ---');
{
  const apply = grab(/async function impApply\(\)\{[\s\S]*?\n\}/, 'impApply');
  is('impApply still hands a multi-note sheet to impFileNotes',
     /if\(\(IMP\.groups\|\|\[\]\)\.length>1\) return impFileNotes\(\);/.test(apply), true);
  is('and it does so before the line that reads the form\'s date',
     apply.indexOf('return impFileNotes()') < apply.indexOf('nIn.date'), true);

  const payload = grab(/function impInPayload\(grp\)\{[\s\S]*?\n\}/, 'impInPayload');
  is('the multi-note payload dates a note from its group, never from the form',
     /nIn\./.test(payload), false);
  is('and the group is where the chosen date has arrived by then',
     /date:grp\.date\|\|today\(\)/.test(payload), true);

  /* the field that cannot be the signal, and why - if either of these
     changes, nIn.date becomes readable and this control could go */
  is('the inbound date box still renders today when the form has none',
     /value="\$\{nIn\.date\|\|today\}"/.test(page), true);
  is('and keepHead still copies the box back whether or not he touched it',
     /'nDate:date'/.test(code), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
