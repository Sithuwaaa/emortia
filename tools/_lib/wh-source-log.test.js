/* wh-source-log.test.js - the field that moves the stock figure is logged.

     node tools/_lib/wh-source-log.test.js

   WHAT HAPPENED. On 23 December 2026 two out rows against one cable code
   stopped reading source='direct'. A direct issue reached site before the
   warehouse booked it in, so it deliberately never decremented the stock
   row and stock() subtracts it instead: left = inQty - direct. Unset the
   flag and `direct` falls, Left rises, the stock row does not move, and
   NOTHING ANYWHERE SAYS SOMETHING HAPPENED. The Overview overstated by
   1,410 m for three days. wh_activity is empty at the minute of the change.

   WHY IT COULD HIDE. wh_log's wh_items branch recorded eleven things -
   reconciled_at, sn, code, name, bin, remarks, cond, drum_name, pack,
   vendor, project - and source was not one of them. The one field that
   moves the published figure was the one field not logged. 091 adds it.

   THE REAL GUARD IS NOT "source IS LOGGED". That is one assertion and it
   would have been written the day source was added anyway. The guard is
   the DECLARED list below: every key the item editor can send is either
   logged by wh_log or named here with what it is and why it is not. A new
   editable field now fails this file until somebody decides which it is.
   That is the same mechanism media-override.test.js uses, for the same
   reason - the first draft of a list is not the problem, the twelfth
   quiet addition to it is.

   WHERE THE TWO ENDS ARE. The sending end is WH_SENDS_wh_update_item in
   tools/warehouse/warehouse.js, which whOnly() already enforces against
   the RPC. The recording end is wh_log() in supabase/091_wh_source_logged.sql.
   Both are read here, as text; nothing else connects them.

   AND THE LINE HAS TO BE READABLE. A log entry that renders as "Stock
   details changed" is the entry that was missed. The Inbox is checked for
   its own line for this action at the end. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
/* READ WITH THE LINE ENDINGS NORMALISED. Git hands these files back with CRLF
   on this machine, and a pattern anchored on \n then matches nothing - the first
   run of this file went green, the files were committed, git rewrote them, and
   the next run could not find the block it checks. Every multi-line pattern
   below depends on this. */
const lf = s => s.split('\r\n').join('\n');

const whJs  = lf(fs.readFileSync(path.join(ROOT, 'tools', 'warehouse', 'warehouse.js'), 'utf8'));
const whIdx = lf(fs.readFileSync(path.join(ROOT, 'tools', 'warehouse', 'index.html'), 'utf8'));
const sql   = lf(fs.readFileSync(path.join(ROOT, 'supabase', '091_wh_source_logged.sql'), 'utf8'));

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- what the editor can send -------------------------------------- */

const decl = whJs.match(/const WH_SENDS_wh_update_item\s*=\s*\{([\s\S]*?)\}\s*;/);
if (!decl) { console.log('FAIL WH_SENDS_wh_update_item not found in warehouse.js'); process.exit(1); }
const SENDS = decl[1].match(/([a-z_]+)\s*:/g).map(s => s.replace(/\s*:$/, ''))
  .filter(k => k !== 'id');   // id names the row, it is not a field of it

is('the editor sends 21 fields', SENDS.length, 21);

/* ---- what wh_log records ------------------------------------------- */

const branch = sql.match(/if TG_TABLE_NAME = 'wh_items' then([\s\S]*?)\n    return null;\n  end if;/);
if (!branch) { console.log('FAIL the wh_items branch of wh_log was not found in 091'); process.exit(1); }
const B = branch[1];

/* A FIELD IS LOGGED WHEN ITS CHANGE IS DETECTED, not when its name appears.
   The first draft of this read every `new.<field>` in the branch and called
   qty logged - qty is passed as the QUANTITY ON other lines (the reconcile
   line, the source line, the removal line) and its own change is never
   compared. A detector that counts a field as covered because it is
   mentioned is how the gap this file exists for got missed in the first
   place. So only the conditions count: `if ... then`, `elsif ... then`. */
const CONDS = (B.match(/\b(?:els)?if ([\s\S]*?) then\b/g) || []).join('\n');
const LOGGED = SENDS.filter(k => new RegExp('new\\.' + k + '\\b').test(CONDS));

/* ---- the declared gap ----------------------------------------------
   Each of these can be changed from the item editor and leaves no line in
   the Inbox. They are NOT equivalent to each other and the reasons are not
   interchangeable, so each carries its own. Nothing here is a decision to
   leave it that way for good - it is the debt, written down, in the file
   that fails when it grows. */

const NOT_LOGGED = {
  cat:            'category. Cosmetic grouping on the dashboard; moves no figure. Lowest of these.',
  uom:            'unit. Changing M to EA would make every figure for the code mean something else. ' +
                  'ARGUABLY THE WORST OF THESE and the next one to log.',
  qty:            'quantity. Moves the figure directly - but a quantity edit from this form is the ' +
                  'correction path 088 describes, and the Inbox already carries the line and note ' +
                  'quantities it is reconciled against. Logging it needs its own wording, not a diff.',
  reservation_no: 'the reservation it came in against. Paperwork; 066 added it so a counter typo ' +
                  'could be corrected at all, which is the opposite of a change worth alarming on.',
  site_id:        'site it came from. Paperwork, same as the above.',
  site_name:      'site name it came from. Paperwork, same as the above.',
  from_wh:        'which warehouse it came from. Paperwork, same as the above.',
  drum_lower:     'drum reading, lower. The drum guards and wh-drum-balance.test.js cover these ' +
                  'four arithmetically; a log line would not be what catches a wrong one.',
  drum_upper:     'drum reading, upper. As above.',
  read_start:     'cut reading, start. As above.',
  read_end:       'cut reading, end. As above.',
};

is('source is logged', LOGGED.includes('source'), true);
is('every field the editor sends is logged or declared',
   SENDS.filter(k => !LOGGED.includes(k) && !(k in NOT_LOGGED)), []);
is('nothing is declared that is also logged',
   Object.keys(NOT_LOGGED).filter(k => LOGGED.includes(k)), []);
is('nothing is declared that the editor cannot send',
   Object.keys(NOT_LOGGED).filter(k => !SENDS.includes(k)), []);
is('the logged ones, in full', LOGGED.slice().sort(),
   ['bin', 'code', 'cond', 'drum_name', 'name', 'project', 'remarks', 'sn', 'source', 'vendor']);
is('qty is NOT counted as logged just because the branch mentions it',
   [/new\.qty\b/.test(B), LOGGED.includes('qty')], [true, false]);
is('the gap is 11 fields, and this number is the debt',
   Object.keys(NOT_LOGGED).length, 11);
is('  10 logged + 11 declared is all 21', LOGGED.length + Object.keys(NOT_LOGGED).length, 21);

/* ---- the source line says enough to act on -------------------------- */

is('the source line carries both values',
   /coalesce\(nullif\(old\.source, ''\), '\(none\)'\)[\s\S]{0,80}coalesce\(nullif\(new\.source, ''\), '\(none\)'\)/.test(B),
   true);
is('and whether the change crossed the direct boundary',
   /\(old\.source = 'direct'\) is distinct from \(new\.source = 'direct'\)/.test(B), true);
is('  which is the only part of a source change that moves a figure',
   /Left falls by this quantity[\s\S]{0,200}Left rises by this quantity/.test(B), true);
is('it is its own action, not folded into edit', /'source', 'item'/.test(B), true);
is('it carries the quantity, so the line says how much moved',
   /'source', 'item'[\s\S]{0,900}new\.id::text, new\.qty\)/.test(B), true);

/* ---- a row records who ---------------------------------------------- */

is('updated_by is added', /add column if not exists updated_by uuid/.test(sql), true);
is('it is stamped by a trigger, not by a caller',
   /new\.updated_by = auth\.uid\(\)/.test(sql), true);
is('on every write, so no path can leave it out',
   /before insert or update on wh_items/.test(sql), true);
is('  and it is not carried forward when there is no signed-in user',
   /coalesce\(auth\.uid\(\)/.test(sql), false);
is('the column says what null means',
   /Null means no signed-in/.test(sql), true);

/* ---- the Inbox shows it ---------------------------------------------- */

is('the Inbox gives a source change its own line',
   /a\.action === 'source'/.test(whIdx), true);
is('  and does not leave it falling through to "Stock details changed"',
   whIdx.indexOf("a.action === 'source'") < whIdx.indexOf("'Stock details changed'"), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
