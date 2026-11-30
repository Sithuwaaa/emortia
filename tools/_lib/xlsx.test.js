/* xlsx.test.js - reading a workbook, against workbooks built here.

     node tools/_lib/xlsx.test.js

   The importer used to say an .xlsx could not be read, and he keeps
   the warehouse in two of them. xlsx.js reads one with nothing
   shipped to do it - a zip, three XML files and a regex each.

   THE FIXTURES ARE BUILT, NOT COPIED. His own workbooks are full of
   real site codes, reservations and serials, so none of them is in
   this file; the zip writer below makes synthetic ones with the same
   SHAPE. It writes stored entries rather than deflated, which also
   exercises the branch Excel never produces and a hand-written file
   always does.

   WHAT THE SHAPES ARE, measured off his two files rather than
   guessed: a header row, a row of SUBTOTAL counts under it, data from
   row 3, dates held as serial numbers under a date style, gaps where
   a cell is empty, and - in the outbound one - 4,982 blank rows of
   5,825 padding the sheet out. Every one of those is a way to get the
   columns wrong, so every one of them is here. */

const { xlsxRead, xlsxParts } = require('./xlsx.js');

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};

/* ---- a zip writer, so a workbook can exist without a file ---------- */

const CRC = (() => { const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t; })();
const crc32 = b => { let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0; };

function zip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name), db = enc.encode(text), c = crc32(db);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 0, true);
    lh.setUint32(14, c, true); lh.setUint32(18, db.length, true); lh.setUint32(22, db.length, true);
    lh.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(lh.buffer), nb, db);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(6, 20, true); ch.setUint16(10, 0, true);
    ch.setUint32(16, c, true); ch.setUint32(20, db.length, true); ch.setUint32(24, db.length, true);
    ch.setUint16(28, nb.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), nb);
    off += 30 + nb.length + db.length;
  }
  const cs = central.reduce((a, b) => a + b.length, 0);
  const eo = new DataView(new ArrayBuffer(22));
  eo.setUint32(0, 0x06054b50, true); eo.setUint16(8, files.length, true);
  eo.setUint16(10, files.length, true); eo.setUint32(12, cs, true); eo.setUint32(16, off, true);
  const all = parts.concat(central, [new Uint8Array(eo.buffer)]);
  const total = all.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let p = 0; for (const b of all) { out.set(b, p); p += b.length; }
  return out.buffer;
}

const xesc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const colL = i => { let s = '', n = i + 1;
  while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s; };

/* a cell is a string, a number, {serial} for a date, or null for a gap */
function sheetXml(rows) {
  return '<?xml version="1.0"?><worksheet><sheetData>' + rows.map((r, ri) =>
    '<row r="' + (ri + 1) + '">' + r.map((c, ci) => {
      if (c === null || c === undefined || c === '') return '';
      const ref = colL(ci) + (ri + 1);
      /* PRESENT AND EMPTY IS NOT THE SAME AS ABSENT. Excel writes a
         styled cell with no value as <c r="G9" s="11"/>, and every
         fixture here said "gap" by leaving the cell out of the XML
         altogether - which the reader places correctly from the next
         cell's letter. So the thirteen self-closing tags in this file
         never once sat between two populated cells, and the fault
         below outlived the reader because of it. */
      if (typeof c === 'object' && c.blank) return '<c r="' + ref + '" s="0"/>';
      if (typeof c === 'object' && c.serial != null) return '<c r="' + ref + '" s="1"><v>' + c.serial + '</v></c>';
      if (typeof c === 'object' && c.shared != null) return '<c r="' + ref + '" t="s"><v>' + c.shared + '</v></c>';
      if (typeof c === 'number') return '<c r="' + ref + '"><v>' + c + '</v></c>';
      return '<c r="' + ref + '" t="inlineStr"><is><t>' + xesc(c) + '</t></is></c>';
    }).join('') + '</row>').join('') + '</sheetData></worksheet>';
}

function book(sheets, opts) {
  opts = opts || {};
  const files = [
    ['xl/workbook.xml', '<?xml version="1.0"?><workbook><sheets>' +
      sheets.map((s, i) => '<sheet name="' + xesc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') +
      '</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships>' +
      sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
      '</Relationships>'],
    /* style 0 is plain, style 1 is a date - the same two his file uses */
    ['xl/styles.xml', '<?xml version="1.0"?><styleSheet>' +
      '<numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>' +
      '<numFmt numFmtId="165" formatCode="#,##0"/></numFmts>' +
      '<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>']
  ];
  if (opts.shared) files.push(['xl/sharedStrings.xml',
    /* null is an EMPTY shared string, <si/>, which a real sheet writes
       for a cell someone blanked. Same shape as the empty cell. */
    '<?xml version="1.0"?><sst>' + opts.shared.map(x =>
      x === null ? '<si/>' : '<si>' + x + '</si>').join('') + '</sst>']);
  sheets.forEach((s, i) => files.push(['xl/worksheets/sheet' + (i + 1) + '.xml', sheetXml(s.rows)]));
  return zip(files);
}

/* ---- the shape of his inbound sheet, with synthetic values -------- */

const HEAD = ['Site ID', 'Site Name', 'Inbound  Date', 'Project', 'Received by', 'WH',
  'Reservation No/Box No', 'Material Code', 'Description', 'UOM', 'Qty', 'SN', 'WH location', 'Notes'];

(async () => {
  console.log('--- a workbook shaped like his ---');
  {
    const b = book([{ name: 'All Collected', rows: [
      HEAD,
      [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 2, 0],            /* the counts row */
      ['ZZ0071', 'Synthetic site', { serial: 46295 }, 'ZZ Project', 'Sitha', 'ACE',
       1700123, 1000000200, 'ZZ_JUMPER_1M', 'EA', 30, null, 'DY-01', null],
      ['ZZ0072', 'Other site', '13/11/2026', 'ZZ Project', 'Sitha', 'ACE',
       1700456, 1000000201, 'ZZ_RRU', 'EA', 1, 'SN-ZZ-9', 'DY-02', null],
      ['', '', '', '', '', '', '', '', '', '', '', '', '', '']   /* padding */
    ] }]);
    const r = await xlsxRead(b);
    is('one sheet, named', r.sheets.map(s => s.name), ['All Collected']);
    const rows = r.sheets[0].rows;
    is('the header reads back exactly, double space and all', rows[0], HEAD);
    is('"Inbound  Date" really does carry two spaces', rows[0][2], 'Inbound  Date');
    is('the counts row is there to be skipped later',
       rows[1].every(c => /^\d+$/.test(String(c))), true);

    /* THE ONE THAT MATTERS MOST: a gap must not slide the columns */
    is('a row with a gap keeps its columns', rows[2].length, 13);
    is('the material code is under Material Code', rows[2][7], '1000000200');
    is('the quantity is under Qty', rows[2][10], '30');
    is('the empty serial is empty, not the next value', rows[2][11], '');
    is('and the bin is still the bin', rows[2][12], 'DY-01');

    /* a date is a number in a spreadsheet */
    /* 46295 is 30 September 2026. I first wrote 12 November here,
       which was an assumption carried over from a text fixture and not
       a computed date - the constant is checked against three serials
       whose dates are well known, below. */
    is('a date serial under a date style becomes a date', rows[2][2], '2026-09-30');
    is('a date typed as text is left as text', rows[3][2], '13/11/2026');
    is('and a plain number is not mistaken for one', rows[2][6], '1700123');
  }

  console.log('\n--- shared strings, which Excel always uses ---');
  {
    const b = book([{ name: 'S', rows: [[{ shared: 0 }, { shared: 1 }, { shared: 2 }]] }],
      { shared: ['<t>Plain</t>', '<r><t>Split </t></r><r><t>across runs</t></r>', '<t>Amp &amp; &lt;tag&gt;</t>'] });
    const rows = (await xlsxRead(b)).sheets[0].rows;
    is('a plain shared string', rows[0][0], 'Plain');
    is('one Excel split into runs comes back whole', rows[0][1], 'Split across runs');
    is('and the escapes are undone once, not twice', rows[0][2], 'Amp & <tag>');
  }

  console.log('\n--- more than one sheet ---');
  {
    const b = book([{ name: 'Notes', rows: [['just a note']] },
                    { name: 'Outbound', rows: [['Site ID', 'Qty']] }]);
    const r = await xlsxRead(b);
    is('both are read, in order', r.sheets.map(s => s.name), ['Notes', 'Outbound']);
    is('and each keeps its own rows', r.sheets[1].rows[0], ['Site ID', 'Qty']);
  }

  console.log('\n--- what it says when it cannot read something ---');
  {
    let msg = '';
    try { await xlsxRead(new TextEncoder().encode('Site ID,Qty\nZZ0071,3').buffer); }
    catch (e) { msg = e.message; }
    is('a csv handed to it is refused by name', /not a \.xlsx/.test(msg), true);

    msg = '';
    try { await xlsxRead(zip([['hello.txt', 'not a workbook']])); }
    catch (e) { msg = e.message; }
    is('a zip that is not a workbook says which part is missing',
       /no xl\/workbook\.xml/.test(msg), true);
  }

  console.log('\n--- the pieces, on their own ---');
  {
    const { serialDate, colIndex, dateStyles, unesc } = xlsxParts;
    is('the epoch is right', serialDate(46295), '2026-09-30');
    is('checked against serials whose dates are known',
       [serialDate(45292), serialDate(44927), serialDate(25569)],
       ['2024-01-01', '2023-01-01', '1970-01-01']);
    is('and so is a date either side of it',
       [serialDate(46294), serialDate(46296)], ['2026-09-29', '2026-10-01']);
    /* Excel thinks 1900 was a leap year; serials inside that fiction
       are a day out, so they are left as numbers */
    is('a serial inside the 1900 fiction is not turned into a date', serialDate(59), null);
    is('nor is zero or a negative', [serialDate(0), serialDate(-5)], [null, null]);
    is('columns are read from their letters', [colIndex('A1'), colIndex('Z9'), colIndex('AA3'), colIndex('AB100')],
       [0, 25, 26, 27]);
    is('a style whose format has no date field is not a date style',
       [...dateStyles('<numFmts><numFmt numFmtId="165" formatCode="#,##0"/></numFmts>'
         + '<cellXfs><xf numFmtId="165"/></cellXfs>')], []);
    is('one whose format does, is',
       [...dateStyles('<numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>'
         + '<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>')], [1]);
    is('a built-in date format needs no declaration',
       [...dateStyles('<cellXfs><xf numFmtId="14"/></cellXfs>')], [0]);
    is('and a quoted d in a format string does not make it one',
       [...dateStyles('<numFmts><numFmt numFmtId="166" formatCode="0.00&quot;d&quot;"/></numFmts>'
         + '<cellXfs><xf numFmtId="166"/></cellXfs>')], []);
    is('an ampersand that was escaped twice comes back once', unesc('a &amp;lt; b'), 'a &lt; b');
  }

  /* ================================================================
     A GAP IN THE MIDDLE OF A ROW
     ================================================================
     Found on his inbound sheet: 605 rows parsed differently from what
     the file says, 477 losing column H and 129 losing column I.

     The cause is the order of the alternation that splits cells out of
     a row. <c\b[^>]*> matches the "/" of a self-closing tag, because
     "/" is not ">", so for <c r="G9" s="11"/> the first branch wins
     and then runs on to the NEXT cell's </c>. Two cells come back as
     one match: it takes its reference from the empty cell and its
     value from the populated one, so the value lands a column to the
     left and the column it belongs to reads empty.

     A TRAILING gap cannot show this - there is no later </c> in the
     row for the first branch to reach, so it fails and the
     self-closing branch matches correctly. That is the whole reason
     his row 3 looked right while row 273 did not, and the reason
     every fixture here passed.

     So these put the gap in the middle, and check each value against
     the column letter it was written to rather than its position in
     the returned list. A shifted row is still a list of plausible
     values; only the reference says which column each one is in.

     THE NUMBERS FROM THE REAL SHEET, kept because they are the check
     the next import should be held to. His inbound file, 1165 data
     rows, counted straight out of the XML without going through this
     reader at all:

         1032  a material code and a description
          129  a description and no code
            0  a code and no description
            4  neither

     and by column: Site ID 839, Reservation 684, Material Code 1032,
     Description 1161. A reader that disagrees with those on that file
     is wrong, whatever its own totals say - the broken one returned
     684 codes and 1032 descriptions, which is the same four numbers
     shifted one column left and looks perfectly reasonable on its own.

     None of that file is in this repository and none of it can be: it
     is live Dialog data. Everything below is built here, in the
     reserved ranges, which is the only thing these assertions prove. */
  const { colIndex } = xlsxParts;
  console.log('\n--- a gap in the middle of a row ---');
  {
    const B = { blank: true };
    const b = await xlsxRead(book([{ name: 'Gaps', rows: [
      /* A        B      C        D      E    F        G */
      ['keep-a',  B,    'keep-c', B,    1700001, B,   'keep-g'],
      ['t-a',    't-b', 't-c',    B,     B,     B,     B     ],
      [B,        'lead-b', B,    'lead-d', B,  B,     'lead-g']
    ] }]));
    const rows = b.sheets[0].rows;
    /* by reference: column letter -> what was written there */
    const at = (r, letter) => rows[r][colIndex(letter + (r + 1))];
    is('the value after a gap keeps its own column', at(0, 'C'), 'keep-c');
    is('and the gap itself reads empty', at(0, 'B'), '');
    is('a second gap does not move the one after it', at(0, 'E'), '1700001');
    is('nor does a third', at(0, 'G'), 'keep-g');
    is('every populated cell of that row is where it was written',
       ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(L => at(0, L)),
       ['keep-a', '', 'keep-c', '', '1700001', '', 'keep-g']);

    /* the control: trailing gaps were always fine, which is why this
       went unnoticed - so it is asserted, not assumed */
    is('trailing gaps still read correctly',
       ['A', 'B', 'C'].map(L => at(1, L)), ['t-a', 't-b', 't-c']);

    /* and a row that OPENS with a gap */
    is('a row that starts with a gap is not shifted either',
       ['A', 'B', 'C', 'D', 'G'].map(L => at(2, L)),
       ['', 'lead-b', '', 'lead-d', 'lead-g']);
  }

  console.log('\n--- and the same fault in sharedStrings ---');
  {
    /* <si\b[\s\S]*?</si> has the same problem with <si/>: an empty
       shared string swallows the next one, and then EVERY text value
       after it in the whole workbook is off by one. Nothing in his
       sheet happens to hit it today, which is the best possible time
       to assert it. */
    const b = await xlsxRead(book([{ name: 'S', rows: [
      [{ shared: 0 }, { shared: 1 }, { shared: 2 }, { shared: 3 }]
    ] }], { shared: ['<t>first</t>', null, '<t>third</t>', '<t>fourth</t>'] }));
    const r = b.sheets[0].rows[0];
    is('an empty shared string does not swallow the next one',
       [r[0], r[1], r[2], r[3]], ['first', '', 'third', 'fourth']);
    is('and the table still has every entry',
       xlsxParts.sharedStrings('<sst><si><t>a</t></si><si/><si><t>c</t></si></sst>'),
       ['a', '', 'c']);
  }

  console.log('\n--- the shape of his sheet, with the gaps it really has ---');
  {
    /* The 14 columns of his inbound sheet, with interior gaps in the
       columns that actually carry them - Reservation, Material Code,
       Description, SN - and nothing real in any of them. */
    const B = { blank: true };
    const rows = [
      HEAD,
      ['ZZ0001', 'Synthetic site one', { serial: 46295 }, 'Demo One', 'Tester', 'ZZWH-A',
       1700001, 1000000301, 'Synthetic bracket', 'EA', 1, 'ZZSN0001', B, B],
      /* reservation missing, code and description present */
      ['ZZ0002', 'Synthetic site two', { serial: 46296 }, 'Demo One', 'Tester', 'ZZWH-A',
       B, 1000000302, 'Synthetic radio', 'EA', 2, B, B, B],
      /* code missing, description present - 129 of his rows */
      ['ZZ0003', 'Synthetic site three', { serial: 46297 }, 'Demo One', 'Tester', 'ZZWH-B',
       1700003, B, 'Synthetic antenna', 'EA', 3, B, B, B],
      /* description missing, code present */
      ['ZZ0004', 'Synthetic site four', { serial: 46298 }, 'Demo One', 'Tester', 'ZZWH-B',
       1700004, 1000000304, B, 'M', 60, B, B, B]
    ];
    const b = await xlsxRead(book([{ name: 'All Collected', rows }]));
    const got = b.sheets[0].rows;
    const col = L => colIndex(L + '1');
    const H = col('H'), I = col('I'), G = col('G');
    is('the header is where it was written',
       [got[0][H], got[0][I]], ['Material Code', 'Description']);
    is('a row with every column filled is unshifted',
       [got[1][G], got[1][H], got[1][I]], ['1700001', '1000000301', 'Synthetic bracket']);
    is('a gap at G does not pull H and I left',
       [got[2][G], got[2][H], got[2][I]], ['', '1000000302', 'Synthetic radio']);
    is('a gap at H does not pull I left',
       [got[3][G], got[3][H], got[3][I]], ['1700003', '', 'Synthetic antenna']);
    is('and a gap at I stays a gap',
       [got[4][G], got[4][H], got[4][I]], ['1700004', '1000000304', '']);

    /* the cross-tab his file is counted by, on a sheet whose answer we
       know: 1 with both, 1 with a description and no code, 1 with a
       code and none, and none with neither */
    const body = got.slice(1);
    const nb = v => String(v == null ? '' : v).trim() !== '';
    const tab = { both: 0, descNoCode: 0, codeNoDesc: 0, neither: 0 };
    body.forEach(r => { const c = nb(r[H]), d = nb(r[I]);
      tab[c && d ? 'both' : !c && d ? 'descNoCode' : c && !d ? 'codeNoDesc' : 'neither']++; });
    is('the code/description cross-tab is what was written',
       tab, { both: 2, descNoCode: 1, codeNoDesc: 1, neither: 0 });
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('THREW ' + e.stack); process.exit(1); });
