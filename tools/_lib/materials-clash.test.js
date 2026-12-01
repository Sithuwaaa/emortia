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

console.log('\n--- two categories for one code IS a clash, while nobody has ruled ---');
{
  /* This used to use Fibers against Power Mat, which was the real
     example - the fibre patch cord he reported as typed PWR. He has
     since ruled on that pairing, so it is settled now and no longer a
     question; asserting that it still raises one would be asserting
     that his decision had not been applied. The invariant this block
     is for - two categories with nothing to choose between them get
     reported rather than picked quietly - is unchanged, so it is shown
     on a pairing nobody has ruled on. His pairings are asserted on
     their own, further down. */
  const m = M.collate([
    rec('1000000803', 'Synthetic patch cord', 'Jumpers', 'Jumpers'),
    rec('1000000803', 'Synthetic patch cord', 'Antenna', 'Antennas')]);
  const c = m[0].clash;
  is('it is flagged', !!c, true);
  is('both sheets are named', c.sheets, ['Jumpers', 'Antennas']);
  is('both categories are kept, with where each came from',
     c.type.map(x => x.value + '@' + x.sheet), ['Jumpers@Jumpers', 'Antenna@Antennas']);
  is('the descriptions agreed, so they are not reported', c.desc, null);
  /* THE TIE-BREAK IS STILL MADE - the upload needs one row - and what
     it chose is recorded beside the alternatives rather than replacing
     them. Reporting a conflict and then hiding the resolution would
     just move the silence. */
  is('and what it took is recorded', c.took.type, 'Jumpers');
  is('which is what the row carries', m[0].type, 'Jumpers');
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
  /* unranked sheets again, for the same reason as above: the point
     here is that three sheets are all named and repeated categories
     are not double-counted, and a ranked trio would settle instead of
     showing that */
  const m = M.collate([
    rec('1000000805', 'Synthetic board', 'Jumpers', 'Jumpers'),
    rec('1000000805', 'Synthetic board rev B', 'Antenna', 'Antennas'),
    rec('1000000805', 'Synthetic board', 'Jumpers', 'Com & Filters'),
    rec('1000000806', 'Synthetic bracket', 'Civil', 'Civil')]);
  const c = m.find(r => r.code === '1000000805').clash;
  is('all three sheets are named', c.sheets, ['Jumpers', 'Antennas', 'Com & Filters']);
  is('the two distinct categories are kept, not three',
     c.type.map(x => x.value), ['Jumpers', 'Antenna']);
  is('and the clean code beside it is untouched',
     !!m.find(r => r.code === '1000000806').clash, false);
  is('only the conflicted one is returned', M.clashes(m).map(r => r.code), ['1000000805']);
}

console.log('\n--- nothing in here resolves a clash by reading the name ---');
{
  /* A description that says "fiber" on a sheet that says something
     else. The answer comes from the sheets, never from the words - the
     real "Fiber Clamp, 3-Fiber 3-Power Cable" is plausibly power, and
     any rule reading that name would get it wrong.

     Shown on unranked sheets so that the sheets cannot answer either:
     what is left is the description, and it decides nothing. */
  const m = M.collate([
    rec('1000000807', 'Fiber Clamp, 3-Fiber 3-Power Cable', 'Jumpers', 'Jumpers'),
    rec('1000000807', 'Fiber Clamp, 3-Fiber 3-Power Cable', 'Antenna', 'Antennas')]);
  is('the word in the description decides nothing',
     m[0].clash.type.map(x => x.value), ['Jumpers', 'Antenna']);
  is('and the row still carries the first sheet read, not a guess', m[0].type, 'Jumpers');
  /* and where a sheet CAN answer, it is the sheet answering, not the
     word - the same description settles to the ranked sheet */
  const n = M.collate([
    rec('1000000808', 'Fiber Clamp, 3-Fiber 3-Power Cable', 'PWR', 'Power Mat'),
    rec('1000000808', 'Fiber Clamp, 3-Fiber 3-Power Cable', 'Civil', 'Civil')]);
  is('a ranked sheet answers regardless of what the name says', n[0].type, 'Civil');
}

console.log('\n--- capitalisation is not a disagreement ---');
{
  /* Four codes on TNP_IP carry the same description twice in different
     case. Comparing exactly made each of them a conflict on every
     upload, which is the fastest way to teach someone to stop reading
     the report - and the conflicts that matter would go with it. */
  const m = M.collate([
    rec('1000000830', 'Huawei_eSFP_1310_1G_10KM_SM', 'IP', 'TNP_IP'),
    rec('1000000830', 'HUAWEI_ESFP_1310_1G_10KM_SM', 'IP', 'TNP_IP')]);
  is('the same words in different case are one description', !!m[0].clash, false);
  is('and one of them is kept, as written rather than folded',
     ['Huawei_eSFP_1310_1G_10KM_SM', 'HUAWEI_ESFP_1310_1G_10KM_SM'].includes(m[0].desc), true);
  is('nothing is lower-cased on the way through',
     m[0].desc === m[0].desc.toLowerCase(), false);
}
{
  /* and a real difference is still a real difference */
  const m = M.collate([
    rec('1000000831', 'Synthetic cable 70m', 'IP', 'TNP_IP'),
    rec('1000000831', 'Synthetic cable 90m', 'IP', 'TNP_IP')]);
  is('different words are still reported', !!(m[0].clash && m[0].clash.desc), true);
  is('both are kept', m[0].clash.desc.length, 2);
}
{
  /* One code on that sheet has a blank description on one row and the
     real one on the other. Taking the real one is not a tie-break -
     there is nothing to break. (The code itself is live data and is
     not written here; identifiers.test.js caught it when it was.) */
  const m = M.collate([
    rec('1000000832', '', 'IP', 'TNP_IP'),
    rec('1000000832', 'Synthetic transceiver', 'IP', 'TNP_IP')]);
  is('a blank beside a description is not a conflict', !!m[0].clash, false);
  is('and the real one is what the row carries', m[0].desc, 'Synthetic transceiver');

  /* the same, in the other order, so it is not an accident of which
     row happened to be read first */
  const n = M.collate([
    rec('1000000833', 'Synthetic transceiver', 'IP', 'TNP_IP'),
    rec('1000000833', '', 'IP', 'TNP_IP')]);
  is('whichever way round the rows come', n[0].desc, 'Synthetic transceiver');
  is('and still no conflict', !!n[0].clash, false);
}

console.log('\n--- the record keeps nothing it does not need ---');
{
  const m = M.collate([rec('1000000808', 'Synthetic panel', 'Civil', 'Civil')]);
  is('the working set is not left on the record', 'saw' in m[0], false);
}

/* ====================================================================
   HIS ANSWERS, AS AN ORDER
   ====================================================================
   He went through all 48 codes that sit on two sheets and said which
   sheet should win each. Those answers are in the loader as a ranking
   of sheets rather than as a list of codes - a list of live material
   codes does not belong in a public repository, and a list would not
   cover the next code to land on two sheets.

   Every ruling he made is asserted below by its pairing. If anyone
   reorders SHEET_RANK, the pairing that changes is named here rather
   than discovered on the next upload.

   Checked against his real workbook when this went in: 33 codes
   settled, split 17 / 6 / 3 / 3 / 2 / 1 / 1 across these pairings,
   each taking the sheet he chose. The other 15 of his 48 involve
   "Material requirement" or "Ind FP", which the loader does not read. */
{
  const rec = (code, desc, type, sheet) => ({ code, desc, type, sheet, attrs: {} });
  /* one code, on two sheets, with that sheet's own category */
  const duel = (sheetA, typeA, sheetB, typeB) => {
    const m = M.collate([rec('1000000820', 'Synthetic part', typeA, sheetA),
                         rec('1000000820', 'Synthetic part', typeB, sheetB)]);
    return m[0];
  };

  console.log('\n--- the pairings he ruled on ---');
  const ruling = (a, ta, b, tb, want, why) => {
    const r = duel(a, ta, b, tb);
    is(a + ' + ' + b + ' -> ' + want + '   (' + why + ')', r.type, want);
    is('   and it is not reported as a question any more', !!(r.clash && r.clash.type), false);
    is('   but it IS recorded as settled', !!r.settled, true);
  };
  ruling('Power Mat', 'PWR', 'RRU PWR CA', 'RRU PWR', 'PWR', 'the cable-pieces sheet is a sub-list');
  ruling('Fibers', 'Fibers', 'TNP_IP', 'IP', 'Fibers', 'a patch cord is fibre wherever else it sits');
  ruling('Fibers', 'Fibers', 'Power Mat', 'PWR', 'Fibers', 'the one he reported');
  ruling('AP H & E SFP', 'H & E SFP', 'TNP_IP', 'IP', 'H & E SFP', 'the specific sheet wins');
  ruling('BBU', 'BBU', 'Power Mat', 'PWR', 'PWR', 'an earth cable is power material');
  ruling('Civil', 'Civil', 'Power Mat', 'PWR', 'Civil', 'a U-bolt is not power');
  ruling('Power Mat', 'PWR', 'TNP_IP', 'IP', 'PWR', 'a power cable is power');
  /* the two he ruled on that the loader never sees, kept so the order
     still matches his answer if those sheets are ever read */
  ruling('Fibers', 'Fibers', 'Material requirement', 'MR', 'Fibers', 'a requisition list is not a category');
  ruling('Radios', 'Radio', 'Material requirement', 'MR', 'Radio', 'same reason');
  ruling('Ind FP', 'IndFP', 'Material requirement', 'MR', 'IndFP', 'he picked one');

  console.log('\n--- and the order does not reach past what he decided ---');
  {
    /* two sheets he never ruled on stay a question */
    const r = duel('Jumpers', 'Jumpers', 'Antennas', 'Antenna');
    is('two unranked sheets are still reported', !!(r.clash && r.clash.type), true);
    is('and nothing claims to have settled them', !!r.settled, false);
    is('the first read still wins, as it always did', r.type, 'Jumpers');
  }
  {
    /* the export truncates descriptions, so it must never outrank a
       category sheet - it is deliberately absent from the ranking */
    is('the export is unranked', M.rankOf('table-export'), 0);
    is('and so is any sheet nobody has ruled on', M.rankOf('Jumpers'), 0);
    is('while a ranked one answers', M.rankOf('Fibers') > 0, true);
    is('lower really does win', M.rankOf('Civil') < M.rankOf('Power Mat'), true);
  }
  {
    /* a settled category does not silence a description difference -
       he ruled on categories, not on wording */
    const m = M.collate([
      rec('1000000821', 'Synthetic cable, long form', 'PWR', 'Power Mat'),
      rec('1000000821', 'Synthetic cable', 'RRU PWR', 'RRU PWR CA')]);
    is('the category is settled', m[0].type, 'PWR');
    is('and the differing descriptions are still raised',
       !!(m[0].clash && m[0].clash.desc), true);
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
