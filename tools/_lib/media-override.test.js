/* media-override.test.js - a media query adds no specificity, so a rule
   written without one silently undoes it.

     node tools/_lib/media-override.test.js

   WHAT HAPPENED, FOUR TIMES. .tabs. .tpop[hidden] against .tpop.feed. The
   header nav. Each one was found by somebody noticing a symptom on a
   screen, which is not a way of finding the fourth, fifth and sixth.

   The header nav is the clearest of them. Below 941px the drop-down menu
   is meant to be a panel hanging under the header:

       @media (max-width:940px){ .site-nav{position:absolute;left:0;right:0} }

   Six hundred lines further down the nav bubble was added, and with it

       .site-nav{position:relative}

   Same selector, same specificity, and a media query contributes none of
   its own - so the second rule wins at EVERY width below 940, and the menu
   rendered as a 115px box floating beside the hamburger. display was
   already marked !important in that block, so the menu still opened and
   closed on cue and the bug read as a layout quirk rather than a cascade
   one.

   THE CLASS, not the instance - which is the whole point of this file.
   hidden.test.js is the same lesson one axis over: there it is the user
   agent's [hidden]{display:none} that any author rule outranks. Both are
   "a rule that must win, losing quietly". This file takes the other axis:

       for every element, any property set inside a media query that a
       rule the cascade prefers sets unconditionally - wherever in the
       sheet that rule happens to be written.

   HOW A RULE IS MADE TO WIN. Not by moving it down the sheet - the next
   rule written below it breaks it again, and nothing says which rules are
   load-bearing. The declaration is marked !important, so it wins wherever
   it sits. That is what .tpop[hidden]{display:none!important} does and
   what the nav now does.

   WHAT THE LIST BELOW IS. Everything this scan finds is DECLARED here,
   with a verdict, and the assertion is that the scan's output and the list
   match EXACTLY - so a new instance fails, and so does fixing one without
   saying so here. Three verdicts:

     bug      the media rule's intent is lost and it shows
     no-op    the later rule sets the same value, so nothing is lost
     scoped   the later rule narrows to a state or a view that genuinely
              wants the other value - the shape is there, the harm is not

   No browser and no network - this reads the files. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const is = (label, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; return; }
  fail++; console.log('FAIL ' + label + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- every page that ships ---------------------------------------- */
function pageList(root) {
  const out = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (e.name === '.git' || e.name === 'node_modules' || e.name === '.work') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      /* __fixture.html files are test scaffolding, not pages */
      else if (/\.html$/.test(e.name) && !/^__/.test(e.name)) out.push(p);
    }
  };
  walk(root);
  return out;
}

/* ---- the page's stylesheet, in the order the browser reads it ------
   <link> and <style> interleaved as the markup has them, because which
   of two rules is "later" is the whole question here. */
function sheet(file) {
  const src = fs.readFileSync(file, 'utf8');
  const dir = path.dirname(file);
  const parts = [];
  const re = /<style[^>]*>([\s\S]*?)<\/style>|<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(src))) {
    if (m[1] !== undefined) { parts.push({ from: 'inline', css: m[1] }); continue; }
    const tag = m[0];
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) continue;
    const href = (/href\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1];
    if (!href || /^(https?:)?\/\//.test(href)) continue;
    const abs = path.resolve(dir, href.split('?')[0]);
    if (!fs.existsSync(abs)) continue;
    parts.push({ from: href, css: fs.readFileSync(abs, 'utf8') });
  }
  return parts;
}

/* ---- rules, each carrying the at-rules it sits inside --------------- */
const SKIP_AT = /^(keyframes|-webkit-keyframes|font-face|counter-style|property|page|font-feature-values|layer)$/;
function rules(css, from) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out = [];
  const stack = [];
  let i = 0, buf = '';
  while (i < css.length) {
    const c = css[i];
    if (c === '{') {
      const head = buf.trim(); buf = ''; i++;
      if (head[0] === '@') {
        const name = (/^@([\w-]+)/.exec(head) || [])[1] || '';
        if (SKIP_AT.test(name)) {
          let depth = 1;
          while (i < css.length && depth) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; i++; }
        } else stack.push(head);
      } else {
        let depth = 1, body = '';
        while (i < css.length && depth) {
          if (css[i] === '{') depth++;
          else if (css[i] === '}') { depth--; if (!depth) { i++; break; } }
          body += css[i]; i++;
        }
        out.push({ from, head, body, at: stack.slice() });
      }
      continue;
    }
    if (c === '}') { stack.pop(); buf = ''; i++; continue; }
    buf += c; i++;
  }
  return out;
}

/* a comma list that respects :not(a,b) and :is(a,b) */
function commaList(s) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function decls(body) {
  const out = [];
  let depth = 0, cur = '';
  const push = s => {
    const k = s.indexOf(':');
    if (k < 1) return;
    const prop = s.slice(0, k).trim().toLowerCase();
    const val = s.slice(k + 1).trim();
    if (!/^(--)?[a-z][-a-z0-9]*$/.test(prop)) return;
    out.push({ prop, val, important: /!\s*important\s*$/i.test(val) });
  };
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ';' && !depth) { push(cur); cur = ''; continue; }
    cur += ch;
  }
  push(cur);
  return out;
}

/* ---- specificity, as [ids, classes, elements] ----------------------- */
function spec(sel) {
  let s = sel, a = 0, b = 0, c = 0;
  s = s.replace(/::[\w-]+(\([^)]*\))?/g, () => { c++; return ' '; });
  s = s.replace(/:where\([^()]*\)/g, ' ');
  for (const inner of ['not', 'is', 'has']) {
    const re = new RegExp(':' + inner + '\\(([^()]*)\\)', 'g');
    let m;
    while ((m = re.exec(s))) {
      const best = commaList(m[1]).map(spec).sort((x, y) => cmp(y, x))[0] || [0, 0, 0];
      a += best[0]; b += best[1]; c += best[2];
    }
    s = s.replace(re, ' ');
  }
  s = s.replace(/:[\w-]+(\([^)]*\))?/g, () => { b++; return ' '; });
  s = s.replace(/\[[^\]]*\]/g, () => { b++; return ' '; });
  s = s.replace(/#[\w-]+/g, () => { a++; return ' '; });
  s = s.replace(/\.[\w-]+/g, () => { b++; return ' '; });
  for (const m of s.matchAll(/(^|[\s>+~])([a-zA-Z][\w-]*)/g)) { void m; c++; }
  return [a, b, c];
}
const cmp = (x, y) => (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]);

/* ---- which of two declarations the browser takes --------------------
   POSITION IS THE LAST THING THE CASCADE LOOKS AT, not the first. This
   file used to ask only whether a LATER rule beat the one under test,
   and that let a real override through: on Material Codes a view-B rule
   at (2,3,1) marked, written ABOVE the rule it outranks, stopped being
   reported the moment the other rule moved below it - while still
   winning, because marking and specificity are both settled before
   order is reached. The scan went green on a live override, which is
   worse than no scan, since everything downstream then trusts it. It
   was caught by measuring the page, not by this file.

   So: marking first, then specificity, then position. B wins over A on
   the ties too, when it is written later. */
function beats(A, B) {
  if (A.important && !B.important) return false;
  if (B.important && !A.important) return true;
  const d = cmp(spec(B.sel), spec(A.sel));
  if (d !== 0) return d > 0;
  return B.order > A.order;
}

/* ---- can the two selectors land on the same element? ---------------- */
function compounds(sel) {
  return sel.replace(/\s*([>+~])\s*/g, ' ').split(/\s+/).filter(Boolean);
}
function compKeys(c) {
  const bare = c.replace(/:[\w-]+\([^)]*\)/g, ' ').replace(/:[\w-]+/g, ' ');
  const out = [...bare.matchAll(/[.#][\w-]+/g)].map(m => m[0]);
  for (const m of c.matchAll(/\[[^\]]*\]/g)) out.push(m[0].replace(/['"]/g, ''));
  const el = (/^([a-zA-Z][\w-]*)/.exec(c) || [])[1];
  if (el) out.push(el.toLowerCase());
  return out;
}
const subset = (p, q) => p.every(v => q.includes(v));
function overlap(m, u, allowStar) {
  const cm = compounds(m), cu = compounds(u);
  /* The context the two rules are written in has to nest one way or the
     other. A later rule that adds an ancestor nobody asked about -
     .rowmenu button against .site-nav button - is about other elements
     entirely. One that adds html.tl-on or [data-mv^="B"] is about the
     same elements in a different state, which is a hit worth reporting:
     the verdict below decides whether it matters. */
  const ancM = cm.slice(0, -1).flatMap(compKeys);
  const ancU = cu.slice(0, -1).flatMap(compKeys);
  if (!(subset(ancM, ancU) || subset(ancU, ancM))) return false;
  /* An element and its ::after are two different boxes, so a rule on
     .side never takes a property off .side::after however strong it is.
     The pseudo-element has to be the same one, or absent from both. */
  const pe = s => (s.match(/::[\w-]+/g) || []).sort().join(',');
  if (pe(m) !== pe(u)) return false;
  /* and the two have to be about the same element. A * in the last
     compound matches any element, but whether it REACHES this one is a
     question about the DOM, and nothing here has the DOM. .dust-layer *
     and .ai-feed.refilter * are the same shape to this file; one of
     them covers the rule it is being compared against and the other
     does not.

     So the guess only runs in the direction where being wrong is
     noise. allowStar is true when looking for what BEATS a rule - a
     wrong yes there puts a line on the list, and the list is read.
     It is false when looking for what puts the value BACK - a wrong
     yes there deletes a finding, and nobody reads what is not
     printed. The asymmetry is the point: Daily Attendance's refilter
     block and rf-jumper's .combo both turn on it, and relaxing the
     second direction took rf-jumper's two off the list while they
     were still real.

     A * that is a CHILD of something - main > * - is not every
     element, it is that element's own children, and treating it as
     everything put Daily Attendance's .dsh-who on the list against a
     rule that cannot reach it. Only a descendant * counts. */
  const star = s => /(^|\s)\*/.test(s.replace(/\s*>\s*/g, '>'));
  if (allowStar && (star(m) || star(u))) return true;
  const lm = compKeys(cm[cm.length - 1] || ''), lu = compKeys(cu[cu.length - 1] || '');
  const km = lm.filter(k => /^[.#]/.test(k)), ku = lu.filter(k => /^[.#]/.test(k));
  if (km.length || ku.length) return km.some(k => ku.includes(k));
  return lm.length === lu.length && subset(lm, lu);
}

/* A later rule that adds :hover, :focus or a pseudo-element is a state
   layered on top, not a rule clobbering the base one. */
const STATE = /:(hover|active|focus|focus-visible|focus-within|target|checked|disabled|enabled|indeterminate|placeholder-shown|valid|invalid|required|optional|read-only|default|visited|link|any-link|autofill|popover-open|user-invalid)\b/g;
function addsState(m, u) {
  const have = new Set(m.match(STATE) || []);
  if ((u.match(STATE) || []).some(s => !have.has(s))) return true;
  const pe = new Set(m.match(/::[\w-]+/g) || []);
  return (u.match(/::[\w-]+/g) || []).some(s => !pe.has(s));
}

/* ---- does OUTER apply everywhere INNER does? ------------------------
   A @media (max-width:860px) rule written after an unconditional one puts
   the value back for every width a @media (max-width:760px) rule covers,
   so the narrow rule is not lost at all. Anything this cannot decide is
   read as NOT covering, which errs towards reporting. */
function cover(outer, inner) {
  const o = outer.replace(/\s+/g, '').toLowerCase();
  const n = inner.replace(/\s+/g, '').toLowerCase();
  if (o === n) return true;
  const px = (q, f) => {
    const m = new RegExp('^@media\\(' + f + ':([0-9.]+)px\\)$').exec(q);
    return m ? parseFloat(m[1]) : null;
  };
  const a = px(o, 'max-width'), b = px(n, 'max-width');
  if (a !== null && b !== null) return a >= b;
  const c = px(o, 'min-width'), d = px(n, 'min-width');
  if (c !== null && d !== null) return c <= d;
  return false;
}

/* ---- shorthands write longhands --------------------------------------
   The second blind spot this file had. It compared property NAMES, so
   padding:10px 14px against a later padding-left/padding-right looked
   like two unrelated properties - and on Material Codes it was exactly
   that pair: the shorthand would have set the top and bottom and lost
   the left and right straight back to 18px, and nothing here would have
   said so.

   The box shorthands are expanded, because their relationship to their
   longhands is mechanical and a longhand override really does take a
   piece out of the shorthand.

   DECLARED LIMIT, not fixed: background, font, transition, animation,
   flex, border and grid-template are NOT expanded. Their shorthands
   reset longhands nobody wrote, so expanding them reports a pile of
   pairs that are deliberate - a later background-color over an earlier
   background is ordinary authoring, not an override anybody lost. If
   one of those ever turns out to be a real symptom, expand that one
   then, with the pairs it produces declared below like any other.

   WHAT THAT LIMIT COSTS, named rather than left to be met: border is
   the one of them that hides DEAD rules as well as live overrides.
   Team Directory carried .side{border-right:0;border-bottom:...} under
   780 for as long as the conformed card has had a marked border all
   round, and this file could not say so, because border-right against
   border reads here as two unrelated properties. It was found by
   measuring the page. Expect the same of the others: a rule that does
   nothing is invisible to this scan in exactly the cases a rule that
   does the wrong thing is. */
const LONGHANDS = {
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  inset: ['top', 'right', 'bottom', 'left'],
  gap: ['row-gap', 'column-gap'],
  overflow: ['overflow-x', 'overflow-y'],
  'border-radius': ['border-top-left-radius', 'border-top-right-radius',
    'border-bottom-right-radius', 'border-bottom-left-radius'],
};
const atoms = p => LONGHANDS[p] || [p];
/* do two declarations write any of the same thing? */
function shares(a, b) {
  if (a === b) return true;
  const A = atoms(a), B = atoms(b);
  return A.some(x => B.includes(x));
}

/* ---- the scan ------------------------------------------------------- */
function scan(parts, symmetricStar) {
  const items = [];
  let order = 0;
  for (const part of parts)
    for (const r of rules(part.css, part.from)) {
      const media = r.at.filter(a => /^@media/i.test(a));
      const o = order++;
      for (const sel of commaList(r.head)) {
        if (/^@/.test(sel) || !sel) continue;
        for (const d of decls(r.body)) items.push({ order: o, sel, media, ...d });
      }
    }

  const found = [];
  for (const m of items) {
    if (!m.media.length) continue;
    const inner = m.media[m.media.length - 1];
    /* every unconditional rule that can take this property off it,
       wherever in the sheet it is written, and the strongest of them */
    let winner = null;
    for (const u of items) {
      if (u === m || u.media.length || !shares(u.prop, m.prop)) continue;
      if (!beats(m, u) || !overlap(m.sel, u.sel, true) || addsState(m.sel, u.sel)) continue;
      if (!winner || beats(winner, u)) winner = u;
    }
    if (!winner) continue;
    /* and anything that puts the value back for this width */
    let restored = false;
    for (const v of items) {
      if (v === m || !shares(v.prop, m.prop) || !v.media.length) continue;
      if (!v.media.every(q => cover(q, inner))) continue;
      if (!overlap(m.sel, v.sel, !!symmetricStar) || !beats(winner, v)) continue;
      restored = true; break;
    }
    if (restored) continue;
    const strip = s => s.replace(/!\s*important\s*$/i, '').trim();
    found.push({
      media: inner.replace(/^@media\s*/i, '').replace(/\s+/g, ' ').trim(),
      prop: m.prop,
      sel: m.sel,
      lost: strip(m.val),
      by: winner.sel,
      got: strip(winner.val),
      noop: strip(m.val) === strip(winner.val),
    });
  }
  return found;
}

/* ---- WHAT IS IN THE SHEETS TODAY -----------------------------------
   page | @media | property | the selector in the media query | verdict
   One line per declaration the scan reports. index.html and Emortia.html
   are byte-identical copies, so each entry there is written twice. */
const DECLARED = [
  /* ---- the home page ---- */
  ['index.html', '(max-width:760px)', 'padding', 'main', 'scoped',
    'html.tl-on is the lyric-video overlay: it wants no padding at any width'],
  ['index.html', '(max-width:900px)', 'opacity', '.ground .g-mark', 'bug',
    'dead - the ring is hidden on every page now, so the .5 is unreachable'],
  ['index.html', '(max-width:760px)', 'padding', '.hm-shuf .in', 'bug',
    'on a phone the words should sit at the floor of the tile with no top padding; they get the full 24-38px'],
  ['index.html', '(hover:none)', 'opacity', '.mt-off', 'no-op',
    'both say 1'],
  ['index.html', '(max-width:860px)', 'justify-content', '.hm-else .row', 'no-op',
    'both say center'],
  ['index.html', '(max-width:860px)', 'pointer-events', '.hm-scene', 'no-op',
    'both say auto'],
  ['index.html', '(max-width:860px)', 'visibility', '.hm-scene', 'no-op',
    'both say visible'],
  /* ---- the tools ---- */
  /* Daily Attendance. The log search moved into the conformed tab
     band beside the rule it varies. The other two stay, both with a
     different verdict than they were given: */
  ['tools/attendance/index.html', '(max-width:540px)', 'width', '.xp-in', 'no-op',
    'both say 100%'],
  ['tools/attendance/index.html', '(prefers-reduced-motion:reduce)', 'animation', 'html:not(#_):not(#__) .ai-it.pop', 'scoped',
    '.ai-feed.refilter *{animation:none !important} covers it, and the rule that beats it only applies under the same .refilter. Reported because the * guess only runs in the direction where a wrong answer is noise'],
  ['tools/attendance/index.html', '(prefers-reduced-motion:reduce)', 'animation', 'html:not(#_):not(#__) .ai-st i', 'no-op',
    'both say none'],
  /* Material Codes had nine here and has none: the 900 and 560 rules now
     live in the conformed block beside the rules they vary, armoured and
     marked like their neighbours. Arming alone would have cleared one of
     the nine - seven were beaten by !important, which no specificity
     reaches, and the ninth by an equally specific rule written later. */
  ['tools/rf-jumper/index.html', '(prefers-reduced-motion:reduce)', 'animation', '.combo', 'no-op',
    'both say none'],
  ['tools/rf-jumper/index.html', '(prefers-reduced-motion:reduce)', 'animation', '.modal', 'no-op',
    'both say none'],
  ['tools/site-access/index.html', '(max-width:760px)', 'position', '#detail', 'bug',
    'the open site should stop sticking under 760px and still sticks'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'padding', 'html:not(#_):not(#__) #list', 'bug',
    'the whole split-card desktop list presentation below is undone by the glow-card block written after it'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'border', 'html:not(#_):not(#__) #list .card', 'bug',
    'flush rows were the design; rounded bordered cards are what renders'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'border-radius', 'html:not(#_):not(#__) #list .card', 'bug',
    'same block'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'margin', 'html:not(#_):not(#__) #list .card', 'bug',
    'same block - rows gain a 10px gap they were drawn without'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'background', 'html:not(#_):not(#__) #list .card', 'bug',
    'same block'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'background', 'html:not(#_):not(#__) #list .card:hover', 'bug',
    'same block'],
  ['tools/site-access/index.html', '(min-width:1000px)', 'background', 'html:not(#_):not(#__) #list .card.on', 'bug',
    'same block - the inset accent bar loses its ground'],
  /* Team Directory had four. The search and the aside's foot moved into
     the conformed block beside the rules they vary. main's padding was
     not moved: 18px 15px 90px described main when main was the page,
     and it is a card now - a rule the conforming pass left behind, not
     one it broke. The fourth stays, with a different verdict: */
  ['tools/team/index.html', '(max-width:780px)', 'font-size', 'h1', 'scoped',
    'reported against .hdr h1 in the top bar, which the conformed header pins at 20px on purpose. On the page title - main > .top h1 - nothing marked sets a size and the rule still lands: 25px, measured at 600 wide'],
  ['tools/warehouse/index.html', 'print', 'background', 'body', 'bug',
    'printing in light theme prints the page background instead of white'],
  ['tools/warehouse/index.html', 'print', 'display', '#printArea', 'no-op',
    'both say block'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transition', '.tab-bub', 'bug',
    'the tab bubble still animates for a reader who asked for no motion'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transition', 'html:not(#_):not(#__) .qx', 'bug',
    'so does the quick-entry panel'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transition', 'html:not(#_):not(#__) .lkdel .btn.sm', 'bug',
    'and the two small buttons named in that same block, for the same reason'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transition', 'html:not(#_):not(#__) .rowx > .btn.sm', 'bug',
    'the other of the two'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'animation', '.kpi.go', 'scoped',
    'html.wh-enter *{animation:none !important} covers it, and the rule that beats it is gated on the same html.wh-enter. Reported because the * guess only runs in the direction where a wrong answer is noise'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'opacity', '.ls-beam', 'scoped',
    '.loading.done is the loader having finished, and 0 is right once it has'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transform', '.ls-line', 'scoped',
    'same - .loading.done takes the line to full width when the loader is done'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'opacity', '.ls-fk', 'no-op',
    'both say 1'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transform', '.ls-fk', 'no-op',
    'both say scale(.8)'],
  ['tools/warehouse/index.html', '(prefers-reduced-motion:reduce)', 'transform', '.ls-fork', 'no-op',
    'both say translateY(-40px)'],
  ['tools/wh24/index.html', '(max-width:760px)', 'display', '.pill', 'no-op',
    'both say none'],
  ['tools/wh24/index.html', '(max-width:860px)', 'padding', '.news', 'scoped',
    'the conformed page takes the gutter off the news rail at every width on purpose'],
  ['tools/wh24/index.html', '(max-width:560px)', 'width', '.pick col.cm', 'bug',
    'the cells are hidden under 560px but the column still reserves 96px of the table'],
  ['tools/wh24/index.html', '(max-width:560px)', 'grid-template-columns', '.rdy', 'bug',
    'the phone two-column ready row never happens - html:not(.is-owner) .rdy is written ABOVE it and is more specific, which is the shape this file was blind to'],
  ['tools/wh24/index.html', '(prefers-reduced-motion:reduce)', 'transform', '.tile:hover', 'bug',
    'the tiles still lift for a reader who asked for no motion'],
  /* .panel is rendered by renderDashboard, and #xl is built by
     renderExcel - the two never nest, so the reset cannot reach it.
     A descendant * is read here as reaching anything, which is what
     Daily Attendance needs and what puts this one on the list. */
  ['tools/project-update/index.html', '(max-width:640px)', 'padding', '.panel', 'scoped',
    'the winner is #xl *{padding:0}, a reset inside the Excel view. The dashboard panels are not in it'],
  ['tools/whattodo/index.html', '(min-width:900px)', '--wtd-scene', 'html[data-theme="light"][data-wtd-scene="on"]', 'bug',
    'light theme on a desktop upscales the 1280 photograph; the 1672 one never loads'],
  ['tools/whattodo/index.html', '(prefers-reduced-motion:reduce)', 'animation', '*', 'no-op',
    'both say none'],
];

/* ---- run it --------------------------------------------------------- */
const pages = pageList(ROOT);
is('there are pages to scan', pages.length >= 20, true);

const got = [];
for (const file of pages) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  for (const h of scan(sheet(file))) got.push({ page: rel, ...h });
}

/* Emortia.html is index.html; mirror.test.js holds them identical, so the
   list is written once and expected on both. */
const expanded = [];
for (const d of DECLARED) {
  expanded.push(d);
  if (d[0] === 'index.html') expanded.push(['Emortia.html', ...d.slice(1)]);
}
const key = x => Array.isArray(x)
  ? x[0] + ' | @media ' + x[1] + ' | ' + x[2] + ' | ' + x[3]
  : x.page + ' | @media ' + x.media + ' | ' + x.prop + ' | ' + x.sel;

is('EVERY MEDIA RULE AN UNCONDITIONAL RULE UNDOES IS DECLARED HERE',
   got.map(key).sort(), expanded.map(key).sort());

/* ---- THE ASYMMETRY IS ENFORCED HERE, NOT ONLY EXPLAINED -------------
   overlap() guesses about * in one direction only. Looking for what
   BEATS a rule it reads a descendant * as reaching anything; looking
   for what puts a value BACK it does not. The comment on overlap says
   why. This is the part that notices if someone makes the two the
   same.

   It does not argue from principle - it runs the symmetric version
   over the real pages and shows what that version deletes. Making
   both directions loose costs findings; making both strict costs
   nothing here, so the test below says which findings, by name. If
   the suppressing side is ever widened to match the reporting side,
   this list stops being empty and the run goes red before anybody
   reaches the explanation.

   The reverse - a suppressing side WIDER than the reporting side - is
   checked too, and means something has gone wrong with the argument
   rather than with a page: a rule cannot put back a value it was
   never able to take. */
{
  const loose = [];
  for (const file of pages) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    for (const h of scan(sheet(file), true)) loose.push({ page: rel, ...h });
  }
  const lost = got.map(key).filter(k => !loose.map(key).includes(k));
  const gained = loose.map(key).filter(k => !got.map(key).includes(k));

  is('A SYMMETRIC * RULE DELETES REAL FINDINGS - THESE ONES', lost.sort(), [
    'tools/attendance/index.html | @media (prefers-reduced-motion:reduce) | animation | html:not(#_):not(#__) .ai-it.pop',
    'tools/rf-jumper/index.html | @media (prefers-reduced-motion:reduce) | animation | .combo',
    'tools/rf-jumper/index.html | @media (prefers-reduced-motion:reduce) | animation | .modal',
    'tools/warehouse/index.html | @media (prefers-reduced-motion:reduce) | animation | .kpi.go',
  ].sort());
  is('and the suppressing side never reaches further than the reporting side', gained, []);
}

/* the verdicts have to say what the scan says about harm */
{
  const byKey = {}; for (const g of got) byKey[key(g)] = g;
  const wrong = [];
  for (const d of expanded) {
    const g = byKey[key(d)]; if (!g) continue;
    if (d[4] === 'no-op' && !g.noop) wrong.push(key(d) + ' is declared no-op but the values differ');
    if (d[4] !== 'no-op' && g.noop) wrong.push(key(d) + ' sets the same value - declare it no-op');
    if (!/^(bug|no-op|scoped)$/.test(d[4])) wrong.push(key(d) + ' has no verdict');
  }
  is('and each verdict matches the values', wrong, []);
}

/* ---- the sensitivity check -----------------------------------------
   A SCAN THAT FINDS NOTHING PASSES EVERYTHING. These are the four shapes
   this file was written for, built by hand, so the machinery is proved
   against them whether or not the pages still carry them. */
{
  const css = s => [{ from: 'test', css: s }];

  /* the header nav, as it stood */
  const nav = scan(css('@media (max-width:940px){.site-nav{position:absolute;left:0;right:0}}' +
                       '.site-nav{position:relative}'));
  is('IT FINDS THE NAV BUG', nav.map(h => h.prop + ' ' + h.lost + '->' + h.got),
     ['position absolute->relative']);

  /* and not once the rule is marked, which is the fix */
  is('and not once the declaration is marked',
     scan(css('@media (max-width:940px){.site-nav{position:absolute !important}}' +
              '.site-nav{position:relative}')), []);

  /* the Team inbox shape: a variant of the same component, written later */
  is('it finds a later variant of the same component',
     scan(css('@media print{.tpop{display:none}}.tpop.feed{display:flex}')).length, 1);

  /* reduced motion put back by a later unconditional rule */
  is('it finds motion a later rule puts back',
     scan(css('@media (prefers-reduced-motion:reduce){.t{transition:none}}' +
              'html[data-skin] .t{transition:color .3s}')).length, 1);

  /* THE FALSE GREEN. A stronger rule written ABOVE the one it beats.
     This is the shape that slipped through on Material Codes while the
     scan asked only about rules written later. */
  is('IT FINDS A STRONGER RULE WRITTEN ABOVE THE ONE IT BEATS',
     scan(css('html[data-mv] .rows .row{padding:12px 20px !important}' +
              '@media (max-width:560px){.rows .row{padding:10px 14px !important}}'))
       .map(h => h.lost + ' -> ' + h.got),
     ['10px 14px -> 12px 20px']);
  is('and is satisfied once the media rule matches it',
     scan(css('html[data-mv] .rows .row{padding:12px 20px !important}' +
              '@media (max-width:560px){html[data-mv] .rows .row{padding:10px 14px !important}}')), []);

  /* THE SHORTHAND. padding against padding-left is one property, not two. */
  is('IT SEES A LONGHAND TAKE A PIECE OUT OF A SHORTHAND',
     scan(css('@media (max-width:560px){.r{padding:10px 14px}}' +
              '.x .r{padding-left:18px}')).length, 1);
  is('and an unrelated longhand is not a conflict',
     scan(css('@media (max-width:560px){.r{padding:10px 14px}}.x .r{margin-left:18px}')), []);

  /* an element and its ::after are two boxes */
  is('a rule on the element does not reach its pseudo-element',
     scan(css('@media (min-width:901px){.s::after{margin-top:-30px}}.x .s{margin:0 !important}')), []);
  is('but the same pseudo-element is the same box',
     scan(css('@media (min-width:901px){.s::after{margin-top:-30px}}.x .s::after{margin:0 !important}')).length, 1);

  /* ---- and what it must NOT report ---- */
  is('a later rule is fine if it is less specific',
     scan(css('@media (max-width:940px){.a .b{color:red}}.b{color:blue}')), []);
  is('a later rule is fine if it comes earlier',
     scan(css('.b{color:blue}@media (max-width:940px){.b{color:red}}')), []);
  is('a hover state layered on the base is not an override',
     scan(css('@media (max-width:940px){.b{color:red}}.b:hover{color:blue}')), []);
  is('a different element that happens to share a tag is not an override',
     scan(css('@media (max-width:940px){.nav button{width:100%}}.rowmenu button{width:50%}')), []);
  is('and a wider media rule written after it puts the value back',
     scan(css('@media (max-width:760px){.c{min-height:200px}}.d .c{min-height:0}' +
              '@media (max-width:860px){.d .c{min-height:200px}}')), []);
  is('but a NARROWER one does not cover the wider rule',
     scan(css('@media (max-width:860px){.c{min-height:200px}}.d .c{min-height:0}' +
              '@media (max-width:760px){.d .c{min-height:200px}}')).length, 1);
  is('specificity counts :not() by what is inside it',
     cmp(spec('html:not(#_):not(#__) .x'), spec('.x')) > 0, true);
  is('and :where() by nothing',
     spec(':where(#a) .x'), spec('.x'));
}

/* ---- what it found, for reading ------------------------------------- */
console.log('\nmedia declarations an unconditional rule undoes:');
const verdictOf = {};
for (const d of expanded) verdictOf[key(d)] = d[4];
for (const g of got.slice().sort((a, b) => key(a) < key(b) ? -1 : 1))
  console.log('  ' + (verdictOf[key(g)] || '?????').padEnd(7) + key(g) + '   ' + g.lost + ' -> ' + g.got);
const n = v => expanded.filter(d => d[4] === v).length;
console.log('\n  ' + got.length + ' declarations: ' + n('bug') + ' bug, ' +
            n('no-op') + ' no-op, ' + n('scoped') + ' scoped\n');

console.log(pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
