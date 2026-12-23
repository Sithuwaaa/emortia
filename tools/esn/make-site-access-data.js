/* make-site-access-data.js - write .work/removed-data/site-access-data.json
   out of the site list workbook.

     node tools/esn/make-site-access-data.js
     node tools/esn/make-site-access-data.js --book <path to .xlsx>
     node tools/esn/make-site-access-data.js --out  <path to .json>

   WHY THIS EXISTS. esn.test.js runs against the real site list, which is
   not in this repository and cannot be: GitHub Pages serves every file
   here, and the list was purged from the history for that reason. The
   export lived in .work/, which is gitignored, and on 23 December that
   folder was deleted - 83 assertions stopped running and the suite
   reported "0 failed" on either side of it.

   Calling that file regenerable is only true while something can
   regenerate it, so this is that something. What was lost was an export,
   not the data.

   WHY THE WORKBOOK AND NOT THE DATABASE. The sites table holds the same
   list and three rows more, and reading it from here is the better
   answer - but sites is behind may_read('tool:site-access'), which is on
   the tooway tier, so the publishable key this machine has is refused.
   That refusal is correct and is not worth weakening to regenerate a
   fixture. The workbook in tools/site-access/ is the file that table was
   imported from and is gitignored for the same reason, so it stays local
   and nothing has to be unlocked to read it.

   The gap is therefore real and named: this writes the 5,944 sites the
   workbook holds, and the table has 5,947. Three sites added since the
   import are not in the file. Nothing esn.test.js checks depends on
   those three - it asks whether every site in the file can find its own
   name - but a run of it is not a statement about them.

   WHAT IT WRITES. The shape esn.test.js reads, which is the Site Access
   tool's own dataset: { cols: [...], rows: [[...]] }. cols is the
   workbook's own header row, in its own order, rather than an order
   written out again here - the file should be the export, not a
   reconstruction of it that happens to satisfy the test. The test needs
   Site_ID and Site_Name to be there by name, and buildIndex also reads
   Other_Site_IDS: fourteen sites have their own ID sitting in another
   site's alias field, which is why the index makes two passes and why
   dropping the alias column would turn a real bug into a green run.

   It reads the .xlsx with tools/_lib/xlsx.js, this repository's own
   reader. SheetJS is not on this machine and is not needed for a grid of
   strings.

   The file it writes holds real site IDs, names and depot contact
   numbers. It is written under .work/ and belongs nowhere else. */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const arg = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const BOOK = arg('--book', path.join(REPO, 'tools', 'site-access',
                                     'DNS Operational Site list (UPDATED).xlsx'));
const OUT = arg('--out', path.join(REPO, '.work', 'removed-data', 'site-access-data.json'));

/* The sheet the list is on. The same workbook carries a much larger
   "Site Data" sheet, which is a different tool's dataset and a different
   set of columns; taking the first sheet by position would quietly pick
   whichever one Excel saved first. */
const SHEET = 'Sheet1';

/* Without these the index returns {} and every assertion below it passes
   against nothing, which is the failure this whole file guards against. */
const NEEDED = ['Site_ID', 'Site_Name', 'Other_Site_IDS'];

const text = v => v == null ? '' : String(v);

(async () => {
  if (!fs.existsSync(BOOK)) {
    console.log('\nNo workbook at ' + BOOK);
    console.log('It is gitignored on purpose - put the site list back there,');
    console.log('or pass one with --book.\n');
    process.exit(1);
  }

  const X = require(path.join(REPO, 'tools', '_lib', 'xlsx.js'));
  const buf = fs.readFileSync(BOOK);
  const book = await X.xlsxRead(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const sheet = book.sheets.find(s => s.name === SHEET);
  if (!sheet) {
    console.log('\nNo sheet called "' + SHEET + '" in that workbook. It has: '
      + book.sheets.map(s => s.name).join(', ') + '\n');
    process.exit(1);
  }

  const grid = sheet.rows;
  const cols = (grid[0] || []).map(text);
  const missing = NEEDED.filter(c => cols.indexOf(c) < 0);
  if (missing.length) {
    console.log('\nThat sheet is missing ' + missing.join(', ')
      + ' - without them the index is empty and the tests would pass on nothing.\n');
    process.exit(1);
  }

  /* Pad every row to the header width. A row with trailing gaps ends
     short, and a short row reads as undefined where the test expects a
     string. */
  const rows = grid.slice(1)
    .map(r => cols.map((_, i) => text(r[i])))
    .filter(r => r.some(v => v !== ''));

  const named = rows.filter(r => r[cols.indexOf('Site_Name')] !== '').length;
  if (rows.length < 5000 || named < 5000) {
    console.log('\nThat is not the site list: ' + rows.length + ' rows, '
      + named + ' of them named. Nothing written.\n');
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ cols, rows }));

  console.log('\n  ' + rows.length + ' sites, ' + cols.length + ' columns, '
    + named + ' with a name');
  console.log('  ' + OUT);
  console.log('\n  The sites table holds 5,947. Three added since the import are');
  console.log('  not in here - see the note at the top of this file.');
  console.log('\nnow run: node tools/esn/esn.test.js\n');
})().catch(e => { console.error('\n' + e.message + '\n'); process.exit(1); });
