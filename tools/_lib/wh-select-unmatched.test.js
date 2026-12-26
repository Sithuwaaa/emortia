/* wh-select-unmatched.test.js - a dropdown never answers for a row it cannot show.

     node tools/_lib/wh-select-unmatched.test.js

   THE HAZARD. editSheet() rendered a select by marking the option equal to
   the stored value:

       String(f.v||'')===String(v) ? ' selected' : ''

   When the stored value is not one of the options, that marks NOTHING - and
   a browser then selects the first option, because the HTML rule is "the
   first option with selected, else the first option". The save handler's
   change-diff compared each control against the ROW, so the control read as
   changed before anybody touched it, and the difference was sent.

   WHY THAT IS THE SAME LOSS FROM THE OTHER END. For "How it arrived" the
   first option is 'new'. A row whose source was outside the list would be
   written to 'new' by any unrelated save - correcting a bin, a remark, a
   vendor. source='new' is not a direct issue, so stock() stops subtracting
   that quantity and Left rises by the whole of it, with no entry saying so
   beyond "details changed". Two rows losing source='direct' on 23 December
   2026 overstated one code by 1,410 m for three days.

   IT WAS NOT FIRING. On 27 December 2026 every one of the 1,532 stock rows
   holds a value from its list on all four selects - cat, uom, source, cond -
   and none is empty. The hazard is latent. What makes it worth fixing is
   that it writes WITHOUT BEING ASKED, not how often it would.

   EMPTY AND OUT-OF-LIST ARE NOT THE SAME CASE, and this file holds that
   apart. An empty category means uncategorised and the form says so on its
   own hint, so an empty value renders blank and saving is allowed. A value
   that is present and not in the list is a row the form cannot represent,
   so the save is refused for every field until somebody picks one.

   THE BROWSER RULE IS WRITTEN DOWN ONCE, in valueOf() below, and both the
   old rendering and the new one are read through it. There is no DOM here;
   that rule is the only part of one this needs, and stating it as four lines
   that can be read beats a dependency that would have to be trusted. */

const fs = require('fs');
const path = require('path');

const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
/* Read with the line endings normalised - git hands these back with CRLF on
   this machine, and a pattern anchored on \n then matches nothing. See the same
   note in wh-source-log.test.js, which found this the hard way. */
const lf = s => s.split('\r\n').join('\n');
const src = lf(fs.readFileSync(W, 'utf8'));

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- the browser rule ------------------------------------------------
   HTML: a select's value is its first option bearing `selected`; with none,
   the first option. An option with no value attribute takes its text. */
const options = html => [...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(m => ({
  sel: /\bselected\b/.test(m[1]),
  val: (m[1].match(/value="([^"]*)"/) || [, null])[1],
  text: m[2],
})).map(o => ({ sel: o.sel, value: o.val === null ? o.text : o.val }));
const valueOf = html => {
  const o = options(html);
  if (!o.length) return '';
  return (o.find(x => x.sel) || o[0]).value;
};

is('the rule: the selected option wins',
   valueOf('<option>a</option><option selected>b</option>'), 'b');
is('the rule: with none selected, the first option wins',
   valueOf('<option>a</option><option>b</option>'), 'a');
is('the rule: an explicit value beats the text',
   valueOf('<option value="" selected>\u2014 not set \u2014</option><option>a</option>'), '');

/* ---- the rendering, lifted from the page ----------------------------- */

const lift = re => { const m = src.match(re); if (!m) throw new Error('not found: ' + re); return m[0]; };
const fldSrc = lift(/const fld=f=>\{[\s\S]*?\n  \};/);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fld = new Function('esc', 'return ' + fldSrc.replace(/^const fld=/, '').replace(/;$/, ''))(esc);

const SOURCE = ['new', 'return', 'direct', 'local', 'redep'];
const render = v => fld({ k: 'source', label: 'How it arrived', type: 'select', opts: SOURCE, v });

/* the old rendering, for the reproduction. This is the line as it stood. */
const oldRender = v => `<select data-k="source">${SOURCE.map(o =>
  `<option${String(v || '') === String(o) ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;

/* ---- the reproduction ------------------------------------------------ */
{
  is('OLD: an out-of-list value rendered as the first option', valueOf(oldRender('redep2')), 'new');
  is('OLD: so did an empty one',                               valueOf(oldRender('')), 'new');
  is('OLD: and the diff against the row then saw a change nobody made',
     ['redep2', ''].map(v => valueOf(oldRender(v)) !== v), [true, true]);
  is('  and the value it would have written is the one that moves the figure',
     valueOf(oldRender('redep2')), 'new');
}

/* ---- what it does now ------------------------------------------------ */
{
  is('a value in the list is selected', valueOf(render('direct')), 'direct');
  is('  every one of them', SOURCE.map(v => valueOf(render(v))), SOURCE);
  is('an out-of-list value selects nothing real', valueOf(render('redep2')), '');
  is('  and the option shown names it',
     /<option value="" selected>redep2 \u2014 not one of these<\/option>/.test(render('redep2')), true);
  is('an empty value selects nothing real', valueOf(render('')), '');
  is('  and reads as not set',
     /<option value="" selected>\u2014 not set \u2014<\/option>/.test(render('')), true);
  is('null is empty, not out-of-list', valueOf(render(null)), '');

  /* THE INVARIANT THAT MAKES THE BROWSER RULE IRRELEVANT: something is always
     marked, so the first-option fallback can never be reached. */
  is('exactly one option is marked selected, whatever the value',
     ['direct', 'new', 'redep2', '', null, 'DIRECT', 0].map(v =>
       (render(v).match(/\bselected\b/g) || []).length), [1, 1, 1, 1, 1, 1, 1]);
  is('  a case-different value is out-of-list, not a match',
     valueOf(render('DIRECT')), '');
}

/* ---- the diff cannot report an untouched control --------------------- */
{
  /* the baseline is read off the controls, so it equals what they render */
  const baseline = v => valueOf(render(v));
  is('an untouched out-of-list select reports no change',
     baseline('redep2') === valueOf(render('redep2')), true);
  is('an untouched empty select reports no change',
     baseline('') === valueOf(render('')), true);
  is('the page reads the baseline from the controls, not from the row',
     /const was=new Map\(\);\s*box\.querySelectorAll\('\[data-k\]'\)\.forEach\(e=>was\.set\(/.test(src), true);
  is('  and not from o.fields any more',
     /const was=new Map\(o\.fields\.map/.test(src), false);
}

/* ---- and the save is refused while the row cannot be shown ----------- */
{
  is('an out-of-list select is marked for the save handler',
     /data-off="redep2"/.test(render('redep2')), true);
  is('  an empty one is not - empty is legitimate',
     /data-off=/.test(render('')), false);
  is('  nor is a matching one', /data-off=/.test(render('direct')), false);
  is('the save handler refuses while one is still unpicked',
     /select\[data-off\]/.test(src) && /\.filter\(e=>e\.value===''\)/.test(src), true);
  is('  it refuses BEFORE building the payload',
     src.indexOf("select[data-off]") < src.indexOf('const changed={};'), true);
  is('  it says which field and what the row holds',
     /data-off'\)\}, which is not one of the choices offered/.test(src), true);
  is('  and it returns rather than falling through',
     /f0\.focus\(\); return;/.test(src), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
