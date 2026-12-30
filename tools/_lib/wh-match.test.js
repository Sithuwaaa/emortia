/* wh-match.test.js - the one matcher both halves of the Find box use.

     node tools/_lib/wh-match.test.js

   WHAT IT GUARDS. tools/_lib/wh-match.js decides whether the words somebody
   typed name a given warehouse row. Before it existed the list that drops
   down while you type did one substring test with the whole typed string,
   so "Do we have RRU5909?" matched nothing while the row sat on the shelf,
   and the box said "Nothing matches" about material it was holding. These
   assertions hold the rule in place:

     - a question around a name still finds the name
     - the words may come in any order
     - a plural finds the singular
     - every term must be present: one word that is not there fails the row
     - a term under three characters is dropped, not failed
     - two words typed apart are tried together, and that can only find
     - a near miss reaches what the warehouse does have, and nothing else
     - the question-word list holds no material words

   Every code and name below is invented. */
'use strict';
const path = require('path');
const fs = require('fs');
const M = require(path.join(__dirname, 'wh-match.js'));

let pass = 0, fail = 0;
function ok(what, cond) { if (cond) pass++; else { fail++; console.log('FAIL ' + what); } }

/* rows shaped like the real ones: separators nobody types the same way twice */
const RRU_A = 'VND_RRU7709_2100MHz_60W*2_4.3-10F*2';
const RRU_B = 'VND_RRU7703_850MHz_60W*2_4.3-10F*2';
const RRU_C = 'VND_RRU7710_880-960MHz_4T4R_4*60W';
const TAPE_R = 'Colour Tape - Red';
const TAPE_B = 'Colour Tape - Blue';
const TIE = 'Cable Tie 200mm Black';
const JUMP = 'Jumper_1/2"_4.3-10M_To_DINM_3m';
const ROWS = [RRU_A, RRU_B, RRU_C, TAPE_R, TAPE_B, TIE, JUMP];

const match = (q, text) => M.hit(M.terms(q), text);
const which = q => ROWS.filter(r => match(q, r));

console.log('--- the sentence the box could not answer ---');
ok('a bare name matches', match('RRU7709', RRU_A));
ok('the same name inside a question matches', match('Do we have RRU7709?', RRU_A));
ok('and so does a longer one', match('how many RRU7709 do we have left', RRU_A));
ok('the question alone matches nothing', !match('do we have any', RRU_A));
ok('a question with no terms in it finds no rows', which('do we have any').length === 0);

console.log('--- order, plurals and punctuation ---');
ok('words in the written order', match('colour tape red', TAPE_R));
ok('words in another order', match('red colour tape', TAPE_R));
ok('two of the three words', match('tape red', TAPE_R));
ok('a plural finds the singular', match('cable ties', TIE));
ok('and the singular still finds it', match('cable tie', TIE));
ok('separators in the name do not matter', match('rru7710 880 960mhz', RRU_C));
ok('nor do separators in the question', match('rru-7710', RRU_C));

console.log('--- every term must be there ---');
ok('red tape is not blue tape', !match('red tape', TAPE_B));
ok('blue tape is not red tape', !match('blue tape', TAPE_R));
ok('red tape picks out one row', which('red tape').length === 1 && which('red tape')[0] === TAPE_R);
ok('one word that is not there fails the row', !match('red tape 9mm', TAPE_R));
ok('a word from another row does not drag it in', !match('tape jumper', TAPE_R));

console.log('--- short words are dropped, not failed ---');
/* "a" and "of" would match most of the warehouse. A term that matches
   everything narrows nothing, so it is not allowed to be the reason a row
   is kept - and it must not be the reason one is thrown away either. */
ok('a two-letter word does not fail the row', match('a red tape', TAPE_R));
ok('and does not match on its own', which('a').length === 0);
const required = q => M.terms(q).filter(t => !t.pair);
ok('the floor is three characters', required('red tape').length === 2 && required('ab cd').length === 0);
/* and with nothing above the floor there is no question left to ask, so the
   pair guess "abcd" must not be allowed to answer one on its own */
ok('a question of only short words matches nothing', !match('ab cd', 'abcd whatever'));

console.log('--- two words typed apart ---');
ok('rru 7709 written apart still finds it', match('rru 7709', RRU_A));
/* the pair is a guess, so it may never be the reason a row is refused */
ok('a pair that matches nothing does not fail the row', match('red tape', TAPE_R));

console.log('--- near misses ---');
const VOCAB = [];
ROWS.forEach(r => M.words(r).forEach(w => { if (VOCAB.indexOf(w) < 0) VOCAB.push(w); }));
const didYouMean = M.near('rru7708', VOCAB).map(x => x.word);
ok('a name we do not hold is not matched', which('rru7708').length === 0);
ok('near: reaches the one that is one digit away', didYouMean.indexOf('rru7709') > -1);
ok('near: reaches the other one digit away', didYouMean.indexOf('rru7703') > -1);
ok('near: and the two digits away', didYouMean.indexOf('rru7710') > -1);
ok('near: nearest first', M.near('rru7708', VOCAB)[0].d === 1);
ok('near: does not reach an unrelated word', didYouMean.indexOf('tape') < 0 && didYouMean.indexOf('jumper') < 0);
ok('near: a word we do hold is not offered as a correction',
   M.near('rru7709', VOCAB).every(x => M.squash(x.word) !== 'rru7709'));
ok('near: nothing close enough gives nothing', M.near('zzqqwwx', VOCAB).length === 0);
ok('near: too short to guess at gives nothing', M.near('red', VOCAB).length === 0);

console.log('--- chips have to show what differs ---');
const TAPES = [TAPE_R, TAPE_B, 'Colour Tape - Black'];
const tapeLabels = M.distinguish(TAPES);
ok('the shared words come out of the label', tapeLabels.join('|') === 'Red|Blue|Black');
ok('and are handed back to head the question', M.common(TAPES) === 'colour tape');
const rrus = M.distinguish([RRU_A, RRU_B, RRU_C]);
ok('a set of codes reduces to what tells them apart', rrus.every(l => !/^VND /.test(l)));
ok('and keeps the part that does', rrus[0].indexOf('RRU7709') > -1 && rrus[1].indexOf('RRU7703') > -1);
ok('one name on its own is left alone', M.distinguish([TAPE_R])[0] === TAPE_R);
/* two rows can carry the same name under different codes - the warehouse has
   that today. Stripping the shared words would leave nothing, so the whole
   name comes back rather than an empty chip. */
ok('identical names keep their name', M.distinguish([TAPE_R, TAPE_R]).every(l => l === TAPE_R));
ok('nothing shared means nothing is stripped',
   M.distinguish(['Alpha one', 'Beta two']).join('|') === 'Alpha one|Beta two');

console.log('--- the question-word list is not an exemption list ---');
/* STOP exists to drop "do we have". The day a material name goes into it,
   that material becomes invisible to the box and nothing says so. */
const BANNED = ['tape', 'lug', 'tie', 'cable', 'rru', 'bbu', 'jumper', 'antenna', 'label',
                'connector', 'earth', 'bonding', 'sfp', 'fibre', 'fiber', 'red', 'blue', 'black'];
const leaked = BANNED.filter(w => M.STOP[w]);
ok('no material word is treated as a question word', leaked.length === 0);
if (leaked.length) console.log('  leaked: ' + leaked.join(', '));

console.log('--- it only decides, it never reaches out ---');
const src = fs.readFileSync(path.join(__dirname, 'wh-match.js'), 'utf8');
ok('no network call', !/fetch\s*\(|XMLHttpRequest|WebSocket/.test(src));
ok('no page access', !/document\.|window\.(?!WhMatch)/.test(src));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
