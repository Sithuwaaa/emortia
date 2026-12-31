/* season-date.test.js - the Owner page's date boxes must not show a guess
   that looks like a saved date.

     node tools/_lib/season-date.test.js

   WHAT WENT WRONG. A season whose date moves (a Poya, Eid, Easter) carries
   a month-day and a YEAR, and win() returns nothing for any other year. So
   once its year has gone by the season has no window at all, and the Owner
   page's two date boxes had nothing to put in them. They fell back to the
   same month-day in the CURRENT year, purely so the boxes were not empty.

   That fallback is a guess, and it was drawn exactly like a saved date. On
   1 January 2027 the Unduvap Poya panel said, at the same time:

     heading   23 DEC 2026        - the stored year, true
     pill      NEEDS 2027 DATE    - no upcoming window, true
     boxes     23/12/2027         - a guess, and the only part being read

   The owner read the boxes, saw 2027, and reasonably took the date to be
   set. It was not: nothing is written until the field CHANGES, and a field
   that already shows the wanted date is never changed. The page argued with
   itself and the wrong side won, because it was the side that looked like
   data entry.

   WHY THE GUESS STAYS. It is nearly always the right day to pick, and
   making the owner retype a date the page already worked out is worse than
   the bug. It is marked as a guess instead, and given a button, so a date
   that is agreed with can be saved without being re-picked.

   WHAT THIS FILE CHECKS, by running the page's own functions rather than
   by matching its source: a season whose year has gone by is marked and
   offered the button, a season whose year is set is drawn plainly, and the
   button carries a value the save path turns back into the right fields. */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const is = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok    ' + label); return; }
  fail++; console.log('  FAIL  ' + label + '\n        got  ' + a + '\n        want ' + b);
};

/* Pull the page's own functions out and run them. Matching the source with
   a regex would pass on code that no longer works; this fails on it. */
function grab(src, name){
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let d = 0, on = false;
  for (let j = i; j < src.length; j++){
    const c = src[j];
    if (c === '{'){ d++; on = true; } else if (c === '}'){ d--; if (on && !d) return src.slice(i, j + 1); }
  }
  return null;
}
/* datesOf is the SECOND md() in the file - the owner panel's own copy - so
   the index it is found from matters. Both are identical; either will do. */
function harness(src){
  const need = ['md', 'ruleDay', 'win', 'nextWin', 'iso', 'kindTxt', 'datesOf'];
  const got = {};
  need.forEach(n => { got[n] = grab(src, n); });
  const missing = need.filter(n => !got[n]);
  if (missing.length) throw new Error('index.html no longer defines: ' + missing.join(', '));
  return new Function(`
    var pad = function(n){ return String(n).length < 2 ? '0' + n : String(n); };
    ${got.md}
    ${got.ruleDay}
    ${got.win}
    ${got.nextWin}
    ${got.iso}
    ${got.kindTxt}
    var window = { EmSeason: { win: win, nextWin: nextWin } };
    ${got.datesOf}
    return datesOf;
  `)();
}

const PAGE = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const datesOf = harness(PAGE);

const NOW = new Date(2027, 0, 1, 12, 0, 0);
const field = (h, f) => (h.match(new RegExp('data-f="' + f + '" value="([^"]*)"')) || [])[1];
const stale = { key:'unduvap', name:'Unduvap Full Moon Poya', starts:'12-23', ends:'12-23',
                kind:'moves', year:2026, shown:true, color:'#ffe2a8' };
const set   = Object.assign({}, stale, { key:'pongal', starts:'01-15', ends:'01-15', year:2027 });
const fixed = { key:'xmas', name:'Christmas', starts:'12-01', ends:'01-07',
                kind:'fixed', year:null, shown:true, color:'#e87a94' };

console.log('\n  a season whose year has gone by');
{
  const h = datesOf(stale, NOW);
  is('the boxes still offer the likely day', field(h, 'starts'), '2027-12-23');
  is('but both are marked as a guess', (h.match(/class="gs"/g) || []).length, 2);
  is('and it says so in words', /not a saved date/.test(h), true);
  is('naming the year that is missing', /No 2027 date saved yet/.test(h), true);
  /* String(), not v: a missing button must FAIL these two, not throw and
     take the rest of the file with it - a guard that crashes reports
     nothing about the assertions it never reached. */
  const v = String((h.match(/data-act="usedate" data-v="([^"]*)"/) || [])[1] || '');
  is('a button carries the guess', v, '2027-12-23|2027-12-23');
  /* what onChange and the usedate handler both do to a value */
  is('which the save path reads as the right month-day', v.split('|').map(x => x.slice(5)), ['12-23', '12-23']);
  is('and as the right year', Number(v.split('|')[0].slice(0, 4)), 2027);
}

console.log('\n  a season whose year is set, and one that never moves');
{
  const h = datesOf(set, NOW);
  is('the saved date is drawn plainly', field(h, 'starts'), '2027-01-15');
  is('nothing is marked', /class="gs"/.test(h), false);
  is('and nothing is claimed about it', /not a saved date/.test(h), false);
  const f = datesOf(fixed, NOW);
  is('a fixed season spans the year end as it always did',
     field(f, 'starts') + '..' + field(f, 'ends'), '2026-12-01..2027-01-07');
  is('and is never called a guess', /class="gs"|not a saved date/.test(f), false);
}

console.log('\n  the page the site actually serves');
{
  const mirror = fs.readFileSync(path.join(ROOT, 'Emortia.html'), 'utf8');
  is('Emortia.html carries the same panel', mirror === PAGE, true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
