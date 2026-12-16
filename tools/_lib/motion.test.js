/* motion.test.js - anything that moves can be asked to stop.

     node tools/_lib/motion.test.js

   WHY THIS EXISTS. prefers-reduced-motion has been honoured in
   motion.css and theme.css since they were written, and nothing
   asserted it. A setting that is honoured by habit is honoured until
   somebody adds an animation in a hurry - and the person it matters to
   is the one least likely to be able to tell you it broke. Vestibular
   disorders, migraine, motion sickness: the symptom is feeling ill, not
   a bug report.

   So: every file that animates must also say how to stop. The check is
   per file, because that is the unit somebody edits.

   KNOWN_BARE is four pages that animate without honouring it today.
   They are listed rather than ignored, so the number is visible and can
   only go down - a new page cannot join them without editing this file,
   which is the point. Removing one from the list is a one-line change
   plus a reduce block.

   WHAT COUNTS AS ANIMATING: a @keyframes definition, or an animation
   property that is not "none". A transition is deliberately not counted
   - a 150ms colour fade on hover is not what makes people ill, and
   counting it would make the list long enough to stop meaning
   anything. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

/* Pages that animate and do not yet honour the setting. This list may
   shrink and must never grow. */
const KNOWN_BARE = [
  'attendance/clock/index.html',
  /* tools/attendance/index.html came off this list with the People &
     work theme: the gliding capsule reads prefers-reduced-motion and
     drops to transition:none, so the page now honours the setting it
     was listed for. The list shrank, which is the only direction it
     is allowed to move. */
  'tools/field-config/index.html',
  /* tools/team/index.html came off this list with the People & work theme: the team pill's pop and
     the lists' fade both read prefers-reduced-motion and stop. */
];

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

function files() {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === '.work') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(css|html)$/.test(e.name)) out.push(p);
    }
  })(ROOT);
  return out;
}

const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
const animates = t => /@keyframes\s/.test(t) || /animation\s*:\s*(?!none)/.test(t);
const honours  = t => /prefers-reduced-motion/.test(t);

const moving = [], bare = [];
for (const f of files()) {
  const t = fs.readFileSync(f, 'utf8');
  if (!animates(t)) continue;
  moving.push(rel(f));
  if (!honours(t)) bare.push(rel(f));
}

console.log('--- anything that moves can be asked to stop ---');
console.log('  files that animate: ' + moving.length);
console.log('  of those, not yet honouring the setting: ' + bare.length + '\n');

/* A SCAN THAT FOUND NOTHING PASSES EVERYTHING. */
is('the scan found the animating files', moving.length >= 15, true);
is('it found the two that have always honoured it',
   ['tools/_lib/motion.css', 'tools/_lib/theme.css'].filter(f => !moving.includes(f)), []);

is('every animating file either honours the setting or is on the list',
   bare.filter(f => !KNOWN_BARE.includes(f)), []);
is('and the list has not grown', bare.length <= KNOWN_BARE.length, true);
is('nothing on the list has quietly been fixed without removing it',
   KNOWN_BARE.filter(f => !bare.includes(f)), []);

/* the two the item named, asserted by name rather than by count */
for (const f of ['tools/_lib/motion.css', 'tools/_lib/theme.css']) {
  const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
  is(f + ' honours prefers-reduced-motion', honours(t), true);
}

/* ---- the water drop: ON THE TAB BAR NOW, and that is a reversal ----

   Until 30 November 2026 this block asserted the opposite: the drop
   belongs on the panel and never on the tab bar, which is what the 18
   October de-animation decided after three earlier attempts. Sithara
   reversed it on 30 Nov, having seen both side by side, and asked for
   the main site's sliding nav bubble on these tabs.

   So these assertions were rewritten, not loosened or deleted. A guard
   that states the opposite of what shipped is not protecting the
   decision, it is just failing; and a guard deleted on the way past
   protects nothing at all. What is worth pinning did not change - that
   the old panel drop is gone rather than running underneath the new
   one, that the bubble is dark mode only, and that every piece of it
   stands down for anyone who asked for less motion. Do not put the
   panel drop back, or take the bubble off, without asking him. */
{
  const wh = fs.readFileSync(path.join(ROOT, 'tools/warehouse/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'tools/warehouse/warehouse.js'), 'utf8');

  /* the old drop is GONE, not merely unused - left in, it would run
     under the new ripple and the two would fight */
  is('the panel drop has gone', /@keyframes whDrop/.test(wh), false);
  is('and so has its ring', /@keyframes whRipple/.test(wh), false);
  is('nothing still asks for them', /animation:\s*whDrop|animation:\s*whRipple/.test(wh), false);

  /* the bubble, which is the site nav's own */
  is('the tab bubble is there', /\.tab-bub\{/.test(wh), true);
  is('it is dark mode only', /html\[data-theme="light"\] \.tab-bub\{display:none\}/.test(wh), true);
  is('it slides on the spring the site nav uses',
     /\.tab-bub\{[^}]*transition:transform \.6s cubic-bezier\(\.34,1\.4,\.64,1\)/.test(
       wh.slice(wh.indexOf('.tab-bub{'))), true);
  /* a transition is still not what this file counts as animating, so the
     tabs themselves must stay free of keyframes - the bubble moves, the
     words do not */
  is('the tabs themselves are still not keyframe-animated',
     /\.tab[^{]*\{[^}]*animation\s*:\s*(?!none)/.test(wh), false);

  /* the ripple moved from CSS into warehouse.js, which is the whole
     reason for the .js scan below */
  is('the soft ripple lives in warehouse.js', /function ripple\(/.test(js), true);
  is('and it refuses to run under reduced motion', /if\(reduce\|\|!view\) return;/.test(js), true);
  is('so does the tab switch that drives it', /if\(same\|\|reduce\)\{/.test(js), true);

  const reduce = wh.slice(wh.indexOf('@media (prefers-reduced-motion:reduce)'));
  is('the bubble stands down for anyone who asked',
     /\.tab-bub\{transition:none\}/.test(reduce), true);
  /* AND THE ONE ANIMATION LEFT IN THE FILE. When the panel drop went it
     took its reduce rule with it, and eshIn - the edit sheet's backdrop
     fade - was left as the only @keyframes here with nothing turning it
     off. The file went on passing the scan above, because that looks for
     the words and the new bubble rule has them. */
  is('and so does the sheet fade, the only @keyframes left here',
     /\.esh\{animation:none\}/.test(reduce), true);
}

/* ---- AN ANIMATION IN A .JS FILE IS STILL AN ANIMATION ---------------
   The scan above reads .css and .html, which was every animation there
   was until the soft ripple was written with the Web Animations API on
   30 November. Moving motion into JavaScript must not be a way out of
   the one rule this file exists to keep. Anything calling .animate()
   has to say how to stop; there is no exemption list, because today
   nothing needs one and a list is where things go to be forgotten. */
{
  const js = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === '.work') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.js$/.test(e.name) && !/[.]test[.]js$/.test(e.name)) js.push(p);
    }
  })(ROOT);
  const waapi = js.filter(f => /\.animate\(/.test(fs.readFileSync(f, 'utf8'))).map(rel);
  const bareJs = waapi.filter(f => !honours(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  console.log('\n  --- and the same rule for JavaScript ---');
  console.log('  .js files that animate: ' + (waapi.join(', ') || 'none'));
  is('the scan found the one that animates', waapi, ['tools/warehouse/warehouse.js']);
  is('every .js that animates says how to stop', bareJs, []);
}

/* ---- prove it by breaking ------------------------------------------- */
console.log('\n  --- and the same test against stylesheets that are wrong ---');
is('a file that animates with no reduce block is caught',
   animates('@keyframes x{from{opacity:0}}') && !honours('@keyframes x{from{opacity:0}}'), true);
is('a file that animates and honours it is not',
   animates('.a{animation:x 1s}') && honours('@media (prefers-reduced-motion:reduce){.a{animation:none}}'), true);
is('animation:none alone does not count as animating',
   animates('.a{animation:none}'), false);
is('a transition alone does not count', animates('.a{transition:color .2s}'), false);

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
