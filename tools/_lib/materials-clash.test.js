/* materials-clash.test.js - a code on two sheets has two categories, and
   the upload must not pick one in silence.

     node tools/_lib/materials-clash.test.js

   WHY THIS EXISTS. He reported fibres typed as power. The code was not
   miscategorised on any sheet: it is on TWO sheets of the material
   workbook, Fibers and Power Mat, and the sheet a code sits on IS its
   category. collate() then chose - the first type it saw won, and the
   longest description won - and said nothing, so the catalogue ended up
   with one answer and no record that there had been two.

   48 of the 1,840 codes in that workbook are on more than one sheet.
   The merge still has to produce one row per code, so the tie-break
   stays; what it may not do is keep quiet. These assertions are about
   the keeping quiet.

   AND NOT GUESSING FROM THE NAME. A clash is recorded, never resolved.
   Nothing here reads a description and decides a fibre patch cord is
   really power, because "Fiber Clamp, 3-Fiber 3-Power Cable" is
   plausibly power and several fibre-named codes are legitimately typed
   IP. Those are his calls. A test that accepted a guess would be
   blessing exactly the behaviour this is here to stop.

   Codes are from the reserved synthetic range; nothing from the real
   workbook is in this file. */

const path = require('path');
const M = require(path.join(__dirname, '..', 'materials', 'materials.js'));

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

const rec = (code, desc, type, sheet) => ({ code: code, desc: desc, type: type, sheet: sheet, attrs: {} });

console.log('--- a code on one sheet is not a clash ---');
{
  const m = M.collate([rec('1000000801', 'Synthetic clamp', 'Civil', 'Civil')]);
  is('it merges to one row', m.length, 1);
  is('with the category its sheet gives it', m[0].type, 'Civil');
  is('and nothing is flagged', !!m[0].clash, false);
  is('clashes() finds none', M.clashes(m).length, 0);
}

console.log('\n--- the same code twice, agreeing, is still not a clash ---');
{
  const m = M.collate([
    rec('1000000802', 'Synthetic duct', 'PWR', 'Power Mat'),
    rec('1000000802', 'Synthetic duct', 'PWR', 'RRU PWR CA')]);
  is('two sheets saying the same thing agree', !!m[0].clash, false);
  is('and the row is unchanged', [m[0].type, m[0].desc], ['PWR', 'Synthetic duct']);
}

console.log('\n--- two categories for one code IS a clash ---');
{
  const m = M.collate([
    rec('1000000803', 'Synthetic patch cord', 'Fibers', 'Fibers'),
    rec('1000000803', 'Synthetic patch cord', 'PWR', 'Power Mat')]);
  const c = m[0].clash;
  is('it is flagged', !!c, true);
  is('both sheets are named', c.sheets, ['Fibers', 'Power Mat']);
  is('both categories are kept, with where each came from',
     c.type.map(x => x.value + '@' + x.sheet), ['Fibers@Fibers', 'PWR@Power Mat']);
  is('the descriptions agreed, so they are not reported', c.desc, null);
  /* THE TIE-BREAK IS STILL MADE - the upload needs one row - and what
     it chose is recorded beside the alternatives rather than replacing
     them. Reporting a conflict and then hiding the resolution would
     just move the silence. */
  is('and what it took is recorded', c.took.type, 'Fibers');
  is('which is what the row carries', m[0].type, 'Fibers');
  is('clashes() returns it', M.clashes(m).map(r => r.code), ['1000000803']);
}

console.log('\n--- two descriptions for one code is a clash too ---');
{
  const m = M.collate([
    rec('1000000804', 'Synthetic cable 70m', 'PWR', 'Power Mat'),
    rec('1000000804', 'Synthetic cable 70m, two core, black', 'PWR', 'RRU PWR CA')]);
  const c = m[0].clash;
  is('it is flagged even though the category agrees', !!c, true);
  is('the category is not reported, because it does not differ', c.type, null);
  is('both descriptions are kept', c.desc.length, 2);
  is('and the longest is the one taken', c.took.desc, 'Synthetic cable 70m, two core, black');
}

console.log('\n--- three sheets, and a mixed bag ---');
{
  const m = M.collate([
    rec('1000000805', 'Synthetic board', 'Fibers', 'Fibers'),
    rec('1000000805', 'Synthetic board rev B', 'IP', 'TNP_IP'),
    rec('1000000805', 'Synthetic board', 'Fibers', 'Ind FP'),
    rec('1000000806', 'Synthetic bracket', 'Civil', 'Civil')]);
  const c = m.find(r => r.code === '1000000805').clash;
  is('all three sheets are named', c.sheets, ['Fibers', 'TNP_IP', 'Ind FP']);
  is('the two distinct categories are kept, not three',
     c.type.map(x => x.value), ['Fibers', 'IP']);
  is('and the clean code beside it is untouched',
     !!m.find(r => r.code === '1000000806').clash, false);
  is('only the conflicted one is returned', M.clashes(m).map(r => r.code), ['1000000805']);
}

console.log('\n--- nothing in here resolves a clash by reading the name ---');
{
  /* a description that says "fiber" on a sheet that says power. The
     answer is "two answers", not "fibre". */
  const m = M.collate([
    rec('1000000807', 'Fiber Clamp, 3-Fiber 3-Power Cable', 'PWR', 'Power Mat'),
    rec('1000000807', 'Fiber Clamp, 3-Fiber 3-Power Cable', 'Fibers', 'Fibers')]);
  is('the word in the description decides nothing',
     m[0].clash.type.map(x => x.value), ['PWR', 'Fibers']);
  is('and the row still carries the first sheet read, not a guess', m[0].type, 'PWR');
}

console.log('\n--- the record keeps nothing it does not need ---');
{
  const m = M.collate([rec('1000000808', 'Synthetic panel', 'Civil', 'Civil')]);
  is('the working set is not left on the record', 'saw' in m[0], false);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
