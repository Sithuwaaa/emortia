/* wh-tab-bar.test.js - the tab bar has to be the same bar in both
   themes.

     node tools/_lib/wh-tab-bar.test.js

   WHAT HAPPENED. The liquid-glass round gave the tab bar a floating
   pill: a 999px radius, a hairline border, a translucent background,
   two shadows and a backdrop blur. Every one of those rules was
   written under html:not([data-theme="light"]), which is the dark
   selector, and no light counterpart was ever added.

   So in light mode the tabs sat loose on the page with no container
   at all. Read off .tabs with getComputedStyle, light against dark:

     border-radius   0px                 999px
     border          none                0.8px solid
     background      transparent         rgba(255,255,255,.10)
     box-shadow      none                two
     padding         4px 24px 14px       7px
     margin          0px                 2px 24px 16px

   The controls inside it had the same split - the search box and the
   project select were given a 999px radius in dark only, so in light
   they stayed square inside what should have been a round bar.

   WHY A TEST. Nothing here is a behaviour; it is a pair of rules that
   have to stay a pair. The way this broke is that someone wrote one
   half, and there was nothing to say the other half was missing. So
   the rule is written as a parity check: for each property, if the
   dark bar declares it, the light bar must declare it too, and the
   geometry has to be identical so switching theme moves nothing. Only
   the colours are allowed to differ.

   Measured on the rendered page after the fix: every property equal
   across the two themes except background-color, and the bar is 54px
   tall in both. */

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

/* the comments above name the very properties being scanned for, so
   they have to go before anything is counted */
const css = src.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* the declarations of the one block whose selector is exactly this */
function blockFor(sel) {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m, out = null;
  while ((m = re.exec(css))) {
    if (m[1].split(',').map(s => s.trim()).includes(sel)) out = m[2];
  }
  return out;
}
/* one property out of a declaration list, !important and spaces gone */
function prop(block, name) {
  const m = (block || '').match(new RegExp('(?:^|;)\\s*' + name + '\\s*:([^;]*)'));
  return m ? m[1].replace(/!important/g, '').trim().replace(/\s+/g, ' ') : null;
}

const DARK = 'html:not([data-theme="light"]) .tabs';
const LIGHT = 'html[data-theme="light"] .tabs';

console.log('--- both themes dress the same bar ---');

const dark = blockFor(DARK), light = blockFor(LIGHT);
is('the dark bar is still declared', !!dark, true);
is('and light has one of its own now', !!light, true);

/* the failure was one-sided, so this is the assertion that matters:
   nothing the dark bar sets may be absent from the light one */
const SHAPE = ['border-radius', 'border', 'background', 'box-shadow',
               'padding', 'margin', 'gap', 'backdrop-filter'];
is('nothing the dark bar sets is missing from the light bar',
   SHAPE.filter(p => prop(dark, p) !== null && prop(light, p) === null), []);

/* geometry identical, so the bar does not move when the theme flips */
for (const p of ['border-radius', 'padding', 'margin', 'gap']) {
  is(p + ' is the same in both', prop(light, p), prop(dark, p));
}
is('and both are a pill, not a rectangle', prop(light, 'border-radius'), '999px');

/* the colours are the ones allowed to differ, and they must */
is('the background is not the dark one reused',
   prop(light, 'background') !== prop(dark, 'background'), true);
is('light uses a light background',
   /^rgba\(255,255,255,\.\d+\)$/.test(prop(light, 'background')), true);
is('and an ink-coloured hairline, not a white one',
   /^1px solid rgba\(22,32,63,/.test(prop(light, 'border')), true);
is('the border is a hairline in both',
   [prop(dark, 'border'), prop(light, 'border')].map(v => /^1px solid /.test(v)),
   [true, true]);

/* the blur was the one that slipped through: --lq-blur is declared
   inside the dark block, so var(--lq-blur) resolves to nothing under
   light and the bar came out flat */
is('the light bar does not reach for a variable the dark block owns',
   /var\(--lq-blur\)/.test(prop(light, 'backdrop-filter') || ''), false);
is('it spells the blur out instead',
   prop(light, 'backdrop-filter'), 'blur(30px) saturate(1.5)');
is('which is the same blur dark gets',
   (css.match(/--lq-blur:([^;}]*)/) || [, ''])[1].trim(),
   prop(light, 'backdrop-filter'));

console.log('\n--- and the controls sitting in it ---');
{
  /* square inputs in a round bar was the other half of what he saw */
  const roundIn = sel => {
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m, hit = false;
    while ((m = re.exec(css))) {
      const sels = m[1].split(',').map(s => s.trim());
      if (sels.includes(sel) && /border-radius\s*:\s*999px/.test(m[2])) hit = true;
    }
    return hit;
  };
  is('the project select is round in light',
     roundIn('html[data-theme="light"] .tabs select'), true);
  is('so is anything .in in the bar',
     roundIn('html[data-theme="light"] .tabs .in'), true);
  is('and the search box',
     roundIn('html[data-theme="light"] .tabs .find input'), true);
  is('as they already were in dark',
     [roundIn('html:not([data-theme="light"]) .tabs select'),
      roundIn('html:not([data-theme="light"]) .tabs .in')], [true, true]);

  /* the tabs themselves were padded in dark only, which is what set
     the bar's height - without it the light bar would be shorter */
  is('the tab padding is declared for light too',
     prop(blockFor('html[data-theme="light"] .tab'), 'padding'),
     prop(blockFor('html:not([data-theme="light"]) .tab'), 'padding'));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
