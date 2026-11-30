/* xlsx.js - read an .xlsx in the browser, with nothing shipped to do it.

     const book = await xlsxRead(arrayBuffer);
     book.sheets  ->  [{ name, rows: [[cell, cell, …], …] }]

   WHY THIS EXISTS AND WHY IT IS NOT A LIBRARY. The importer used to
   say "an .xlsx cannot be read here; copy the cells or save it as
   CSV", and that was honest at the time - parsing one meant shipping
   a spreadsheet library to do what Ctrl+C already did. It is not
   honest any more: he updates the warehouse from two .xlsx files and
   the copy-paste step is a thing to forget, get half-right, or do to
   the wrong sheet.

   An .xlsx is a ZIP of XML, and the browser can now do both halves
   without help - DecompressionStream('deflate-raw') inflates, and
   the XML this needs is shallow enough to read with a regex over
   three files. That is about two hundred lines against a megabyte of
   library, and the two hundred lines are ones this repository can
   read.

   WHAT IT DELIBERATELY DOES NOT DO: formulas (it takes the cached
   value Excel already wrote, which is what the sheet shows), merged
   cells, formatting, charts, anything beyond the first worksheet of
   a name. It turns a sheet into a grid of strings. That is the whole
   contract, and everything downstream - impPlan, the counts-row
   skip, the unknown-column refusal - already works on a grid.

   CELLS ARE PLACED BY THEIR LETTER, NOT BY COUNTING. A row with gaps
   writes <c r="O3"/> and skips the rest, so reading cells in order
   would slide every later column one to the left and quietly import
   the serial into the quantity. Every cell says which column it is
   in; this believes it.

   A DATE IS A NUMBER IN A SPREADSHEET. His inbound sheet stores
   12 November 2026 as 46295 with a style that says "show this as a
   date", so the number has to be read through the style or the
   importer gets 46295 in the date column. Only styles whose format
   actually contains a date field count - a quantity formatted with
   thousands separators must stay a quantity. */

(function (root) {
  'use strict';

  /* ---- zip ---------------------------------------------------------- */

  const u16 = (d, p) => d.getUint16(p, true);
  const u32 = (d, p) => d.getUint32(p, true);

  function zipEntries(buf) {
    const d = new DataView(buf);
    /* the end-of-central-directory record is last, after a comment of
       up to 64k - so it is found by searching back for its signature */
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= 0 && i > buf.byteLength - 66000; i--)
      if (u32(d, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('That file is not a .xlsx - it has no zip directory in it.');
    const n = u16(d, eocd + 10);
    let p = u32(d, eocd + 16);
    const out = [];
    for (let k = 0; k < n; k++) {
      if (u32(d, p) !== 0x02014b50) throw new Error('That .xlsx is damaged - its directory does not read.');
      const method = u16(d, p + 10), csize = u32(d, p + 20);
      const nlen = u16(d, p + 28), elen = u16(d, p + 30), clen = u16(d, p + 32);
      const off = u32(d, p + 42);
      const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen));
      out.push({ name, method, csize, off });
      p += 46 + nlen + elen + clen;
    }
    return out;
  }

  async function inflate(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const out = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(out).arrayBuffer());
  }

  async function zipRead(buf, e) {
    const d = new DataView(buf);
    const nlen = u16(d, e.off + 26), elen = u16(d, e.off + 28);
    const at = e.off + 30 + nlen + elen;
    const raw = new Uint8Array(buf, at, e.csize);
    /* 0 is stored, 8 is deflate. Excel writes 8; a file written by
       hand - a test fixture, say - may well be 0. */
    if (e.method === 0) return new TextDecoder().decode(raw);
    if (e.method !== 8) throw new Error('That .xlsx uses a compression this cannot read (method ' + e.method + ').');
    return new TextDecoder().decode(await inflate(raw));
  }

  /* ---- xml, shallowly ------------------------------------------------ */

  const unesc = s => String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
    .replace(/&amp;/g, '&');   /* last, so &amp;lt; does not become < */

  /* a shared string can be one <t>, or several <r><t> runs that Excel
     split because part of the text was bold. The cell shows them
     joined, so this joins them. */
  function sharedStrings(xml) {
    if (!xml) return [];
    return (xml.match(/<si\b[^>]*\/>|<si\b[\s\S]*?<\/si>/g) || []).map(si => {
      const ts = si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
      return ts.map(t => unesc(t.replace(/^<t\b[^>]*>/, '').replace(/<\/t>$/, ''))).join('');
    });
  }

  /* which style numbers mean "this is a date". 14-22 and 45-47 are the
     built-in date and time formats; anything else has to be read off
     its own format string, where d, m, y and h outside quotes say so. */
  const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
  function dateStyles(xml) {
    const out = new Set();
    if (!xml) return out;
    const custom = new Map();
    for (const m of xml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
      const code = unesc(m[2]).replace(/"[^"]*"/g, '').replace(/\\./g, '');
      if (/[dmyhs]/i.test(code) && /[dy]/i.test(code)) custom.set(+m[1], true);
    }
    const block = (xml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/) || [''])[0];
    const xfs = block.match(/<xf\b[^>]*\/>|<xf\b[^>]*>[\s\S]*?<\/xf>/g) || [];
    xfs.forEach((xf, i) => {
      const id = +((xf.match(/numFmtId="(\d+)"/) || [])[1] || 0);
      if (BUILTIN_DATE.has(id) || custom.get(id)) out.add(i);
    });
    return out;
  }

  /* Excel counts days from 1899-12-30, because it believes 1900 was a
     leap year and 1899-12-31 would then be day 1. Serials at or below
     60 fall inside that fiction and are left as numbers rather than
     turned into a date that is a day out. */
  function serialDate(n) {
    if (!(n > 60)) return null;
    const ms = Math.round((n - 25569) * 86400000);
    const d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    const p = x => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }

  const colIndex = ref => {
    const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return -1;
    let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  };

  function sheetRows(xml, strings, dates) {
    const rows = [];
    for (const rm of xml.match(/<row\b[^>]*\/>|<row\b[^>]*>[\s\S]*?<\/row>/g) || []) {
      const cells = [];
      for (const cm of rm.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) || []) {
        const at = colIndex((cm.match(/\br="([A-Z]+\d+)"/) || [])[1]);
        if (at < 0) continue;
        const t = (cm.match(/\bt="([^"]*)"/) || [])[1] || 'n';
        const s = (cm.match(/\bs="(\d+)"/) || [])[1];
        let v = '';
        if (t === 'inlineStr') {
          const ts = cm.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
          v = ts.map(x => unesc(x.replace(/^<t\b[^>]*>/, '').replace(/<\/t>$/, ''))).join('');
        } else {
          const raw = (cm.match(/<v\b[^>]*>([\s\S]*?)<\/v>/) || [])[1];
          if (raw == null) v = '';
          else if (t === 's') v = strings[+raw] != null ? strings[+raw] : '';
          else if (t === 'b') v = raw === '1' ? 'TRUE' : 'FALSE';
          else {
            v = unesc(raw);
            /* a number under a date style is a date, and only then */
            if (s != null && dates.has(+s) && /^-?\d+(\.\d+)?$/.test(v)) {
              const d = serialDate(+v); if (d) v = d;
            }
          }
        }
        while (cells.length < at) cells.push('');
        cells[at] = v;
      }
      rows.push(cells);
    }
    return rows;
  }

  /* ---- the book ------------------------------------------------------ */

  async function xlsxRead(buf) {
    if (typeof DecompressionStream === 'undefined')
      throw new Error('This browser cannot unzip a .xlsx. Save the sheet as CSV and paste it instead.');
    const es = zipEntries(buf);
    const byName = n => es.find(e => e.name === n);
    const wbE = byName('xl/workbook.xml');
    if (!wbE) throw new Error('That file is a zip, but not a workbook - there is no xl/workbook.xml in it.');

    const wb = await zipRead(buf, wbE);
    const relsE = byName('xl/_rels/workbook.xml.rels');
    const rels = new Map();
    if (relsE) for (const m of (await zipRead(buf, relsE)).matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g))
      rels.set(m[1], m[2].replace(/^\/?xl\//, '').replace(/^\//, ''));

    const ssE = byName('xl/sharedStrings.xml');
    const strings = sharedStrings(ssE ? await zipRead(buf, ssE) : '');
    const stE = byName('xl/styles.xml');
    const dates = dateStyles(stE ? await zipRead(buf, stE) : '');

    const sheets = [];
    let n = 0;
    for (const m of wb.matchAll(/<sheet\b[^>]*\/>/g)) {
      n++;
      const name = unesc((m[0].match(/name="([^"]*)"/) || [])[1] || ('Sheet' + n));
      const rid = (m[0].match(/r:id="([^"]*)"/) || [])[1];
      const target = rels.get(rid) || ('worksheets/sheet' + n + '.xml');
      const e = byName('xl/' + target) || byName(target);
      if (!e) { sheets.push({ name, rows: [], missing: true }); continue; }
      sheets.push({ name, rows: sheetRows(await zipRead(buf, e), strings, dates) });
    }
    if (!sheets.length) throw new Error('That workbook has no sheets in it.');
    return { sheets };
  }

  root.xlsxRead = xlsxRead;
  /* the pieces, so they can be tested without a whole workbook */
  root.xlsxParts = { sharedStrings, dateStyles, serialDate, colIndex, sheetRows, unesc };
})(typeof module !== 'undefined' && module.exports ? module.exports : window);
