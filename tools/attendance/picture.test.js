/* The exported picture's Note column.

   Every column in tablePicture stopped at 260px and anything longer was cut
   with an ellipsis. That is right for a location and wrong for the one
   column somebody writes a sentence into: a day's note is a site and a job,
   and the picture showed about thirty characters of it. The column said a
   note existed without saying what it was.

   wrapLines is what replaced the cut. These run it against a measurer whose
   widths are known exactly, so the assertions are about where it breaks and
   what it keeps - not about a font being installed.

   Notes here are invented. Real ones carry live site and job codes. */

const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
function is(what, got, want){
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b){ pass++; console.log('  ok    ' + what.padEnd(52) + ' ' + (a.length > 60 ? a.slice(0, 57) + '...' : a)); }
  else { fail++; console.log('  FAIL  ' + what.padEnd(52) + ' ' + a + '   want ' + b); }
}

/* ---- the page's own two functions, lifted ---- */
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
function lift(src, name){
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('no ' + name);
  let d = 0, started = false;
  for (let j = i; j < src.length; j++){
    if (src[j] === '{'){ d++; started = true; }
    else if (src[j] === '}'){ d--; if (started && d === 0) return src.slice(i, j + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const { clip, wrapLines } = new Function(
  lift(PAGE, 'clip') + '\n' + lift(PAGE, 'wrapLines') +
  '\nreturn { clip: clip, wrapLines: wrapLines };')();

/* A measurer where one character is one unit, so a width of 10 means ten
   characters. Nothing here depends on a real font being present. */
const g = { measureText: t => ({ width: String(t).length }) };

console.log('\nthe note column wraps');
{
  is('a short note is one line', wrapLines(g, 'Back to stores', 30, 3), ['Back to stores']);
  is('and nothing is an empty line', wrapLines(g, '', 30, 3), ['']);
  is('so is a missing note', wrapLines(g, null, 30, 3), ['']);

  /* THE WHOLE NOTE SURVIVES. This is the assertion the change exists for:
     every word that went in comes out, across however many lines it takes. */
  const note = 'Return materials to stores and sign the gate pass';
  const lines = wrapLines(g, note, 20, 3);
  is('it breaks on spaces', lines,
     ['Return materials to', 'stores and sign the', 'gate pass']);
  is('and loses not one word', lines.join(' '), note);
  is('no line is over the width', lines.every(l => l.length <= 20), true);

  /* PAST THE LAST LINE IT ADMITS IT. The ellipsis is still there, but it is
     the last resort rather than what happens to every note. */
  const long = 'one two three four five six seven eight nine ten eleven twelve';
  const cut = wrapLines(g, long, 12, 2);
  is('it stops at the line limit', cut.length, 2);
  is('and says so on the last line', /\u2026$/.test(cut[1]), true);
  is('what fits is still correct', cut[0], 'one two');

  /* A SITE CODE IS ONE WORD AND LONGER THAN THE COLUMN. It cannot break on
     a space, so it is cut by character instead of running past the edge. */
  const one = wrapLines(g, 'ZZ0101_Example_Terrace_Relocation_Return', 12, 3);
  is('a long single word is broken up', one.length > 1, true);
  is('no piece overflows', one.every(l => l.length <= 12), true);
  is('and the pieces are the word', one.join('').replace(/\u2026/g, '').length > 24, true);

  is('one line is allowed to be the only line',
     wrapLines(g, 'a b c d e f g h', 5, 1).length, 1);
  is('and it is clipped rather than dropped',
     /\u2026$/.test(wrapLines(g, 'a b c d e f g h', 5, 1)[0]), true);

  /* runs of whitespace are not blank lines */
  is('extra spaces do not make empty lines',
     wrapLines(g, 'Delgoda   WH', 20, 3), ['Delgoda WH']);
}

console.log('\nthe picture gives the note column room');
{
  is('the note column has its own wider cap',
     /Math\.min\(j === noteCol \? 430 : 260, Math\.ceil\(w\) \+ 22\)/.test(PAGE), true);
  is('the column is found by name, not by number',
     /const noteCol = x\.head\.indexOf\('Note'\);/.test(PAGE), true);
  is('rows are measured, not multiplied',
     /const y = rowYs\[i\], hRow = rowHs\[i\];/.test(PAGE), true);
  is('the old fixed-height row is gone',
     /const y = top \+ 40 \+ i \* rowH;/.test(PAGE), false);
  is('a wrapped note is drawn line by line',
     /noteLines\[i\]\.forEach\(\(ln, k\) => g\.fillText\(ln, cx \+ 6, y \+ 19 \+ k \* NOTE_LH\)\)/.test(PAGE), true);

  /* AND THE SPREADSHEET HAD THE SAME COLUMN TOO NARROW. */
  is('the Excel note column has room for a sentence',
     /\{wch:15\},\{wch:64\}\]/.test(PAGE), true);
  is('the 26-wide note column is gone',
     /\{wch:15\},\{wch:26\}\]/.test(PAGE), false);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
