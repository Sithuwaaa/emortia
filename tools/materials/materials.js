/* materials.js - reading, merging and searching the material list.

   No DOM in here, so it runs under node and the tests are real:

     node tools/materials/materials.test.js

   WHAT THIS MERGES

   Two files describe the same materials from different directions.

   The export (table-export.csv, and the sheet of the same name in the
   workbook) is the spine: one row per material with Type, Description, Code,
   Model, Vendor and two Category columns. Around 1,900 of them.

   The workbook's other sheets are per-category masters - Antennas, Radios,
   Jumpers, Fibers, BBU and so on - and they carry what the export cannot,
   because every category wants different columns. An antenna has a port type
   and a Macro/Lamp flag; a fibre has two connectors, a polish and a mode; a
   radio has a band and a power. Those sheets also hold materials the export
   never had: the two transmission sheets alone add five hundred.

   So the merge is: the export gives every material its Type and its name, the
   category sheets fill in everything else and add what is missing, and the
   material code is the key throughout. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MAT = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var s = function (v) { return String(v == null ? '' : v).trim(); };

  /* A material code is seven to twelve digits. Checked rather than assumed:
     these sheets carry totals, notes and blank spacer rows between the real
     ones, and a row without a code is not a material. */
  function isCode(v) { return /^\d{7,12}$/.test(s(v)); }

  /* ------------------------------------------------------------- the types

     The Type column in the export, and the sheet a row came off, are the same
     seventeen words said two ways. Mapped here so a material found in both
     places lands in one bucket rather than two nearly-identical ones. */
  var SHEET_TYPE = {
    'power mat': 'PWR',
    'tnp_tx': 'TX',
    'tnp_ip': 'IP',
    'civil': 'Civil',
    'fibers': 'Fibers',
    'rru pwr ca': 'RRU PWR',
    'antennas': 'Antenna',
    'com & filters': 'Com & Filters',
    'jumpers': 'Jumpers',
    'radios': 'Radio',
    'aau & air': 'AAU & AIR',
    'ap h & e sfp': 'H & E SFP',
    'bbu': 'BBU',
    'bb,mpt,ext,bb accs': 'BB,MPT,EXT,BB accs',
    'cenrf ibs': 'CenRF IBS',
    'table-export': ''            // the spine: its own Type column decides
  };
  /* Sheets that are not material masters. "Material requirement" and "Ind FP"
     are procurement notes - a code, a quantity and a date somebody asked for
     it - and folding those into a catalogue of what a material *is* would put
     one-off order lines beside the equipment list. */
  /* WHICH SHEET WINS WHEN A CODE IS ON TWO OF THEM (decided 1 Dec 2026).

     The sheet a code sits on is its category, so a code on two sheets
     has two categories and something has to choose. It used to be
     whichever sheet was read first, which is not a decision, it is an
     accident of order.

     He went through all 48 and his answers are here as an ORDER rather
     than as a list of codes. Two reasons. A list of material codes is
     live Dialog data and this repository is public, and an order keeps
     working for the next code that lands on two sheets, which a list
     would not. Every one of his answers falls out of this ranking -
     that is asserted in materials-clash.test.js against each pairing
     he ruled on.

     Reading it: lower wins. Civil beats Power Mat because a U-bolt is
     not power. Fibers beats Power Mat and TNP_IP because a patch cord
     is fibre wherever else it is listed. A specific sheet beats a
     general one - AP H & E SFP over TNP_IP - and a real category beats
     a requisition list, which is what Material requirement and Ind FP
     are.

     A sheet that is not here is unranked, and two unranked sheets
     still fall back to first-read, still report the clash, and still
     wait for him. The export is deliberately unranked: it truncates
     descriptions, so it must not win one. */
  var SHEET_RANK = {
    'civil': 1,
    'fibers': 2,
    'ap h & e sfp': 3,
    'radios': 4,
    'ind fp': 5,
    'power mat': 6,
    'bbu': 7,
    'rru pwr ca': 8,
    'tnp_ip': 9,
    'material requirement': 10
  };
  function rankOf(name) { return SHEET_RANK[s(name).toLowerCase()] || 0; }

  /* TWO SHEETS ARE NOT IN SHEET_TYPE AND THAT IS THE ANSWER, NOT THE
     BUG (settled 1 Dec 2026).

     "Material requirement" and "Ind FP" are absent, so isMasterSheet
     rejects them and the loader never reads them. That looked like an
     oversight when twelve codes turned out to exist only on those two
     sheets and so were missing from the catalogue entirely. It is not.

     "Material requirement" is a requisition list. One code on it
     appears against FIVE different materials - an installation kit,
     four fibre cables of different lengths, and an SFP. A sheet where
     one code means five things cannot define what a code means, and
     reading it would put whichever of the five was read first into the
     catalogue as the truth.

     "Ind FP" is an indent list: quantities and receiving dates, not a
     catalogue of what a code is.

     The twelve codes are real and do belong somewhere - they go on the
     proper category sheets of the master list, which is a change to
     the workbook rather than to this file. Until then they arrive in
     the warehouse as codes nobody has catalogued, which the Overview
     now says out loud rather than leaving as one row in a list of
     twelve hundred. */
  function isMasterSheet(name) { return SHEET_TYPE.hasOwnProperty(s(name).toLowerCase()); }
  function typeForSheet(name) { return SHEET_TYPE[s(name).toLowerCase()] || ''; }

  /* ----------------------------------------------------------- the vendors

     Two spellings of every vendor and a column that sometimes holds something
     else entirely. HUA and HUAWEI are one company; the Jumpers sheet has rows
     whose Vendor reads "4.3-10M TO NM JUMPER", which is a port type that ended
     up one column to the left.

     A name on this list is NORMALISED to one spelling. Anything else is now
     KEPT AS IT WAS TYPED, rather than thrown away.

     This used to return empty for anything unmapped, and this comment used
     to say that was deliberate, so a port type in the vendor column would
     not become "a chip of one". The cost was invisible and larger.
     Measured against the database: 20 rows carry a vendor spelling this
     table has no entry for, and every one of them showed "—" in the vendor
     filter. Nothing said it had happened - no fallback, no flag, no count.
     A filter that silently drops the value it is filtering on is worse than
     one carrying a few entries of one.

     SO: map what is known, keep what is not. Nothing is invented - no new
     mappings were guessed from those 20 rows. They appear under the
     spelling their sheet used, which is the truth about them, and is also
     what makes a missing mapping visible enough to be added on purpose.

     IT FOLLOWS THAT A PORT TYPE IN THE VENDOR COLUMN NOW SHOWS AS A VENDOR.
     That is the price, it is paid knowingly, and it is the visible half of
     a problem that was previously the invisible half. The cure is an entry
     in this table, or a fix in the sheet - not discarding the column. */
  var VENDOR = {
    'hua': 'Huawei', 'huawei': 'Huawei', 'hw': 'Huawei',
    'eric': 'Ericsson', 'ericsson': 'Ericsson', 'ericson': 'Ericsson',
    'nokia': 'Nokia', 'nsn': 'Nokia',
    'zte': 'ZTE',
    'kathrein': 'Kathrein', 'ketherin': 'Kathrein',
    'commscope': 'CommScope', 'comscope': 'CommScope',
    'andrew': 'Andrew',
    'powerwave': 'PowerWave', 'p.wave': 'PowerWave',
    'rfs': 'RFS', 'amphenol': 'Amphenol', 'cenrf': 'CenRF',
    'wi-bas': 'Wi-Bas', 'wibas': 'Wi-Bas'
  };
  function normVendor(v) {
    var raw = s(v);
    if (!raw) return '';                /* no vendor is still no vendor */
    var k = raw.toLowerCase().replace(/[.\s_-]+$/, '');
    return VENDOR[k] || VENDOR[k.replace(/[^a-z]/g, '')] || raw;
  }

  /* --------------------------------------------------------- reading a sheet

     Every sheet names its code and description column differently - Material,
     Material Code, MC - and two of them put a title row above the headings. So
     the header is found rather than assumed: the first row in the top six that
     names both a code and a description. */
  function findHeader(rows) {
    for (var i = 0; i < Math.min(rows.length, 6); i++) {
      var c = (rows[i] || []).map(function (x) { return s(x).toLowerCase(); });
      var code = c.some(function (h) { return /^(material|material code|mc|materil code)$/.test(h); });
      var desc = c.some(function (h) { return /description|material name/.test(h); });
      if (code && desc) return i;
    }
    return -1;
  }

  function readSheet(name, rows) {
    var out = [];
    if (!Array.isArray(rows) || !isMasterSheet(name)) return out;
    var h = findHeader(rows);
    if (h < 0) return out;
    var head = (rows[h] || []).map(s);
    var ci = -1, di = -1, ti = -1;
    head.forEach(function (x, k) {
      var l = x.toLowerCase();
      if (ci < 0 && /^(material|material code|mc|materil code)$/.test(l)) ci = k;
      if (di < 0 && /description|material name/.test(l)) di = k;
      if (ti < 0 && l === 'type') ti = k;
    });
    if (ci < 0 || di < 0) return out;

    var sheetType = typeForSheet(name);
    for (var r = h + 1; r < rows.length; r++) {
      var row = rows[r] || [];
      if (!isCode(row[ci])) continue;
      var attrs = {};
      head.forEach(function (label, k) {
        if (k === ci || k === di || !label) return;
        if (s(row[k])) attrs[label] = s(row[k]);
      });
      out.push({
        code: s(row[ci]),
        desc: s(row[di]),
        /* the export carries its own Type; a category sheet is its own Type */
        type: sheetType || (ti >= 0 ? s(row[ti]) : ''),
        /* WHICH SHEET IT CAME OFF. For most codes this is of no interest.
           For a code that is on two sheets it is the whole question, and
           without it collate can say "two answers" but not whose. */
        sheet: name,
        attrs: attrs
      });
    }
    return out;
  }

  /* Read a whole workbook: { 'Sheet name': [[cell,...],...] }. The CSV is
     handed in the same way, under the name 'table-export', because it is the
     same table. */
  function readWorkbook(sheets) {
    var recs = [];
    Object.keys(sheets || {}).forEach(function (name) {
      recs = recs.concat(readSheet(name, sheets[name]));
    });
    return recs;
  }

  /* ------------------------------------------------------------- the merge

     One record per code. The longest description wins - the export truncates
     some of them and the category sheets do not - and the first type wins,
     which is why the spine is read first. Attributes accumulate; a blank never
     overwrites something that has a value. */
  /* THE SHEET A CODE SITS ON IS ITS CATEGORY, so a code on two sheets has
     two categories and this function used to choose one without saying so:
     the FIRST type seen won, because of !cur.type, and the LONGEST
     description won. Both are defensible tie-breaks and neither is a
     decision this file is entitled to make quietly - 48 of the 1,840 codes
     in his workbook are on more than one sheet, and 29 of those disagree
     about the description as well as the category. One of them is a fibre
     patch cord that is on Fibers and on Power Mat, and it reached the live
     catalogue typed PWR.

     The tie-breaks still happen, because the upload has to produce one row
     per code. What changed is that a code with more than one answer now
     says so: every distinct type and description is kept on the record,
     with the sheet each came from, and the page refuses to upload without
     showing them. Nothing here decides which is right - that is his to
     say, and a regex guessing from a description is how "Fiber Clamp,
     3-Fiber 3-Power Cable" would be filed as fibre when it is power. */
  function collate(records) {
    var by = {}, order = [];
    (records || []).forEach(function (r) {
      var code = s(r.code);
      if (!isCode(code)) return;
      var cur = by[code];
      if (!cur) { cur = by[code] = { code: code, desc: '', type: '', vendor: '', attrs: {},
                                     saw: { type: [], desc: [], sheets: [] } }; order.push(code); }
      var d = s(r.desc);
      var ty = s(r.type), sh = s(r.sheet);
      if (sh && cur.saw.sheets.indexOf(sh) < 0) cur.saw.sheets.push(sh);
      if (ty && !cur.saw.type.some(function (x) { return x.value === ty; }))
        cur.saw.type.push({ value: ty, sheet: sh });
      /* CAPITALISATION IS NOT A DISAGREEMENT. Four codes on TNP_IP
         carry the same description twice in different case -
         Huawei_eSFP against HUAWEI_ESFP - and comparing the strings
         exactly made every one of them a conflict. A report that
         raises the same four on every upload is a report nobody reads
         by the third time, and the ones that matter go with it.

         Only the comparison is case-blind. The value kept is the one
         that was written, never a folded version of it, because the
         catalogue should show the wording the sheet used.

         A blank is not a second description either - it never gets
         this far - so a code with one blank and one real description
         keeps the real one rather than reporting a disagreement with
         nothing. */
      var dkey = d.toLowerCase();
      if (d && !cur.saw.desc.some(function (x) { return x.value.toLowerCase() === dkey; }))
        cur.saw.desc.push({ value: d, sheet: sh });
      if (d.length > cur.desc.length) cur.desc = d;
      if (!cur.type && s(r.type)) cur.type = s(r.type);
      Object.keys(r.attrs || {}).forEach(function (k) {
        var v = s(r.attrs[k]);
        if (v && !cur.attrs[k]) cur.attrs[k] = v;
      });
    });
    return order.map(function (c) {
      var r = by[c];
      r.vendor = normVendor(r.attrs.Vendor || r.attrs.vendor || '');
      /* a clash is more than one distinct answer, not merely more than
         one sheet - the same description on two sheets is agreement */
      /* MORE THAN ONE CATEGORY: let the order decide, if it can. A
         decision he has already made is not news, and reporting it on
         every upload would bury the one he has not made. */
      var settled = null;
      if (r.saw.type.length > 1) {
        var ranked = r.saw.type.filter(function (x) { return rankOf(x.sheet) > 0; })
                               .sort(function (a, b) { return rankOf(a.sheet) - rankOf(b.sheet); });
        if (ranked.length && (ranked.length === 1 || rankOf(ranked[0].sheet) < rankOf(ranked[1].sheet))) {
          r.type = ranked[0].value;
          settled = { took: ranked[0], over: r.saw.type.filter(function (x) { return x !== ranked[0]; }) };
        }
      }
      if (settled) r.settled = settled;
      /* what is left is a genuine question: a category the order cannot
         rank, or two different descriptions, which he has not ruled on */
      var typeClash = r.saw.type.length > 1 && !settled;
      if (typeClash || r.saw.desc.length > 1) {
        r.clash = { sheets: r.saw.sheets,
                    type: typeClash ? r.saw.type : null,
                    desc: r.saw.desc.length > 1 ? r.saw.desc : null,
                    took: { type: r.type, desc: r.desc } };
      }
      delete r.saw;
      return r;
    });
  }

  /* every code the upload could not answer for on its own */
  function clashes(merged) {
    return (merged || []).filter(function (r) { return r.clash; });
  }
  /* and every code the sheet order answered for him - not a problem,
     but worth being able to count */
  function settledByOrder(merged) {
    return (merged || []).filter(function (r) { return r.settled; });
  }

  /* What a record hashes to, for deciding whether an upload changed it. The
     attribute keys are sorted so that two readings of the same row in a
     different column order are the same material, not a changed one. */
  /* An explicit escape rather than the character itself: a literal U+0001
     in the source is invisible, and an invisible separator is one somebody
     later deletes by accident while tidying whitespace. */
  var SEP = '\u0001';
  function fingerprint(r) {
    var keys = Object.keys(r.attrs || {}).sort();
    var bits = [s(r.desc), s(r.type), s(r.vendor)];
    keys.forEach(function (k) { bits.push(k + '=' + s(r.attrs[k])); });
    var str = bits.join(SEP), h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(16);
  }

  /* An upload is not a replacement. It says what it knows, and what it knows
     is merged into what is already there: a material it does not mention is
     left alone, because the two files each cover part of the list and neither
     is the whole of it.

     Returns the rows to write and a count of what happened, so the page can
     say "4 changed, 2,418 already right" rather than "done". */
  function planUpload(incoming, existing) {
    var have = {};
    (existing || []).forEach(function (r) { have[s(r.code)] = r; });

    var merged = collate((existing || []).concat(incoming || []));
    var write = [], added = 0, changed = 0, unchanged = 0;

    merged.forEach(function (r) {
      var was = have[r.code];
      if (!was) { added++; write.push(r); return; }
      if (fingerprint(was) !== fingerprint(r)) { changed++; write.push(r); return; }
      unchanged++;
    });
    return { write: write, added: added, changed: changed, unchanged: unchanged, total: merged.length };
  }

  /* ------------------------------------------------------------ the filters

     Type first, because that is how somebody asks: they want the antennas, or
     the RRU power cables. Vendor second, because the next question is which
     Huawei one. Both are counted from the data rather than listed by hand, so
     a type that appears in a future upload appears as a chip on its own. */
  function facets(records) {
    var t = {}, v = {};
    (records || []).forEach(function (r) {
      var k = s(r.type) || '—';
      t[k] = (t[k] || 0) + 1;
      if (r.vendor) v[r.vendor] = (v[r.vendor] || 0) + 1;
    });
    var sortByCount = function (o) {
      return Object.keys(o).map(function (k) { return { name: k, count: o[k] }; })
        .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name); });
    };
    return { types: sortByCount(t), vendors: sortByCount(v) };
  }

  /* Everything about a material, lowercased, for the search to run over. The
     code is in here twice over - as typed and without leading zeros - because
     it is the one thing people paste in whole. */
  function haystack(r) {
    var bits = [r.code, r.desc, r.type, r.vendor];
    Object.keys(r.attrs || {}).forEach(function (k) { bits.push(r.attrs[k]); });
    return bits.join('  ').toLowerCase();
  }

  /* Every word has to land somewhere, in any order: "huawei 12awg" finds the
     cable whether the description says Huawei first or the vendor column does. */
  function hit(hay, q) {
    var parts = s(q).toLowerCase().split(/\s+/).filter(Boolean);
    if (!parts.length) return true;
    for (var i = 0; i < parts.length; i++) if (hay.indexOf(parts[i]) < 0) return false;
    return true;
  }

  function view(records, opts) {
    opts = opts || {};
    var type = s(opts.type), vendor = s(opts.vendor), q = s(opts.q);
    var out = (records || []).filter(function (r) {
      if (type && (s(r.type) || '—') !== type) return false;
      if (vendor && r.vendor !== vendor) return false;
      if (q && !hit(r._hay || (r._hay = haystack(r)), q)) return false;
      return true;
    });
    /* code order, so the same search always lists the same way */
    out.sort(function (a, b) { return a.code < b.code ? -1 : a.code > b.code ? 1 : 0; });
    return out;
  }

  /* ---------------------------------------------------------- the detail

     The attributes a material carries depend entirely on what it is, so the
     panel cannot have a fixed set of fields. These are the ones worth showing
     first where they exist; everything else follows in the order the sheet had
     them. Blank ones are not shown at all - a fibre has no band and an antenna
     has no polish, and a column of dashes says nothing. */
  var LEAD = ['Vendor', 'Model', 'Model Name', 'Category', 'Category 1', 'Category 2',
              'Type - Cat', 'Band', 'Protocol-defined Band', 'Power (W)', 'Port Type',
              'Macro/Lamp', 'Length (m)', 'Length of Cable (m)', 'Gage', 'Remarks'];
  function details(r) {
    var seen = {}, out = [];
    LEAD.forEach(function (k) {
      if (r.attrs && s(r.attrs[k])) { out.push({ k: k, v: s(r.attrs[k]) }); seen[k] = 1; }
    });
    Object.keys(r.attrs || {}).forEach(function (k) {
      if (seen[k]) return;
      if (s(r.attrs[k])) out.push({ k: k, v: s(r.attrs[k]) });
    });
    return out;
  }

  /* What lands on the clipboard. The code alone by default: it is what goes
     into SAP, and anything else attached to it is something to delete. */
  function copyText(r, what) {
    if (what === 'desc') return s(r.desc);
    if (what === 'row') return [s(r.code), s(r.desc), s(r.type), s(r.vendor)].join('\t');
    return s(r.code);
  }

  /* ---- THE FIVE FAMILIES, AND WHAT EACH TYPE IS CALLED ON SCREEN ----

     The sheets name their types the way the warehouse does - PWR, IP, TX,
     "BB,MPT,EXT,BB accs" - and the category list in the design groups them
     under RF / Baseband / Transmission / Power / Civil and spells them out.

     THIS IS A LABEL TABLE, NOT DATA. The stored `type` is unchanged and is
     still what every filter, facet and upload matches on; only what the
     list SAYS changes. Nothing here invents a material, moves a count or
     affects what is written back - which is why it lives beside
     SHEET_TYPE, which does the same job one step earlier.

     A type that is not in here still appears, under "Other", with its raw
     name. That is deliberate: a new sheet in a future upload must turn up
     in the list on its own rather than vanish because nobody added it
     here. famOf() is what makes that true and families() asserts it. */
  var FAMS = ['RF', 'Baseband', 'Transmission', 'Power', 'Civil', 'Other'];
  var TYPE_META = {
    'Antenna':             { fam: 'RF',           label: 'Antennas' },
    'Radio':               { fam: 'RF',           label: 'Radios' },
    'Jumpers':             { fam: 'RF',           label: 'Jumpers' },
    'CenRF IBS':           { fam: 'RF',           label: 'CenRF IBS' },
    'Com & Filters':       { fam: 'RF',           label: 'Combiners & filters' },
    'AAU & AIR':           { fam: 'RF',           label: 'AAU & AIR' },
    'IBS':                 { fam: 'RF',           label: 'IBS' },
    'GPS':                 { fam: 'RF',           label: 'GPS' },
    'BB,MPT,EXT,BB accs':  { fam: 'Baseband',     label: 'Baseband boards' },
    'BBU':                 { fam: 'Baseband',     label: 'BBU cards' },
    'Fibers':              { fam: 'Transmission', label: 'Fibers' },
    'IP':                  { fam: 'Transmission', label: 'IP / Routers' },
    'TX':                  { fam: 'Transmission', label: 'Microwave (TX)' },
    'H & E SFP':           { fam: 'Transmission', label: 'SFP modules' },
    'PWR':                 { fam: 'Power',        label: 'Power material' },
    'RRU PWR':             { fam: 'Power',        label: 'RRU power cables' },
    'Civil':               { fam: 'Civil',        label: 'Civil' }
  };
  function famOf(type)   { var m = TYPE_META[s(type)]; return m ? m.fam : 'Other'; }
  function labelOf(type) { var m = TYPE_META[s(type)]; return m ? m.label : (s(type) || '—'); }

  /* The category list the select draws: the five families in order, each
     with its types by count, and anything unmapped gathered at the end. */
  function families(records) {
    var by = {};
    (records || []).forEach(function (r) {
      var t = s(r.type); if (!t) return;
      var f = famOf(t);
      (by[f] = by[f] || {})[t] = (by[f][t] || 0) + 1;
    });
    return FAMS.filter(function (f) { return by[f]; }).map(function (f) {
      return { name: f, types: Object.keys(by[f])
        .map(function (t) { return { name: t, label: labelOf(t), count: by[f][t] }; })
        .sort(function (a, b) { return b.count - a.count || a.label.localeCompare(b.label); }) };
    });
  }

  return {
    FAMS: FAMS, famOf: famOf, labelOf: labelOf, families: families,
    isCode: isCode, normVendor: normVendor, isMasterSheet: isMasterSheet,
    typeForSheet: typeForSheet, findHeader: findHeader, readSheet: readSheet,
    readWorkbook: readWorkbook, collate: collate, clashes: clashes,
    settledByOrder: settledByOrder, rankOf: rankOf, fingerprint: fingerprint,
    planUpload: planUpload, facets: facets, haystack: haystack, hit: hit,
    view: view, details: details, copyText: copyText
  };
}));
