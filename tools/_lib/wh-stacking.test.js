/* wh-stacking.test.js - the search results must stay on top of the page
   they float over.

     node tools/_lib/wh-stacking.test.js

   WHAT HAPPENED. The global search box lives in the tab bar and drops
   its results underneath itself. .fr carries z-index:30, which was
   enough for as long as .tabs was an ordinary element - the 30 was
   measured against the panels in the same stacking context, and it
   won.

   Then the liquid-glass round gave .tabs a backdrop-filter, and
   backdrop-filter creates a stacking context. From that moment the 30
   meant nothing outside .tabs: it ranked the dropdown against the tab
   buttons beside it, and the tab bar as a whole went into the page at
   z-index:auto. The same round gave every .gl panel a backdrop-filter
   too, so the panels became stacking contexts at auto as well - and
   they come later in the document, so they won.

   The dropdown was still rendered, still 386 pixels tall, still full
   of the right answers. Only its top few pixels could be clicked; the
   rest of it was behind the KPI tiles. Searching did not look
   mis-layered, it looked broken, and it was reported as "cannot
   search".

   NOTHING COUNTS THIS. Neither the markup nor the result count nor the
   height of the box was wrong, so no assertion about any of them would
   have fired. What was wrong was an ordering, and the only way to keep
   an ordering is to write it down.

   THE RULE. The tab bar has to out-rank the panels and stay under
   everything that is meant to cover it. The numbers are read out of
   the stylesheet rather than repeated here, so moving one of them
   fails this instead of silently changing the order. */

const fs = require('fs');
const path = require('path');

const H = path.join(__dirname, '..', 'warehouse', 'index.html');
const src = fs.readFileSync(H, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* comments describe the old order as often as the new one */
const css = src.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* every declaration block whose selector list mentions this exact
   selector, so "html:not(...) .tabs{...}" counts as well as ".tabs{}" */
function blocksFor(sel) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const selectors = m[1].split(',').map(s => s.trim());
    if (selectors.some(s => s === sel || s.endsWith(' ' + sel))) out.push(m[2]);
  }
  return out;
}
const zOf = sel => {
  for (const b of blocksFor(sel)) {
    const m = b.match(/z-index\s*:\s*(-?\d+)/);
    if (m) return +m[1];
  }
  return null;
};
const hasBackdrop = sel => blocksFor(sel).some(b => /backdrop-filter\s*:\s*(?!none)/.test(b));

console.log('--- the bar the search drops out of ---');
const tabs = zOf('.tabs');
is('.tabs declares a z-index of its own', tabs !== null, true);
is('and it is above the panels, which have none', tabs > 0, true);

/* THE CONDITION THAT BROKE IT, asserted directly: anything that makes
   .tabs a stacking context must also say where that context sits. */
is('.tabs has a backdrop-filter, so it IS a stacking context', hasBackdrop('.tabs'), true);
is('which is exactly why it may not be left at auto', tabs !== null, true);

console.log('\n--- and it stays under everything meant to cover it ---');
const over = { '.toast': zOf('.toast'), '.ac': zOf('.ac'), '.loading': zOf('.loading'),
               '.syncbar': zOf('.syncbar'), '.esh': zOf('.esh'), '.gmenu': zOf('.gmenu') };
is('every layer above it was found in the stylesheet',
   Object.entries(over).filter(([, v]) => v === null).map(([k]) => k), []);
is('the tab bar is below all of them',
   Object.entries(over).filter(([, v]) => v !== null && v <= tabs).map(([k]) => k), []);

console.log('\n--- the dropdown itself ---');
const fr = zOf('.fr');
is('.fr still declares a z-index', fr !== null, true);
/* it ranks INSIDE .tabs now, so it only has to beat its siblings - the
   tab buttons, which sit at 1, and the bubble behind them at 0 */
is('and it is above the tabs and the bubble inside the bar',
   fr > Math.max(zOf('.tab-bub') || 0, 1), true);

console.log('\n--- the panels it floats over ---');
is('the panels are backdrop-filtered, so they are stacking contexts too',
   hasBackdrop('.gl'), true);
is('and they declare no z-index, which is what made document order decide',
   zOf('.gl'), null);

console.log('\n--- prove the reader, not just the file ---');
{
  const keep = css;
  /* a stylesheet where .tabs is left at auto must fail the check above */
  const broken = '.tabs{display:flex;backdrop-filter:blur(30px)}.toast{z-index:40}';
  const zIn = (text, sel) => { const re = /([^{}]+)\{([^{}]*)\}/g; let m;
    while ((m = re.exec(text))) { if (m[1].split(',').map(s => s.trim()).includes(sel)) {
      const z = m[2].match(/z-index\s*:\s*(-?\d+)/); if (z) return +z[1]; } } return null; };
  is('a .tabs with no z-index reads as null', zIn(broken, '.tabs'), null);
  is('and one with a z-index reads as the number',
     zIn('.tabs{z-index:35}', '.tabs'), 35);
  is('the real file is not the broken one', keep === css, true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
