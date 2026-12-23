/* wh-note-select.test.js - Select all on the note lists, and the separator
   that belonged to nothing.

     node tools/_lib/wh-note-select.test.js

   TWO THINGS, BOTH FROM THE SAME SCREEN.

   1. SELECT ALL. tkAllShown existed and nothing called it: there was no way
      to tick more than one note at a time except one at a time. The control
      cannot live in the bar that holds Clear and Delete, because that bar is
      hidden until something is already ticked. It sits with the filters, and
      it takes WHAT IS SHOWN - the filter and the search box are how he
      narrows to the set he means, so a Select all that ignored them would be
      a different and much worse button. The box goes half-ticked when some
      of what is shown is on.

      The two lists share one tkSel, so the other half of this is that
      ticking every outbound note must leave the inbound list alone.

   2. THE SEPARATOR. A 3rd-party note's purpose is optional and both of the
      live ones are empty, so every one of them read "<party> · 3rd party ·"
      and stopped on the dot. A separator belongs to the thing after it.

   RESERVED IDENTIFIERS ONLY: the ZZ note numbers and parties are invented. */

const fs = require('fs');
const path = require('path');

const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
const H = path.join(__dirname, '..', 'warehouse', 'index.html');
const src = fs.readFileSync(W, 'utf8');
const html = fs.readFileSync(H, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};
const grab = re => { const m = src.match(re); if (!m) throw new Error('not found: ' + re); return m[0]; };

console.log('--- the separator belongs to the thing after it ---');
{
  const destTitle = new Function(
    `const esc = s => String(s ?? '');\n` + grab(/function destTitle\(t\)\{[^\n]*\n/) + 'return destTitle;')();
  is('a purpose prints after its dot',
     destTitle({ dest: 'party', party: 'ZZCO', purpose: 'repair' }), 'To ZZCO · 3rd party · repair');
  is('no purpose, no dangling dot',
     destTitle({ dest: 'party', party: 'ZZCO', purpose: '' }), 'To ZZCO · 3rd party');
  is('and an absent one is the same',
     destTitle({ dest: 'party', party: 'ZZCO' }), 'To ZZCO · 3rd party');
  is('a site note is untouched',
     destTitle({ dest: 'site', site: 'ZZ2626', siteName: 'ZZ_Synth_South' }), 'To ZZ2626 · ZZ_Synth_South');

  const iList = grab(/function renderIList\(\)\{[\s\S]*?\n\}/);
  is('the list row does the same, not just the note header',
     /3rd party\$\{t\.purpose\?' · '\+esc\(t\.purpose\):''\}/.test(iList), true);
  is('and nothing is left printing an unconditional one',
     /3rd party · \$\{esc\(t\.purpose\)\}/.test(src), false);
}

console.log('--- Select all takes what is shown ---');
{
  /* the smallest DOM these four functions touch: tick boxes with a data-id
     and a row to carry the class, plus the two label elements */
  const makeDom = shown => {
    const nodes = { rList: [], iList: [] };
    const mk = (list, id) => {
      const tic = { cls: new Set(), classList: { toggle(c, on) { on ? tic.cls.add(c) : tic.cls.delete(c); } } };
      const box = { checked: false, indeterminate: false, closest: () => tic, getAttribute: () => id, tic };
      nodes[list].push(box); return box;
    };
    shown.rList.forEach(id => mk('rList', id));
    shown.iList.forEach(id => mk('iList', id));
    const els = {
      '#rSa': { hidden: false }, '#iSa': { hidden: false },
      '#rSaBox': { checked: false, indeterminate: false }, '#iSaBox': { checked: false, indeterminate: false },
      '#rSaL': { textContent: '' }, '#iSaL': { textContent: '' },
      '#rSel': { hidden: true, innerHTML: '' }, '#iSel': { hidden: true, innerHTML: '' },
    };
    return {
      nodes, els,
      $: sel => els[sel],
      querySelectorAll: sel => nodes[sel.indexOf('iList') > -1 ? 'iList' : 'rList'],
    };
  };

  const IN = ['ZZ-IBR-26-12-0044', 'ZZ-IBR-26-12-0043'];
  const OUT = ['ZZ-OBT-26-11-0002', 'ZZ-OBT-26-10-0001', 'ZZ-OBS-26-12-0036'];

  const dom = makeDom({ rList: IN, iList: OUT });
  const tkSel = new Set();
  const F = new Function('DOM', 'tkSel', 'OWNERV', 'TICKETS',
    `const $ = DOM.$;
     const document = { querySelectorAll: DOM.querySelectorAll, querySelector: () => null };
     const OWNER = () => OWNERV;
     const tById = id => TICKETS[id];
     ${grab(/const tkShownIds = kind =>[\s\S]*?getAttribute\('data-id'\)\);/)}
     ${grab(/function tkAllShown\(kind,on\)\{[\s\S]*?\n\}/)}
     ${grab(/function drawTkSa\(\)\{[\s\S]*?\n\}/)}
     function drawTkBar(){ drawTkSa(); }
     return { tkAllShown, drawTkSa, tkSel };`)(dom, tkSel, true,
       Object.fromEntries([...IN.map(id => [id, { id, type: 'RT' }]), ...OUT.map(id => [id, { id, type: 'DN' }])]));

  F.drawTkSa();
  is('before anything is ticked it offers the count shown', dom.els['#iSaL'].textContent, 'Select all 3');
  is('and the box is clear', [dom.els['#iSaBox'].checked, dom.els['#iSaBox'].indeterminate], [false, false]);

  F.tkAllShown('DN', true);
  is('ticking it takes every outbound note', [...tkSel].sort(), [...OUT].sort());
  is('the label counts them', dom.els['#iSaL'].textContent, '3 of 3 selected');
  is('the box is fully ticked', [dom.els['#iSaBox'].checked, dom.els['#iSaBox'].indeterminate], [true, false]);
  is('every shown box is ticked', dom.nodes.iList.map(b => b.checked), [true, true, true]);
  is('and every row carries the class that styles it',
     dom.nodes.iList.map(b => b.tic.cls.has('sel')), [true, true, true]);

  is('the inbound list is untouched, though they share one set',
     dom.nodes.rList.map(b => b.checked), [false, false]);
  is('and its own control still says so', dom.els['#rSaL'].textContent, 'Select all 2');

  /* one back out: half-ticked, and the row loses its class */
  tkSel.delete(OUT[1]); dom.nodes.iList[1].checked = false; dom.nodes.iList[1].tic.classList.toggle('sel', false);
  F.drawTkSa();
  is('with some of them on, the box is half-ticked',
     [dom.els['#iSaBox'].checked, dom.els['#iSaBox'].indeterminate], [false, true]);
  is('and it says how many of how many', dom.els['#iSaL'].textContent, '2 of 3 selected');

  F.tkAllShown('DN', false);
  is('untick takes them all off', [...tkSel].length, 0);
  is('back to the offer', dom.els['#iSaL'].textContent, 'Select all 3');
  is('and no row is left marked', dom.nodes.iList.map(b => b.tic.cls.has('sel')), [false, false, false]);
}

console.log('--- a filtered list is the set it offers ---');
{
  /* tkShownIds reads the rendered boxes, so a filter that renders two rows
     is a Select all over two. This is the behaviour, not an accident of it. */
  const ids = grab(/const tkShownIds = kind =>[\s\S]*?getAttribute\('data-id'\)\);/);
  is('it reads the list in the page, not the ticket array', /querySelectorAll\('#'\+\(kind==='DN'\?'iList':'rList'\)/.test(ids), true);
  is('and nothing hands it every ticket instead', /tkShownIds\(.*tickets/.test(src), false);
}

console.log('--- it is wired, and only for the owner ---');
{
  is('the inbound row calls it', /id="rSaBox"[^>]*onchange="tkAllShown\('IN',this\.checked\)"/.test(html), true);
  is('the outbound row calls it', /id="iSaBox"[^>]*onchange="tkAllShown\('DN',this\.checked\)"/.test(html), true);
  is('both start hidden', (html.match(/<div class="tsa" id="[ri]Sa" hidden>/g) || []).length, 2);
  is('and only the owner is shown one', /row\.hidden=!\(OWNER\(\)&&shown\.length\)/.test(src), true);
  is('the bar redraws the row, so one tick updates both',
     /drawTkSa\(\);\n\}/.test(src.split(/\r?\n/).join('\n')), true);
  is('a ticked row has a style to carry', /\.tlist>\.tic\.sel\{/.test(html), true);
  is('in both themes', (html.match(/\.tlist>\.tic\.sel\{/g) || []).length, 2);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
