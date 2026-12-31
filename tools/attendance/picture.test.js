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

console.log('\nthe export can pick some of the team');
{
  /* whoWords and pickedPeople decide what the caption says and which rows
     the sheet gets. Both are lifted and run against a stand-in roster. */
  const mk = src => new Function('PEOPLE', 'XWHOM', 'XWHO', 'XPICK',
    lift(src, 'pickedPeople') + '\n' + lift(src, 'whoWords') +
    '\nreturn { pickedPeople: pickedPeople, whoWords: whoWords };');
  const F2 = mk(PAGE);
  const roster = [{ id:'z1', name:'Ama' }, { id:'z2', name:'Ben' }, { id:'z3', name:'Cal' },
                  { id:'z4', name:'Dee' }, { id:'z5', name:'Eve' }];
  const at = (whom, pick, who) => F2(roster, whom, who || '', pick || []);

  is('nobody picked says so', at('some', []).whoWords(), 'Nobody picked yet');
  is('and the sheet would be empty', at('some', []).pickedPeople().length, 0);

  /* A FEW READ BETTER AS NAMES. "3 of 5 people" is a number to go and check;
     the names are the answer. */
  is('one is named',        at('some', ['z2']).whoWords(), 'Ben');
  is('three are named',     at('some', ['z1','z2','z3']).whoWords(), 'Ama, Ben, Cal');
  is('four become a count', at('some', ['z1','z2','z3','z4']).whoWords(), '4 of 5 people');

  /* PICKING EVERYBODY IS THE WHOLE TEAM, and should say the same thing the
     whole-team button says rather than "5 of 5". */
  is('all of them is the team',
     at('some', ['z1','z2','z3','z4','z5']).whoWords(), 'The whole team');

  /* AN ID LEFT BEHIND BY SOMEBODY TAKEN OFF THE ROSTER MUST NOT EXPORT.
     The selection is ids, so this is the case that would otherwise put a
     ghost row in the sheet - or crash reading a name off undefined. */
  const stale = at('some', ['z2', 'gone-from-the-roster']);
  is('a stale id is dropped', stale.pickedPeople().map(p => p.name), ['Ben']);
  is('and is not counted',    stale.whoWords(), 'Ben');

  /* the order is the roster's, not the order they were clicked in */
  is('the picked come out in roster order',
     at('some', ['z4','z1','z3']).pickedPeople().map(p => p.name), ['Ama','Cal','Dee']);

  /* the other two modes are untouched */
  is('the whole team still says so', at('team', []).whoWords(), 'The whole team');
  is('one person is that person',    at('person', [], 'z3').whoWords(), 'Cal');
  is('and falls back to the first',  at('person', [], 'nobody').whoWords(), 'Ama');
  is('an empty roster does not throw',
     F2([], 'person', '', []).whoWords(), 'Nobody on the roster');
}

console.log('\nthe picker is wired to the panel');
{
  /* renamed 30 Dec at Sithara's ask: The Whole Team, One Person, Custom -
     the keys behind them are unchanged, so the export reads the same */
  is('there is a third choice',
     /\[\['team','The Whole Team'\],\['person','One Person'\],\['some','Custom'\]\]/.test(PAGE), true);
  is('custom is a drop-down with a tick per name',
     /aria-multiselectable="true"/.test(PAGE) && /data-xm="' \+ esc\(p\.id\)/.test(PAGE), true);
  /* a crew heading takes the whole crew - as far as the search shows it */
  is('a crew heading takes the whole crew',
     /const ids = PEOPLE\.filter\(p => A\.crewOfPerson\(p\) === cr\.dataset\.xmcrew &&/.test(PAGE), true);
  is('a crew already in comes out again',
     /if \(all\) XPICK = XPICK\.filter\(id => ids\.indexOf\(id\) < 0\);/.test(PAGE), true);
  is('the caption says who as well as when',
     /esc\(whoWords\(\)\) \+ '<\/b> \\u00b7 ' \+ esc\(span\.words\)/.test(PAGE), true);
  is('and keeps saying it as people are ticked',
     /esc\(whoWords\(\)\) \+ '<\/b> \\u00b7 ' \+ esc\(exportSpan\(\)\.words\)/.test(PAGE), true);
  is('both buttons are off with nobody picked',
     /const none = XWHOM === 'some' && !pickedPeople\(\)\.length;/.test(PAGE), true);
  is('the export reuses the team sheet',
     /const x = A\.rangeTeamRows\(folk, r\.records, leave, span\.from, span\.to,/.test(PAGE), true);
  is('and refuses an empty selection',
     /if \(!folk\.length\)\{ toast\('Pick at least one person'\); return; \}/.test(PAGE), true);

  /* THE CREW BUTTON USES THE THEME'S ACCENT, not a tint of an undefined
     variable - --accentRGB is empty in this tool, so the fallback painted a
     pink chip inside a teal page. */
  is('the crew button takes the accent itself',
     /\.xp-crew\.on\{border-color:var\(--accent\);background:var\(--accent\);color:var\(--accent-ink\)\}/.test(PAGE), true);
  is('and not the tint that falls back to pink',
     /\.xp-crew\.on\{[^}]*accentRGB/.test(PAGE), false);
}


console.log('\nthe pictures chosen 31 Dec');
{
  is('one person opens with the E1 ring', /ringPicture\(g, 28, 106, 150, t, dayRows\.length\);/.test(PAGE), true);
  is('day off and holiday share one tile', /'not working', PIC\.D, 1, 1, 2\]/.test(PAGE), true);
  is('the person picture carries no locations', /row\.filter\(\(v, j\) => j !== 3 && j !== 5\)/.test(PAGE), true);
  is('the status column is found by name', /const stCol = Math\.max\(0, x\.head\.indexOf\('Status'\)\);/.test(PAGE), true);
  is('the team picture is the grid and the days', /showPicture\(teamDaysPicture\(T, x\.title\)/.test(PAGE), true);
  is('a day off is a leave type', /'No pay','Day off'\]/.test(PAGE), true);
  is('and draws as OFF', /t === 'OFF' \? 'D'/.test(PAGE), true);
}

console.log('\nday off and night shift on the sheet (N1)');
{
  is('the row menu marks a day off', /it\('data-doff', r\.id,/.test(PAGE), true);
  is('and adds a night shift', /it\('data-nighton', r\.id, 'Add a night shift'/.test(PAGE), true);
  /* \r?\n, not \n: this is the one assertion in the file matched against the
     page's bytes across a line break, and the checkout decides what those
     bytes are. core.autocrlf=true gives CRLF on Windows, so \n alone went red
     here while staying green on CI's Linux clone forever - a guard that can
     only fail on the one machine the work is done on teaches you to stop
     trusting a local red. \r?\n asserts the same thing either way: on LF it
     matches strictly less than \n did, on CRLF it matches what is there. */
  is('a night line opens under the row', /rowMenu\(r\) \+ workLine\(r\) \+\r?\n      '<\/div>' \+ nightLine\(r\);/.test(PAGE), true);
  is('night times are typed as night stamps', /attendManual\(DAY, kind, b\.dataset\.nadd, at, by, true\)/.test(PAGE), true);
  is('night marks ride with the leave marks', /LEAVE\.concat\(NIGHTS\)/.test(PAGE), true);
  is('the dashboard puts a moon on a night', /c\.t \+= '<i class="dsh-moon"/.test(PAGE), true);
  is('a day off is slate on the dashboard', /t:'OFF', tip:tip \+ 'Day off'/.test(PAGE), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
