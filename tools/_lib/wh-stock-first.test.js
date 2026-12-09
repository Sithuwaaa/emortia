/* wh-stock-first.test.js - typing a code finds the shelf, not the catalogue.

     node tools/_lib/wh-stock-first.test.js

   WHAT HAPPENED. 320 m of one power cable went to a site and the note
   filed it as a DIRECT ISSUE - the shape that means "we do not have
   this, receive it later" - while two loose lengths of that very code,
   3,300 m and 50 m, sat in stock. Two rules were suspected: that cable
   is excluded from matching, or that a part quantity smaller than the
   line it came from was not accepted.

   NEITHER HAD FIRED. The matcher the Excel import uses, impOutMatch,
   takes that row correctly: it finds the bigger loose line and sends
   part:320. The manual outbound form never asked it. dClose - the
   handler that runs when the material box loses focus - looked the
   typed value up as a SERIAL, and then handed anything of six digits
   or more to dPickMC, the CATALOGUE lookup. dPickMC sets lineId:null
   as its entire purpose; it exists for the row that is not in stock.

   So this was never about cable. ANY material typed by code and tabbed
   out of went out as a direct issue, and the stock stayed on the shelf.
   Cable merely made it audible: dPickMC also sets cable:true and blanks
   the quantity, so the row then demanded two readings for a length that
   was already in the warehouse.

   WHY A TEST AND NOT A READ-THROUGH. Reading the matcher is what cost
   the first hour - it is correct, and it says so plainly. The defect
   was in which of two branches a blur took, and only running both
   branches on the same two lines shows it. So the functions are lifted
   out of the page and run: dAc to see what the list OFFERED, dClose to
   see what leaving the box CHOSE. The bug is reproduced first, against
   dClose as it was, and the shipped version is then held to the
   opposite answer on the same input.

   RESERVED IDENTIFIERS ONLY. Nothing here is a real material code,
   site or serial - 1000000861 and ZZ0041 are from the synthetic
   ranges, and the real figures that provoked this live in the prose
   above and nowhere a fixture can reach. */

const fs = require('fs');
const path = require('path');

const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
const src = fs.readFileSync(W, 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

const grab = re => {
  const m = src.match(re);
  if (!m) throw new Error('not found in warehouse.js: ' + re);
  return m[0];
};

const PARTS = {
  usedIds:   grab(/const usedIds=\(\)=>[^\n]*/),
  stockHits: grab(/function stockHits\(v,n\)\{[\s\S]*?\n\}/),
  dAc:       grab(/function dAc\(i,el\)\{[\s\S]*?\n\}/),
  dClose:    grab(/function dClose\(i,el\)\{[\s\S]*?\n\}/),
  /* dClose no longer sorts the loose lines itself - it asks bestLoose,
     the one helper impOutMatch also asks, so the typed path and the
     imported path cannot drift apart on which line they take. */
  bestLoose: grab(/function bestLoose\(cands, leftOf\)\{[\s\S]*?\n\}/),
  /* and dClose will not take a length that arrived after the note is
     dated, so the rule and the clock it reads come with it */
  today:     grab(/const today=\(\)=>[^\n]*/),
  outAsOf:   grab(/const outAsOf=[^\n]*/),
  dPickLine: grab(/function dPickLine\(i,id\)\{[^\n]*\n?/),
  dPickMC:   grab(/function dPickMC\(i,code\)\{[^\n]*\n?/),
  dFree:     grab(/function dFree\(i\)\{[^\n]*\n?/),
};

/* ---- the world those seven functions need ---------------------- */
const esc = s => String(s ?? '').replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = n => Number(n || 0).toLocaleString();
const shortCat = c => c || 'Other';

/* one synthetic power cable code, two loose lengths of it, neither on
   a drum and neither serialised - his case, in the reserved range */
const CODE = '1000000861';
const NAME = 'ZZ PWR CBL SYNTH 95SQMM';
const freshLines = () => [
  { id: 11, code: CODE, name: NAME, cat: 'Power', uom: 'M', qty: 3300, sn: '', status: 'in', drum: null, party: null, loc: 'DY-01', source: 'wh' },
  { id: 12, code: CODE, name: NAME, cat: 'Power', uom: 'M', qty: 50, sn: '', status: 'in', drum: null, party: null, loc: 'DY-01', source: 'wh' },
];

function build(parts) {
  const made = new Function('lines', 'MC', 'newMats', 'esc', 'fmt', 'shortCat', 'DOM',
    `let nDn=null;
     const $=sel=>DOM(sel);
     const lById=id=>lines.find(L=>L.id===id);
     function lookup(code){ return MC.get(code)||newMats.get(code); }
     function placeAc(){}
     function originOf(){ return ''; }
     function drawDRows(){ DOM.drew=(DOM.drew||0)+1; }
     ${Object.values(parts).join('\n')}
     return {dAc,dClose,dPickLine,dPickMC,usedIds,stockHits,
             setN:x=>{nDn=x},getN:()=>nDn};`);
  const lines = freshLines();
  const MC = new Map([[CODE, { code: CODE, name: NAME, cat: 'Power' }]]);
  /* one box per selector, kept, so what the page wrote into it can be
     read back - a fresh stub per call would throw the markup away */
  const boxes = {};
  const DOM = sel => (boxes[sel] || (boxes[sel] = { sel, hidden: false, innerHTML: '', value: '' }));
  const F = made(lines, MC, new Map(), esc, fmt, shortCat, DOM);
  F.lines = lines;
  F.boxes = boxes;
  F.setN({ dest: 'site', site: 'ZZ0041', project: 'ZZ Synth D1', rows: [{}] });
  return F;
}

/* what a row became: the three shapes the outbound form can hold */
const shapeOf = r => r.lineId ? 'STOCK LINE ' + r.lineId
  : (r.code ? 'DIRECT ISSUE' : 'MANUAL');

console.log('--- the list offered the shelf first; it always did ---');
{
  /* dAc builds the dropdown's markup, so the order the two sections
     come out in is readable: IN STOCK, then NOT IN STOCK. That heading
     order is the thing dClose was contradicting. */
  const F = build(PARTS);
  F.dAc(0, { value: CODE });
  const html = F.boxes['#dac0'].innerHTML;
  is('both loose lengths are offered as in stock', F.stockHits(CODE, 6).map(L => L.id), [11, 12]);
  is('nothing is offered for a string no line carries', F.stockHits('nothing-like-this', 6).length, 0);
  is('the list opened', F.boxes['#dac0'].hidden, false);
  is('the shelf is the first section', /IN STOCK/.test(html), true);
  is('the catalogue is the second, and says what picking it means',
     /IN STOCK[\s\S]*NOT IN STOCK · DIRECT ISSUE, RECEIVE LATER/.test(html), true);
  is('clicking a stock row calls dPickLine', /dPickLine\(0,11\)/.test(html), true);
  is('and clicking the catalogue row calls dPickMC',
     new RegExp("dPickMC\\(0,'" + CODE + "'\\)").test(html), true);
}

console.log('\n--- the bug, reproduced on dClose as it was ---');
{
  /* dClose with the stock lookup taken back out: the serial find, then
     straight to the catalogue, which is what shipped until now */
  const was = Object.assign({}, PARTS);
  /* the block ends on whichever line hands the chosen line to
     dPickLine. That used to be loose[0] straight out of a sort; since
     the import matcher and this one were made to share bestLoose it is
     best instead. Anchoring on the comment's opening and on
     dPickLine survives that, and the assertion below checks the strip
     actually happened rather than trusting it. */
  was.dClose = PARTS.dClose
    .replace(/\n  \/\* TYPING A CODE LOOKS AT THE SHELF[\s\S]*?return dPickLine\(i,(?:loose\[0\]|best)\.id\);/, '');
  is('the old branch really was removed for this test',
     /THE SHELF BEFORE THE CATALOGUE/.test(was.dClose), false);
  is('and the serial lookup it used to end at is still there',
     /const sn=lines\.find/.test(was.dClose), true);

  const F = build(was);
  F.dClose(0, { value: CODE });
  const r = F.getN().rows[0];
  is('typing the code and leaving the box filed a direct issue', shapeOf(r), 'DIRECT ISSUE');
  is('the stock line was never claimed', r.lineId ?? null, null);
  is('and because the name says CBL it demanded readings', !!r.cable, true);
  is('with the quantity blanked out', r.qty, '');
  is('while 3,350 m of it sat in stock, untouched',
     F.lines.filter(L => L.status === 'in').reduce((n, L) => n + L.qty, 0), 3350);
}

console.log('\n--- what it does now ---');
{
  const F = build(PARTS);
  F.dClose(0, { value: CODE });
  const r = F.getN().rows[0];
  is('typing the code takes a line off the shelf', shapeOf(r), 'STOCK LINE 11');
  is('the LARGEST loose line, so a part of any size fits', r.qty, 3300);
  is('it is not a cable-piece row - the length is already known', !!r.cable, false);
  is('and it is marked known, not new', r.known, true);
  is('the box shows the material code, not the serial or the drum', r.q, CODE);
}

console.log('\n--- the rules it keeps from the import matcher ---');
{
  /* these are impOutMatch's reasons, asserted on the form's path:
     a serial is an identity, a drum needs a reading, and a line
     already on this note cannot be taken twice */
  const F = build(PARTS);
  F.lines[0].sn = 'ZZSN00041';
  F.dClose(0, { value: CODE });
  is('a serialised line is not picked by its code alone', shapeOf(F.getN().rows[0]), 'STOCK LINE 12');

  const G = build(PARTS);
  G.lines[0].sn = 'ZZSN00041';
  G.lines[1].sn = 'ZZSN00042';
  G.dClose(0, { value: CODE });
  is('with every line serialised it falls through to the catalogue',
     shapeOf(G.getN().rows[0]), 'DIRECT ISSUE');

  const H = build(PARTS);
  H.lines[0].drum = { name: 'ZZ-H9', lower: 0, upper: 3300 };
  H.dClose(0, { value: CODE });
  is('a drum is not picked by code either - it comes off by reading',
     shapeOf(H.getN().rows[0]), 'STOCK LINE 12');

  const I = build(PARTS);
  I.getN().rows = [{ lineId: 11, code: CODE, name: NAME, qty: 3300 }, {}];
  I.dClose(1, { value: CODE });
  is('a line already on this note is not claimed twice',
     shapeOf(I.getN().rows[1]), 'STOCK LINE 12');

  const J = build(PARTS);
  J.lines.forEach(L => { L.status = 'out'; });
  J.dClose(0, { value: CODE });
  is('and what has gone out is not in stock to be found',
     shapeOf(J.getN().rows[0]), 'DIRECT ISSUE');

  const K = build(PARTS);
  K.lines.forEach(L => { L.party = 'ZZ Synth Contractor'; });
  K.dClose(0, { value: CODE });
  is('nor is 3rd party material sitting with us',
     shapeOf(K.getN().rows[0]), 'DIRECT ISSUE');
}

console.log('\n--- a serial still wins, and a scan still works ---');
{
  const F = build(PARTS);
  F.lines.push({ id: 13, code: '1000000862', name: 'ZZ RRU SYNTH B2', cat: 'RRU',
    uom: 'EA', qty: 1, sn: 'ZZSN00077', status: 'in', drum: null, party: null, loc: 'DY-01' });
  F.dClose(0, { value: 'zzsn00077' });
  const r = F.getN().rows[0];
  is('scanning a serial finds its line, in any case', shapeOf(r), 'STOCK LINE 13');
  is('and the code box shows the code, not the serial', r.q, '1000000862');
}

console.log('\n--- a code the shelf and the catalogue have never heard of ---');
{
  const F = build(PARTS);
  F.dClose(0, { value: '1000000999' });
  const r = F.getN().rows[0];
  is('still names itself rather than leaving a row that cannot be saved',
     [shapeOf(r), r.name, r.known], ['DIRECT ISSUE', '1000000999', false]);
}

console.log('\n--- and the two paths now agree ---');
{
  /* the same two lines, the same 320 m, through the importer's matcher:
     the point of the fix is that these no longer disagree */
  const M = new Function(
    grab(/const impOutAvail=[^\n]*/) + '\n' +
    grab(/const partable=[^\n]*/) + '\n' +
    grab(/const today=\(\)=>[^\n]*/) + '\n' +
    grab(/function impDate\(v\)\{[\s\S]*?\n\}/) + '\n' +
    grab(/const outAsOf=[^\n]*/) + '\n' +
    grab(/function bestLoose\(cands, leftOf\)\{[\s\S]*?\n\}/) + '\n' +
    grab(/function impOutMatch\(rows,all\)\{[\s\S]*?\n\}/) +
    '\nreturn {impOutMatch,partable};')();
  const lines = freshLines();
  const [row] = M.impOutMatch([{ code: CODE, name: NAME, qty: 320, uom: 'M', sn: '' }], lines);
  is('the importer matches the row', row.lineId, 11);
  const L = lines.find(x => x.id === row.lineId);
  is('and sends it as a part of that line',
     (M.partable(L) && +row.qty > 0 && +row.qty < L.qty) ? +row.qty : null, 320);

  const F = build(PARTS);
  F.dClose(0, { value: CODE });
  is('and the form now reaches the same line', F.getN().rows[0].lineId, 11);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
