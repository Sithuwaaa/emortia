/* seasons-motion.test.js - the front page's seasons stand still for anyone who
   asked for no motion, and go on doing so when a scene is added.

     node tools/_lib/seasons-motion.test.js

   WHY THIS FILE EXISTS, and why it is not simply trusted to the one rule.

   The seasons script writes a scene's CSS into the head the first time that
   scene shows. That is the same shape as the stylesheet warehouse.js used to
   inject: CSS a script builds at runtime, which no stylesheet rule can be
   written against in advance and which media-override.test.js cannot see,
   because that file reads <style> and <link> and this does not exist until
   somebody opens the page on the right day.

   What holds it still is ONE rule, written once in the head:

     @media (prefers-reduced-motion:reduce){.hm-sz *{animation:none!important}}

   It was measured, not assumed - the four scenes were forced on in turn and
   the condition flipped on the live stylesheet: Christmas 12 animations to 0,
   Poya 52 to 0, Thai Pongal 51 to 0, National Day 214 to 0. The scenes carry
   no reduce rule of their own and need none.

   So this file does not re-check that the rule works. It checks the three
   things that would quietly stop it working, each of which is a thing somebody
   adding the fourth scene could do without noticing:

     1. the rule is still there, still marked, still inside the query
     2. the slots still carry hm-sz - the rule reaches scenes through that
        class and nothing else, and the class is in the markup, not the script
     3. a scene animates only INSIDE those slots, and never marks an animation

   (3) is the one with teeth. A scene that animates the pill or the caption is
   outside .hm-sz * and keeps moving; a scene that writes animation:...
   !important beats the rule outright, which is exactly how the warehouse tab
   bubble kept moving for months. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PAGES = ['index.html', 'Emortia.html'];

let pass = 0, fail = 0;
function is(what, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('ok   ' + what); }
  else { fail++; console.log('FAIL ' + what + '\n  got  ' + a + '\n  want ' + b); }
}

/* ---------------------------------------------------------------- the rule */

const BLANKET = /@media \(prefers-reduced-motion:reduce\)\{([^}]*\{[^}]*\})*[^}]*\}/g;

for (const page of PAGES) {
  const src = fs.readFileSync(path.join(ROOT, page), 'utf8');

  const rule = '@media (prefers-reduced-motion:reduce){.hm-sz *,.hm-szc span{animation:none!important}';
  is(page + ' still stops every scene, marked and inside the query',
    src.includes(rule), true);

  /* the rule reaches a scene only through this class, and it is in the markup:
     a slot that loses it goes on moving and nothing else would say so */
  is(page + ' the falling layer carries hm-sz',
    /<div class="hm-sz hm-szf"/.test(src), true);
  is(page + ' the scene layer carries hm-sz',
    /<div class="hm-sz hm-szl"/.test(src), true);
}

/* ------------------------------------------------------------- the scenes */

const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const m = src.match(/^  var SZ = (\{.*\});$/m);
is('the scenes are where this file expects them', !!m, true);

const SZ = m ? JSON.parse(m[1]) : {};
is('every scene the engine can draw is checked here',
  Object.keys(SZ).sort(), ['avurudu', 'birthday', 'deepavali', 'easter', 'eidf', 'father', 'goodfri', 'islamic', 'mayday', 'mother', 'national', 'newyear', 'pongal', 'poya', 'sivarathri', 'val', 'vesak', 'womens']);

/* split a scene's CSS into selector / body pairs. Good enough for this: the
   scene blobs are flat rule lists with no nesting and no at-rules. */
function rules(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let r;
  while ((r = re.exec(css))) out.push({ sel: r[1].trim(), body: r[2] });
  return out;
}

for (const key of Object.keys(SZ).sort()) {
  const all = rules(SZ[key].css || '');

  /* a rule that starts something moving has to be inside a slot that the
     blanket rule can reach - .hm-sz, and not .hm-szp or .hm-szc beside it */
  const moving = all.filter(r => /(^|;|\s)animation(-name)?\s*:/.test(r.body));
  const loose = moving.map(r => r.sel).filter(sel =>
    sel.split(',').some(s => !/^\s*\.hm-sz[\s.[:>]/.test(s) && s.trim() !== '.hm-sz'));
  is(key + ': everything it animates is inside .hm-sz, where the rule reaches',
    loose, []);

  /* and nothing it writes may be marked, because the rule is marked too and
     the later of two marked rules wins - the warehouse tab bubble, again */
  const marked = moving
    .filter(r => /animation[^;]*!important/.test(r.body))
    .map(r => r.sel);
  is(key + ': it marks no animation, so the reduce rule still wins', marked, []);
}

/* ------------------------------------------------------------------ verdict */

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
