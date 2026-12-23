/* wh-entitlement.test.js - received less issued, project by project.

     node tools/_lib/wh-entitlement.test.js

   WHAT IT GUARDS. Stock is pooled and entitlement is not: a thousand
   received for one project and five hundred for another is fifteen
   hundred on the shelf, and still only five hundred that may be issued
   against the second. The view exists to say that; these assertions
   exist so that it says it correctly before there is any data that
   could show it up.

     entitlement(code, project) = received tagged to that project
                                - issued on notes tagged to that project

   THE TWO PROJECTS ARE ASKED OF TWO DIFFERENT ROWS, and that is the
   part most likely to be "simplified" later by somebody reading the
   code without this note. A receipt belongs to the project on the stock
   row; an issue belongs to the project on the NOTE that took it. Taking
   both from the stock row makes a cross-project issue invisible - the
   one thing the view is for - and the suite would stay green, because
   today every row and every note in the database carries the same tag.
   So the cross-project case is asserted here on invented rows, where it
   can be made to happen.

   AND IT MUST NOT DISAGREE WITH THE DASHBOARD. With one project in use,
   received less issued is arithmetically Left. That is asserted against
   the page's own stock() rather than against a number typed here, so
   the day one of them changes the other has to change with it.

   Every code, project and note number below is invented. Nothing comes
   from his sheets or from the database - the project names are Greek
   letters and the codes are in the reserved synthetic range that
   identifiers.test.js knows by shape. */

const fs = require('fs');
const path = require('path');

const W = path.join(__dirname, '..', 'warehouse', 'warehouse.js');
const src = fs.readFileSync(W, 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'warehouse', 'index.html'), 'utf8');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};
const has = (name, hay, needle) => {
  if (String(hay).includes(needle)) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  looking for ' + JSON.stringify(needle));
};

const grab = (re, what) => {
  const m = src.match(re);
  if (!m) { console.log('FAIL could not find ' + what + ' in warehouse.js'); fail++; return ''; }
  return m[0];
};
const sandbox = [
  grab(/const ENT_NOPJ = [^\n]*/, 'ENT_NOPJ'),
  grab(/function entitled\(\)\{[\s\S]*?\n\}/, 'entitled'),
  grab(/function entRows\(\)\{[\s\S]*?\n\}/, 'entRows'),
  grab(/const entLine = [\s\S]*?<\/b>'\);/, 'entLine'),
  grab(/const entLi = [\s\S]*?<\/div><\/div>';/, 'entLi'),
  /* the dashboard's own figures, so the two cannot be made to disagree
     by a change to only one of them */
  grab(/function stock\(\)\{[\s\S]*?\n\}/, 'stock')
].join('\n');

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = n => Number(n || 0).toLocaleString();

let LINES = [], TICKETS = [], PROJECTS = [];
const make = () => {
  const f = new Function('lines', 'tickets', 'LOOK', 'tById', 'esc', 'fmt', 'mins', 'inProj',
    sandbox + '; return {entitled,entRows,entLine,entLi,stock,ENT_NOPJ};');
  return f(LINES, TICKETS, { project: PROJECTS }, id => TICKETS.find(t => t.id === id),
           esc, fmt, {}, () => true);
};

/* a stock row as fromDB builds one, with only the fields entitled() reads */
const row = o => ({ id: o.id, code: o.code, name: o.name || 'Material ' + o.code,
  cat: o.cat || 'Other', uom: o.uom || 'EA', qty: o.qty, project: o.project || '',
  status: o.status, pending: !!o.pending, drum: o.drum || null,
  outTicket: o.out || '', inTicket: o.in || '', loc: '', sn: '', site: '', party: '',
  siteName: '', isNew: false, reconciled: '' });
const note = (id, project) => ({ id: id, type: 'DN', project: project, date: '2026-01-02', items: [] });

console.log('\n--- a receipt belongs to the row, an issue to the note ---');
{
  PROJECTS = ['Alpha', 'Beta'];
  TICKETS = [note('TW-TEST-0101', 'Beta')];
  /* Alpha received 1,000. 200 of it went out on a BETA note. */
  LINES = [row({ id: 1, code: '1000000001', qty: 1000, project: 'Alpha', status: 'in' }),
           row({ id: 2, code: '1000000001', qty: 200, project: 'Alpha', status: 'out', out: 'TW-TEST-0101' }),
           row({ id: 3, code: '1000000001', qty: 500, project: 'Beta', status: 'in' })];
  const E = make().entitled();
  is('Alpha received everything tagged to it, issued side included',
     E.at('Alpha', '1000000001').recv, 1200);
  is('and issued none of it against itself', E.at('Alpha', '1000000001').issued, 0);
  is('so its entitlement is untouched', E.at('Alpha', '1000000001').left, 1200);
  is('Beta received its own 500', E.at('Beta', '1000000001').recv, 500);
  is('and the 200 it took off the shelf is charged to Beta',
     E.at('Beta', '1000000001').issued, 200);
  is('leaving Beta 300 it may still issue', E.at('Beta', '1000000001').left, 300);
  /* the sum is the test that nothing was counted twice or dropped */
  is('the two entitlements come to everything received less everything issued',
     E.at('Alpha', '1000000001').left + E.at('Beta', '1000000001').left, 1200 + 500 - 200);
}
{
  /* the same rows with the note tagged to Alpha instead: the charge
     moves, and nothing else does */
  PROJECTS = ['Alpha', 'Beta'];
  TICKETS = [note('TW-TEST-0101', 'Alpha')];
  LINES = [row({ id: 1, code: '1000000001', qty: 1000, project: 'Alpha', status: 'in' }),
           row({ id: 2, code: '1000000001', qty: 200, project: 'Alpha', status: 'out', out: 'TW-TEST-0101' }),
           row({ id: 3, code: '1000000001', qty: 500, project: 'Beta', status: 'in' })];
  const E = make().entitled();
  is('retagging the note moves the charge to Alpha', E.at('Alpha', '1000000001').issued, 200);
  is('and Alpha is 200 down', E.at('Alpha', '1000000001').left, 1000);
  is('while Beta is back to its full 500', E.at('Beta', '1000000001').left, 500);
  is('Beta is charged nothing', E.at('Beta', '1000000001').issued, 0);
}
{
  /* a note that is not loaded falls back to the row's own project
     rather than inventing a project of its own */
  PROJECTS = ['Alpha'];
  TICKETS = [];
  LINES = [row({ id: 1, code: '1000000001', qty: 100, project: 'Alpha', status: 'in' }),
           row({ id: 2, code: '1000000001', qty: 30, project: 'Alpha', status: 'out', out: 'TW-TEST-0199' })];
  const E = make().entitled();
  is('an issue whose note is not loaded is charged to the row it came off',
     E.at('Alpha', '1000000001').issued, 30);
  is('and nothing lands under an empty project', E.at('', '1000000001'), null);
}

console.log('\n--- nothing received is said, never shown as nought ---');
{
  PROJECTS = ['Alpha', 'Beta', 'Gamma'];
  TICKETS = [note('TW-TEST-0102', 'Gamma')];
  LINES = [row({ id: 1, code: '1000000001', qty: 100, project: 'Alpha', status: 'in' }),
           /* Gamma issued 40 of a code it never received any of */
           row({ id: 2, code: '1000000002', qty: 40, project: 'Gamma', status: 'out',
                 pending: true, out: 'TW-TEST-0102' })];
  const M = make(), E = M.entitled();
  is('Gamma has nothing at all of the first code, so it has no cell',
     E.at('Gamma', '1000000001'), null);
  is('Beta has never been used, so it has no cell either',
     E.at('Beta', '1000000001'), null);
  const g = E.at('Gamma', '1000000002');
  is('where Gamma did issue, it is marked as having received nothing', g.received, false);
  is('the figure is the overdraw, not a zero', g.left, -40);
  is('and the direct issue is remembered as direct', g.direct, 40);
  const line = M.entLine({ p: 'Gamma', v: g });
  has('the row says so in words', line, 'nothing received for this project');
  has('and still shows what was issued against it', line, '40 issued against it');
  is('it never prints "received 0"', line.includes('received 0'), false);
  is('a project with no receipts is not counted as in use', [...E.used].sort(), ['Alpha']);
  is('but it is still on the list of projects',
     E.projects, ['Alpha', 'Beta', 'Gamma']);
  is('and the list is what the lookup holds', E.listed, ['Alpha', 'Beta', 'Gamma']);
}
{
  /* a tag in the data that is no longer on the list does not vanish
     with it - the stock is still there and still belongs to somebody */
  PROJECTS = ['Alpha'];
  TICKETS = [];
  LINES = [row({ id: 1, code: '1000000001', qty: 10, project: 'Alpha', status: 'in' }),
           row({ id: 2, code: '1000000001', qty: 70, project: 'Delta', status: 'in' })];
  const E = make().entitled();
  is('a project taken off the list keeps its column',
     E.projects, ['Alpha', 'Delta']);
  is('with what it holds', E.at('Delta', '1000000001').left, 70);
  is('and it does not join the list itself', E.listed, ['Alpha']);
}

console.log('\n--- with one project it is the dashboard figure ---');
{
  /* the real shape of the database today: everything one project, a
     mix of stock, whole-line issues and direct issues */
  PROJECTS = ['Alpha', 'Beta', 'Gamma', 'Delta'];
  TICKETS = [note('TW-TEST-0103', 'Alpha'), note('TW-TEST-0104', 'Alpha')];
  LINES = [
    row({ id: 1, code: '1000000001', qty: 900, project: 'Alpha', status: 'in' }),
    row({ id: 2, code: '1000000001', qty: 100, project: 'Alpha', status: 'out', out: 'TW-TEST-0103' }),
    row({ id: 3, code: '1000000001', qty: 250, project: 'Alpha', status: 'out', pending: true, out: 'TW-TEST-0104' }),
    row({ id: 4, code: '1000000002', qty: 12, project: 'Alpha', status: 'in' }),
    row({ id: 5, code: '1000000003', qty: 40, project: 'Alpha', status: 'out', pending: true, out: 'TW-TEST-0104' })
  ];
  const M = make(), E = M.entitled(), S = M.stock();
  for (const code of ['1000000001', '1000000002', '1000000003']) {
    const e = E.at('Alpha', code), s = S.get(code);
    is(code + ': received is the dashboard\'s Received', e.recv, s.recv);
    is(code + ': issued is the dashboard\'s Issued', e.issued, s.outQty);
    is(code + ': entitlement is the dashboard\'s Left', e.left, s.left);
  }
  is('only one of the four projects is in use', E.used.size, 1);
  /* and the figures themselves, so a change to both at once is still
     caught: 900 on the shelf + 100 gone whole = 1,000 received; 350
     issued of which 250 never arrived; 650 left */
  is('the arithmetic, spelled out',
     [E.at('Alpha', '1000000001').recv, E.at('Alpha', '1000000001').issued, E.at('Alpha', '1000000001').left],
     [1000, 350, 650]);
  is('a code issued before any of it arrived reads below zero',
     E.at('Alpha', '1000000003').left, -40);
}

console.log('\n--- a drum is received by its row and cut by its note ---');
{
  PROJECTS = ['Alpha', 'Beta'];
  TICKETS = [note('TW-TEST-0105', 'Beta')];
  LINES = [row({ id: 1, code: '1000000004', qty: 700, project: 'Alpha', status: 'in', uom: 'M',
    drum: { name: 'DRUM-TEST-1', lower: 0, cur: 700, upper: 1000,
      cuts: [{ ticket: 'TW-TEST-0105', date: '2026-01-02', site: 'ZZ0101', from: 1000, to: 700, len: 300 }] } })];
  const E = make().entitled();
  is('the drum was received against the project that booked it in',
     E.at('Alpha', '1000000004').recv, 1000);
  is('and Alpha has issued none of it', E.at('Alpha', '1000000004').issued, 0);
  is('the cut is charged to the note that cut it',
     E.at('Beta', '1000000004').issued, 300);
  is('Beta received no cable of its own', E.at('Beta', '1000000004').received, false);
  is('so Beta is 300 overdrawn', E.at('Beta', '1000000004').left, -300);
}

console.log('\n--- the list he reads ---');
{
  PROJECTS = ['Alpha', 'Beta'];
  TICKETS = [note('TW-TEST-0106', 'Beta')];
  LINES = [row({ id: 1, code: '1000000001', name: 'Plenty', qty: 500, project: 'Alpha', status: 'in' }),
           row({ id: 2, code: '1000000002', name: 'Overdrawn', qty: 60, project: 'Beta',
                 status: 'out', pending: true, out: 'TW-TEST-0106' }),
           row({ id: 3, code: '1000000003', name: 'Also plenty', qty: 5, project: 'Alpha', status: 'in' })];
  const M = make(), R = M.entRows();
  is('the overdrawn material is first', R[0].code, '1000000002');
  is('by how far down it is', R[0].worst, -60);
  is('every material with anything tagged to it is listed', R.length, 3);
  is('and a material shows only the projects that have anything of it',
     R.map(r => r.per.map(x => x.p)), [['Beta'], ['Alpha'], ['Alpha']]);
  const li = M.entLi(R[0]);
  has('the row carries its own class, so nothing else using .li moves', li, 'class="li entrow"');
  has('and names the material', li, 'Overdrawn');
}

console.log('\n--- wired into the page ---');
{
  has('the tile opens the view', html, 'onclick="showEntitled()"');
  has('and has somewhere to put the count', html, 'id="kPj"');
  has('the overview fills it in', src, "$('#kPj').textContent=ENT.used.size+' of '+ENT.listed.length");
  has('the row has its own style, not .li\'s', html, '.entrow{flex-wrap:wrap}');
  /* a figure that reads below zero takes the amber this tool already
     uses for one; a colour of its own here would be overridden */
  has('a negative keeps the tool\'s existing amber', html, '.neg,.pt .q.neg{color:var(--warn) !important}');
  is('and nothing claims a red it never paints', /entg b\.neg\{color:var\(--bad\)\}/.test(html), false);
  /* the view counts; nothing in it writes */
  const block = [grab(/function entitled\(\)\{[\s\S]*?\n\}/, 'entitled'),
                 grab(/function entRows\(\)\{[\s\S]*?\n\}/, 'entRows')].join('\n');
  is('nothing in it calls the database', /\bDB\./.test(block), false);
  is('and nothing in it backfills a project tag',
     /\.project\s*=[^=]/.test(block), false);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
