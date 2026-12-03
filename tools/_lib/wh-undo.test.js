/* wh-undo.test.js - undo and redo inside an open note form.

     node tools/_lib/wh-undo.test.js

   WHAT IT UNDOES, AND WHAT IT MUST NEVER UNDO. A note form can run to
   a hundred rows, and one mis-click on ✕ in the middle of that used to
   be unrecoverable - the only way back was remembering what had been
   there. So the form keeps a history: a row added, a row removed, a
   field changed, a stock line picked.

   It does NOT undo a filed note, and the first assertions here are
   about that. A saved note has moved stock. Reversing it from a ⟲
   button sitting beside the row buttons would be a different and far
   more dangerous feature wearing the same clothes, and the thing that
   makes it dangerous is precisely that it would look this harmless.
   Filed movements have Delete note, which says what it will do.

   HOW IT RECORDS. The form is one small JSON object, so a step is a
   snapshot of it rather than a described action - nothing can be
   forgotten, because nothing has to be remembered to describe. Two
   identical snapshots are one step, so a redraw that changed nothing
   does not fill the history.

   AND IT MUST NOT FIGHT THE DIRTY HOLD. formDirty() reads nIn and nDn
   to decide whether to hold an incoming refresh, so a restore has to
   put the restored object back in the same global. Undoing all the way
   back to an untouched form correctly makes it not-dirty again: there
   is nothing left to protect. */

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

/* the real stack, lifted out of the page and run here. The redraws and
   the button painting are stubbed, because this is about the history,
   not about the pixels - those are checked on the rendered page. */
const grab = (re, what) => { const m = src.match(re);
  if (!m) { console.log('FAIL could not find ' + what); fail++; return ''; } return m[0]; };
const sandbox = [
  grab(/const HIST_MAX=\d+;/, 'HIST_MAX'),
  grab(/const HIST=\{[^\n]*\n?[^\n]*\};/, 'HIST'),
  'let histLock=false;',
  grab(/const histOf=[^\n]*/, 'histOf'),
  grab(/function histSnap\(w\)\{[\s\S]*?\n\}/, 'histSnap'),
  grab(/function histClear\(w\)\{[^\n]*\n?/, 'histClear'),
  grab(/function histPut\(w,str\)\{[\s\S]*?\n\}/, 'histPut'),
  grab(/function histUndo\(w\)\{[\s\S]*?\n\}/, 'histUndo'),
  grab(/function histRedo\(w\)\{[\s\S]*?\n\}/, 'histRedo')
].join('\n');

/* nIn and nDn are globals in the page; here they live on one STATE
   object so the lifted code can reassign them the way it does there */
const built = new Function('STATE', 'histPaint', 'drawInbound', 'drawDispatch',
  sandbox.replace(/\bnIn\b/g, 'STATE.nIn').replace(/\bnDn\b/g, 'STATE.nDn')
  + '; return {HIST,histSnap,histClear,histUndo,histRedo,HIST_MAX};');

const STATE = { nIn: null, nDn: null };
const H = built(STATE, () => {}, () => {}, () => {});

const rows = n => ({ type: 'IN', rows: Array.from({ length: n }, (_, i) => ({ name: 'row' + (i + 1) })) });
const names = () => (STATE.nIn ? STATE.nIn.rows.map(r => r.name) : null);

console.log('--- it records a step only when something changed ---');
{
  H.histClear('in');
  STATE.nIn = rows(1); H.histSnap('in');
  is('the first snapshot is the baseline, not a step', H.HIST.in.past.length, 0);
  H.histSnap('in');
  is('snapshotting the same state again is not a step', H.HIST.in.past.length, 0);
  STATE.nIn = rows(2); H.histSnap('in');
  is('a change is a step', H.HIST.in.past.length, 1);
  H.histSnap('in'); H.histSnap('in');
  is('and redraws that change nothing still are not', H.HIST.in.past.length, 1);
}

console.log('\n--- the mis-click, and the way back ---');
{
  H.histClear('in');
  STATE.nIn = rows(1); H.histSnap('in');
  STATE.nIn = rows(2); H.histSnap('in');
  STATE.nIn = rows(3); H.histSnap('in');
  is('three rows', names(), ['row1', 'row2', 'row3']);
  /* ✕ on the middle row */
  STATE.nIn = { type: 'IN', rows: [{ name: 'row1' }, { name: 'row3' }] }; H.histSnap('in');
  is('one is gone', names(), ['row1', 'row3']);
  H.histUndo('in');
  is('undo brings it back', names(), ['row1', 'row2', 'row3']);
  H.histRedo('in');
  is('redo takes it away again', names(), ['row1', 'row3']);
  H.histUndo('in'); H.histUndo('in');
  is('and undo keeps walking back', names(), ['row1', 'row2']);
}

console.log('\n--- the ends of the history ---');
{
  H.histClear('in');
  STATE.nIn = rows(1); H.histSnap('in');
  is('nothing to undo on a fresh form', H.HIST.in.past.length, 0);
  H.histUndo('in');
  is('and undoing anyway does nothing', names(), ['row1']);
  H.histRedo('in');
  is('nor does redoing', names(), ['row1']);
  STATE.nIn = rows(2); H.histSnap('in');
  H.histUndo('in');
  is('after an undo there is something to redo', H.HIST.in.future.length, 1);
  /* a new change throws the redo away, as every editor does */
  STATE.nIn = rows(5); H.histSnap('in');
  is('and a new change discards it', H.HIST.in.future.length, 0);
}

console.log('\n--- it is bounded ---');
{
  H.histClear('in');
  for (let i = 1; i <= H.HIST_MAX + 25; i++) { STATE.nIn = rows(i); H.histSnap('in'); }
  is('the history stops growing', H.HIST.in.past.length <= H.HIST_MAX, true);
  is('and it is the oldest steps that go, so the recent ones still undo',
     (H.histUndo('in'), STATE.nIn.rows.length), H.HIST_MAX + 24);
}

console.log('\n--- the two forms do not share a history ---');
{
  H.histClear('in'); H.histClear('out');
  STATE.nIn = rows(1); H.histSnap('in');
  STATE.nIn = rows(2); H.histSnap('in');
  STATE.nDn = { dest: 'site', rows: [{ name: 'out1' }] }; H.histSnap('out');
  is('the inbound history is its own', H.HIST.in.past.length, 1);
  is('and the outbound one is empty but for its baseline', H.HIST.out.past.length, 0);
  H.histUndo('in');
  is('undoing one does not touch the other', STATE.nDn.rows.map(r => r.name), ['out1']);
}

console.log('\n--- closing the form forgets it ---');
{
  H.histClear('in');
  STATE.nIn = rows(1); H.histSnap('in');
  STATE.nIn = rows(3); H.histSnap('in');
  is('there is a history', H.HIST.in.past.length, 1);
  H.histClear('in');
  is('and it is gone', [H.HIST.in.past.length, H.HIST.in.future.length, H.HIST.in.last], [0, 0, null]);
  /* a form that has been closed leaves no state to snapshot */
  STATE.nIn = null; H.histSnap('in');
  is('snapshotting a closed form records nothing', H.HIST.in.past.length, 0);
}

console.log('\n--- and what it must not become ---');
{
  /* THE LINE THIS FEATURE MUST NOT CROSS. Undo touches the form object
     and nothing else. If a future change makes a history step call a
     database write, the button stops meaning "put my typing back" and
     starts meaning "reverse a stock movement", which is the one thing
     it was explicitly not to do. */
  const block = (src.match(/function histPut\(w,str\)\{[\s\S]*?\n\}/) || [''])[0]
    + (src.match(/function histUndo\(w\)\{[\s\S]*?\n\}/) || [''])[0]
    + (src.match(/function histRedo\(w\)\{[\s\S]*?\n\}/) || [''])[0];
  is('undo writes nothing to the database', /DB\./.test(block), false);
  is('and files no note', /wh(Inbound|Outbound|DeleteNote|Reconcile)/.test(block), false);
  is('it only puts the form object back', /if\(w==='in'\)\{ nIn=o; drawInbound\(\); \} else \{ nDn=o; drawDispatch\(\); \}/.test(src), true);

  /* the dirty hold reads the same globals, so a restore keeps it working */
  is('the dirty hold still reads what undo writes',
     /if\(nIn&&\(nIn\.edit\|\|nIn\.rows\.some/.test(src) && /if\(nDn&&\(nDn\.edit\|\|nDn\.rows\.some/.test(src), true);

  /* typing keeps the browser's own undo */
  is('Ctrl+Z inside a text box is left to the browser',
     /tag==='TEXTAREA'\|\|\(tag==='INPUT'&&\/\^\(text\|search\|url\|tel\|email\|number\|password\|\)\$\/i\.test/.test(src), true);
  is('and Ctrl+Shift+Z redoes', /if\(k==='y'\|\|e\.shiftKey\) histRedo\(w\); else histUndo\(w\);/.test(src), true);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
