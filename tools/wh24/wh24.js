/* wh24.js - the rules of WH24 Material Checker, with no DOM in them.

   Runs under node so the tests are real:

     node tools/wh24/wh24.test.js

   It is loaded in two places. The tool page uses it to decide what state a
   ticket is in and how long it has been waiting. The WorkHub sync script
   (workhub.js) loads it inside the WorkHub24 tab to read the Goods Issue Note
   PDFs and to turn what WorkHub hands back into the row the database keeps -
   so the parser that reads a GIN is tested here once, rather than living
   untested inside a bookmark.

   THE LIFE OF A TICKET

     Material Reservation - Infomate Team    Infomate reserve it in SAP
     System Issuance Pending - ACE           ACE are to issue it
     System Issuance Done - ACE              issued: it is at the warehouse
                                             ← this is when we can collect
     (Done closed)                           WorkHub marks it collected

   Along the way it can bounce through Material Shortage, Infomate, a
   reservation rejection or Activity / FL Creation, and come back round. So
   nothing here assumes the tasks happen once or in order: the open task is the
   current stage, and the last time Done opened is when it became ready. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WH24 = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var s = function (v) { return String(v == null ? '' : v).trim(); };
  var DAY = 86400000;

  /* ------------------------------------------------------------ the stages */

  /* 'System Issuance Done - ACE' → stage and team. Three spellings turn up:
     ' - ' between them, '-Advantis' with no space before the team, and the
     rejection task, which has a hyphen in it and no team at all. */
  function splitTask(name) {
    var n = s(name), m;
    if (/^Material Reservation Request\s*-\s*Reservation Rejection$/i.test(n))
      return { stage: 'Reservation Rejected', team: 'Infomate Team' };
    if ((m = /^(.*\S)\s+-\s*(\S.*)$/.exec(n))) return { stage: m[1], team: m[2] };
    return { stage: n, team: '' };
  }

  /* ------------------------------------------------------------- the stems

     PH2 and Bulk task names are not stable strings. PH2 carries a division
     suffix - the same task is "… - AP" on one card and "… - MW" on another -
     and the verb moves between Initiate and Initiation on the same workflow.
     Matching a full string means the tool silently stops recognising a stage
     the day somebody edits the wording, which is the quiet kind of wrong.

     So: drop the team, drop the division, fold the verb, lowercase. What is
     left is matched with a prefix test, never with equality.

       'Material Reservation Initiation - AP'        → material reservation initiat
       'Material Reservation Initiate'               → material reservation initiat
       'Material Reservation Initiation Rejection'   → material reservation initiat reject

     Rejection is checked BEFORE initiation, because the second is a prefix of
     the first and the wrong order puts every rejection in Reserving. */
  function stem(name) {
    var st = splitTask(name).stage;
    st = s(st).replace(/\s*[-–_]\s*(AP|MW)\s*$/i, '');        /* division */
    st = st.toLowerCase().replace(/\s+/g, ' ').trim();
    st = st.replace(/initiation|initiating|initiate/g, 'initiat');
    st = st.replace(/rejections?|rejected/g, 'reject');
    return st;
  }
  var stems = function (name, want) { return stem(name).indexOf(want) === 0; };

  /* PH1's two, unchanged and matched as they always were. 384 rows depend on
     these exactly as written, so the stem machinery above is not applied to
     them: nothing about PH1 moves in this change. */
  var isDone    = function (t) { return /^System Issuance Done/i.test(s(t && t.n)); };
  var isPending = function (t) { return /^System Issuance Pending/i.test(s(t && t.n)); };
  var isOpen    = function (t) { return s(t && t.s).toUpperCase() !== 'DONE'; };
  var ms = function (v) { if (!v) return NaN; var t = new Date(v).getTime(); return t; };

  /* The task that is still open is where the ticket is. With nothing open the
     ticket has finished, and where it finished is the newest task. */
  function current(timeline) {
    var tl = timeline || [], open = tl.filter(isOpen);
    if (open.length) return open[open.length - 1];
    var best = null;
    tl.forEach(function (t) { if (!best || ms(t.c) >= ms(best.c)) best = t; });
    return best;
  }

  /* When it became collectable, and when WorkHub says it was collected. The
     last Done, because a ticket can be issued, sent back for a shortage, and
     issued again - and it is the second issue that put it on the shelf. */
  function doneTimes(timeline) {
    var d = (timeline || []).filter(isDone);
    if (!d.length) return { done: null, collected: null };
    var last = d[d.length - 1];
    return { done: last.c || null, collected: last.d || null };
  }

  /* ------------------------------------------------- the site, off the title

     PH1 and Bulk carry the site in a field of their own. PH2 DOES NOT - that
     field is simply absent on a PH2 card - so its rows showed a dash where
     every other row shows a site code and a name, which makes them unusable:
     the site is what you look up at the counter.

     It is in the card title, in the same scheme PH1 uses - two letters, four
     digits - inside a string like

       INH_Western_ZZ0038_Example_Road_AP Upgrades_New Site Installation_AP_2025_2158_Austin Project
       INH_Southern_ZZ0052_MW_Sampleville_Lamp_WIBAS_2026_1822
       INH__ZZ0021_Sample_North_Lamp_MW_MW Link Implementation_MW_2026_2238
       INH_NW_ZZ0028_MW_Placeholder_Lamp_WIBAS_2026_1529

     Those four are synthetic, and every structural feature the parser reads
     is preserved: the empty region segment, the two-letter one, the MW_
     division prefix, both tail shapes and the spaces inside a phase name.
     They were real titles until 16 November; a site name locates a site as
     precisely as its code does, so neither belongs in a public file.

     The region segment is sometimes empty and sometimes two letters, so
     NOTHING here counts fields from the left. The site code is found by its
     shape; everything else is measured from it.

     Three trims, in this order, each taken from a real title of this shape:
       - the tail, _AP_2025_2158 or _WIBAS_2026_1822, and whatever follows it
       - a leading division, MW_ or AP_, which sits before the name on some
         cards and after it on others
       - a trailing division, left behind when the cut above lands past it

     A title that does not match gives null, and the caller shows the whole
     raw title rather than a dash - an unreadable title is a thing to look at,
     not a thing to hide. */
  var SITE_CODE = /^[A-Z]{2}[0-9]{4}$/;
  function siteFromTitle(title) {
    var t = s(title);
    if (!t) return null;
    /* the project tail: a division, a year, a number, and anything after */
    t = t.replace(/_(AP|MW|WIBAS)_(19|20)\d{2}_\d+.*$/i, '');
    var parts = t.split('_');
    var at = -1;
    for (var i = 0; i < parts.length; i++) {
      if (SITE_CODE.test(parts[i])) { at = i; break; }
    }
    if (at < 0) return null;
    var rest = parts.slice(at + 1);
    /* the name ends where a token with a space in it begins - those are the
       work-type phrases, "AP Upgrades", "MW Link Implementation" */
    for (var j = 0; j < rest.length; j++) {
      if (rest[j].indexOf(' ') >= 0) { rest = rest.slice(0, j); break; }
    }
    if (rest.length && /^(AP|MW|WIBAS)$/i.test(rest[0])) rest = rest.slice(1);
    while (rest.length && /^(AP|MW|WIBAS)$/i.test(rest[rest.length - 1])) rest = rest.slice(0, -1);
    return { site: parts[at], name: rest.join('_') };
  }

  /* ------------------------------------------------------------ GIN numbers */

  /* '3,500.00' → 3500. The GIN prints thousands with a comma. */
  function num(v) {
    var n = parseFloat(s(v).replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }

  /* The GIN date comes two ways: '30.09.2026' from SAP, and '08/07/2026' -
     month first - off the Advantis warehouse's printout. Back as YYYY-MM-DD. */
  function ginDate(v) {
    var t = s(v), m;
    if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t))) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
    if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) return m[3] + '-' + pad(m[1]) + '-' + pad(m[2]);
    return '';
  }
  function pad(n) { n = String(n); return n.length < 2 ? '0' + n : n; }

  /* Reading a GIN used to live here, as a second and weaker copy of the GIN
     Extractor's parser. Both readers are in ../_lib/sapdocs.js now - the tool
     calls SAPDocs.readAny, which also recognises the Activity Report that a
     PH2 ACE stream issues on instead of a GIN. */



  /* ------------------------------------------- what was asked, what was given

     Each line asked for is paired with one GIN line: the same code and the
     same quantity if there is one, the same code otherwise, and no GIN line
     is used twice. Three radios asked for as three lines of one come back as
     three GIN lines of one, and they pair off in order. What is left over on
     the GIN side - issued but never asked for - is kept, as a line of its own
     with nothing requested against it. */
  function match(requested, gins) {
    var pool = [];
    (gins || []).forEach(function (g) {
      (g.items || []).forEach(function (it) { pool.push({ g: g, it: it, used: false }); });
    });
    var take = function (code, qty) {
      var i, p;
      for (i = 0; i < pool.length; i++) { p = pool[i];
        if (!p.used && p.it.code === code && qty != null && p.it.qty === qty) { p.used = true; return p; } }
      for (i = 0; i < pool.length; i++) { p = pool[i];
        if (!p.used && p.it.code === code) { p.used = true; return p; } }
      return null;
    };
    var issue = function (p) {
      return p ? { res: s(p.g.res), gi: s(p.g.gi), date: p.g.date || '', sloc: s(p.g.sloc),
                   wbs: s(p.g.wbs), qty: p.it.qty, uom: s(p.it.uom), sn: (p.it.sn || []).slice() } : null;
    };
    var lines = (requested || []).map(function (r) {
      var code = s(r.code), qty = num(r.qty);
      return { code: code, desc: s(r.desc), qty: qty, uom: s(r.uom), gin: issue(take(code, qty)) };
    });
    pool.forEach(function (p) {
      if (!p.used) lines.push({ code: s(p.it.code), desc: s(p.it.desc), qty: null,
                                uom: s(p.it.uom), gin: issue(p), extra: true });
    });
    return lines;
  }

  /* ------------------------------------------------------------- the record

     What the sync script hands over for one ticket, made into the row the
     database keeps. raw:
       { id, created, updated, site, siteName, wo, reservation,
         requested:[{ code, desc, qty, uom }],
         timeline:[{ n, s, c, d }],
         gins:[{ file, gi, date, res, sloc, wbs, mv, items:[...] }] } */
  /* parsed once per record rather than twice, and null-safe */
  function fromTitle(raw) {
    if (!raw) return null;
    if (raw.__t === undefined) raw.__t = siteFromTitle(raw.title);
    return raw.__t;
  }
  function record(raw) {
    var tl = (raw.timeline || []).slice().sort(function (a, b) { return ms(a.c) - ms(b.c); });
    var cur = current(tl), st = splitTask(cur ? cur.n : '');
    var dt = doneTimes(tl);
    var newest = null;
    tl.forEach(function (t) {
      [t.c, t.d].forEach(function (v) { if (v && (!newest || ms(v) > ms(newest))) newest = v; });
    });
    /* done_at and wh_collected_at come off the timeline for PH1, and that is
       the only rule the timeline can answer. PH2 is ready when a stream's own
       issuance note says so, and Bulk when an approval completed - so both
       pass the date in and this stops guessing. undefined means "work it out",
       null means "there isn't one". They are not the same answer. */
    var done = raw.doneAt === undefined ? dt.done : (raw.doneAt || null);
    var got  = raw.collectedAt === undefined ? dt.collected : (raw.collectedAt || null);
    return {
      id: Number(raw.id),
      /* '' for PH1 and Bulk, which are one row per card. PH2 splits into
         'Advantis' and 'ACE', and the pair (id, stream) is the primary key in
         the database since 039. Nothing in this file may index on id alone. */
      stream: s(raw.stream),
      /* The field first, the title second. PH1 and Bulk have the field; PH2
         has only the title, and a PH2 row is drawn exactly like any other
         rather than being special-cased in the page. */
      site: s(raw.site).toUpperCase() || (fromTitle(raw) ? fromTitle(raw).site : null),
      site_name: s(raw.siteName) || (fromTitle(raw) ? fromTitle(raw).name : null) || null,
      /* kept whole, because the tail carries the project and the work-order
         number - AP_2025_2167_Austin Project - which is what you quote when
         chasing one up */
      title: s(raw.title) || null,
      wo: s(raw.wo) || null,
      reservation: s(raw.reservation) || null,
      /* PH2 carries the SAP order the stream was raised under, beside the
         reservation. Null everywhere else rather than absent, so a row from
         one source is the same shape as a row from another. */
      order_no: s(raw.orderNo) || null,
      /* PH2's Activity / GRN number - the first half of "it has been issued" */
      grn: s(raw.grn) || null,
      /* Bulk's own field. Kept on the row rather than only consulted, because
         "Approved" is the whole of why a Bulk row is where it is and a person
         reading the card should not have to open WorkHub to see it. */
      initiation_status: s(raw.initiation_status) || null,
      /* BOTH candidate columns are carried and neither is chosen - see
         bulkStatus. status_from says which one was read; status_agree is true,
         false, or null when only one of them had a value at all. Real data
         across every Bulk card settles which is the real one. */
      initiation_status_a: s(raw.initiation_status_a) || null,
      initiation_status_b: s(raw.initiation_status_b) || null,
      status_from: s(raw.status_from) || null,
      status_agree: raw.status_agree == null ? null : !!raw.status_agree,
      /* PH2: how many issuance notes this stream has had. done_at is the
         earliest of them, and this is what stops the second one vanishing. */
      notes: raw.notes == null ? null : Number(raw.notes),
      /* PH2 collection. unattributed means one confirmation stopped this
         stream's clock AND another's, so at most one of the two is right and
         the row must not read as a plain "collected". The count and the dates
         are carried so a wrong one can be spotted without opening WorkHub. */
      unattributed: !!raw.unattributed,
      confirmations: raw.confirmations == null ? null : Number(raw.confirmations),
      confirmed_on: (raw.confirmed_on || []).slice(),
      /* attached documents the reader could not turn into anything. Set by the
         sync, which is the only thing that sees a parse fail. */
      docs_failed: raw.docs_failed == null ? null : Number(raw.docs_failed),
      /* PH2: the site's whole requirement, shown on the expanded ticket and
         never on the row. Empty for PH1 and Bulk, whose own lines already are
         the requirement. */
      site_lines: (raw.siteLines || []).map(function (r) {
        return { code: s(r.code), desc: s(r.desc), qty: r.qty == null ? null : r.qty,
                 uom: s(r.uom), store: s(r.store) };
      }),
      /* Which WorkHub app this came from, carried straight through from the
         sync. Not derived from anything on the ticket - the only thing that
         knows is the app it was read out of. Null when a caller builds a
         record without saying, which is how the tests do it. */
      phase: s(raw.phase) || null,
      workflow: s(raw.workflow) || null,
      stage: st.stage || null,
      /* WHO IS HOLDING IT. PH1 gets this from the task name - "System
         Issuance Done - ACE". A PH2 card names only one of its two tracks
         that way: the ACE tasks carry the suffix and the Advantis ones carry
         nothing, so the Advantis row showed a blank where every other row
         names a vendor, and the two halves of the same card looked like one
         labelled job and one anonymous one.

         On a PH2 row the STREAM is the vendor - that is what the stream is -
         so it fills in where the task name is silent. The task name still
         wins when it has one, because it is the card's own word. */
      team: st.team || (s(raw.phase) === 'PH2' ? s(raw.stream) : '') || null,
      status: tl.some(isOpen) ? 'inprogress' : 'completed',
      wh_created_at: raw.created || null,
      wh_updated_at: newest || raw.updated || null,
      done_at: done,
      wh_collected_at: got,
      timeline: tl,
      lines: match(raw.requested, raw.gins),
      /* Lines the card itself struck off. They are NOT dropped: a line that
         vanishes between one sync and the next reads as a parsing failure to
         whoever is holding the list, and "it was removed" is the one thing
         that would have told them otherwise. Shown struck through, counted
         nowhere. */
      removed: (raw.removed || []).map(function (r) {
        return { code: s(r.code), desc: s(r.desc), qty: r.qty == null ? null : r.qty, uom: s(r.uom) };
      }),
      gins: (raw.gins || []).map(function (g) {
        return { file: s(g.file), gi: s(g.gi), rep: s(g.rep), date: g.date || '', res: s(g.res),
                 sloc: s(g.sloc), wbs: s(g.wbs), mv: s(g.mv), items: g.items || [],
                 /* which of the document's own dates this one came from, so a
                    reader can see whether it is a GIN's Document Date or an
                    Activity Report's Created On without opening the file */
                 kind: s(g.kind), date_field: s(g.date_field),
                 /* where the file itself is in the bucket. Empty until the
                    sync has stored it, which needs 041 - and an empty path
                    means no download link rather than a broken one. */
                 path: s(g.path) };
      })
    };
  }

  /* ========================================= one card, one or two rows ======

     WHY TWO ROWS - the evidence, not the reasoning.

     The ordering test that settled which date field to use produced this as a
     side effect, and it is the strongest thing we have:

       System Issuance Done - ACE   opened 2025-11-27
         the Activity Report attached to the ACE field    27.11.2025
       System Issuance Done         opened 2026-03-05
         the Goods Issue Note attached to the Advantis field  05.03.2026

     Two tracks on one card, three months apart, and each vendor's document
     carries the date its OWN track opened, to the day. The suffixed track
     pairs with the Activity Report and the unsuffixed one with the GIN, and
     nothing about that was inferred from the vendor names - it fell out of
     comparing dates that had no reason to agree unless the model is right.

     One row per card could hold one of those two answers.

     A PH1 or Bulk card is one row. A PH2 card is a site work order carrying
     two parallel vendor streams - Advantis and ACE - with their own
     reservation, their own material table, their own GRN and their own
     issuance note, issued on different days by different vendors. One row
     could hold only one of those answers, so it is two rows keyed on
     (id, stream).

     Everything below takes a card that has ALREADY been read off WorkHub's
     fields. The field numbers live in workhub.js, where the form is; nothing
     here knows a column number, which is what lets these rules be tested. */

  /* (id, stream). Every lookup in this tool and on the page goes through it.
     Indexing on id alone is the bug 039 was written to make impossible, and
     it would show up as a PH2 card's two streams sharing one collected date. */
  function key(t) { return String(t && t.id) + '|' + s(t && t.stream); }
  function markOf(marks, t) { return (marks || {})[key(t)]; }

  /* =================================================== WHAT TIME IS IT ======

     WorkHub's GraphQL returns timestamps in UTC with the zone marker MISSING -
     '2026-08-19T09:20:02', not '…Z'. Its own UI renders the same instant in
     Asia/Colombo, so the card that reads 09:20:02 here reads 02:50 PM there.

     That is not guesswork. WorkHub builds each card's TITLE with a human
     timestamp inside it, and returns created_date for the same event: across
     the cards whose titles carry their creation time, title minus API is
     +5.50 h exactly, every time. Same event, two renderings, one offset.

     So:
       workhub.js  appends the Z that WorkHub omits - read as UTC
       the database stores UTC (timestamptz)
       localDay()  renders the LOCAL day, which is Colombo for everyone who
                   uses this, and is what "days waiting" counts in

     Getting this wrong by 5.5 hours does not look like a bug. It silently
     moves anything issued after 18:30 Colombo into the previous day's bucket,
     so a row reads one day younger than it is and sorts below rows it should
     sit above. Nothing on screen would say so.

     ========================================================================= */

  /* ---- PH1: unchanged. The last task whose name starts "System Issuance
     Done", and done_at is when that task was created.

     BOTH BELIEVE THE STAGE NOW, and the reason the asymmetry went is worth
     keeping, because it was right for as long as it was reachable.

     It said a PH2 stream could show 'System Issuance Done - ACE' with no note
     attached, so PH2 had to wait for the document. That was true. What was
     not known is that attachDocs could not place a note on a stream carrying
     more than one reservation at all - it compared one reservation to the
     whole "A / B / C" string with === - so 66 of 93 PH2 rows could never
     hold a note whatever WorkHub had on the card. The document rule was not
     protecting those rows; nothing was reaching it. It was unreachable, not
     wrong, which is a different thing and is why it stood so long.

     With the matcher fixed and a sync run on 15 Dec 2026, the picture is:

                            collection   issuance done,   no issuance
                            confirmed    not collected    stage done
         has note               27             3               1
         NO note                56             1               5

     56 rows - 60% of PH2 - have a completed collection stage and no note,
     and were reading "nothing says the material moved" about material
     WorkHub says was collected. So the stage sets the dates and the note
     corroborates. A row says which evidence it has, because stage-with-note
     and stage-alone are different facts.

     THE SIX ROWS WITH NO COMPLETED ISSUANCE STAGE still come to Needs
     checking, and that is the case this paragraph now guards: not "PH2 is
     not to be trusted", but "a row nothing has issued is not ready".
     ---- */

  /* ---- PH2 ----
     A stream is ready when it has a reservation AND a completed issuance
     stage. done_at is that stage's own completion date.

     WHICH STAGE BELONGS TO WHICH STREAM. WorkHub writes the issuance stage
     two ways: 'System Issuance Done - ACE' carries the stream in its name,
     and a plain 'System Issuance Done' does not. On the 23 cards holding
     both streams, 22 carry one of each - so the suffixed one is ACE's and
     the plain one belongs to the stream that has no suffixed stage of its
     own. A stream therefore takes its own suffixed stage if there is one
     and the plain one otherwise, which is exactly how the figures above
     were counted.

     The suffix is read off the RAW task name and not through stem(), which
     strips a trailing - AP or - MW as a division. ACE and Advantis are not
     divisions and must survive it.

     THE NOTE CORROBORATES, IT DOES NOT GATE. ready_by says which evidence a
     row has - 'stage+note' or 'stage' - so a row ready on the stage alone
     is visibly that, rather than being hidden or being passed off as the
     same thing as a row with paper behind it.

     The note's own document date is no longer what done_at is counted from.
     The stage date is WorkHub's record of when the issuance completed, it
     exists on every row that has one, and it does not depend on a PDF
     having been fetched, parsed and placed. */

  /* ===================== REPEATED THINGS: TWO RULES, OPPOSITE, BOTH RIGHT ===

     PH2, repeated NOTES  → take the EARLIEST
     Bulk, repeated INITIATIONS → take the LAST

     They look inconsistent and are not, because the repetitions mean opposite
     things.

     A second PH2 note is MORE material issued against the same stream. The
     first delivery has been sitting at the warehouse since its own date, and
     taking the later note would make the row say '0 days waiting' on the day
     a second delivery lands - a ticket getting younger, which is wrong on its
     face and buries the oldest thing in the queue. The queue exists to
     surface exactly that row. So: earliest, and the note COUNT is shown
     beside it so the second delivery is not invisible.

     A second Bulk initiation is the FIRST ONE VOIDED. The sequence is
     initiate → rejected → re-initiate, and the earlier attempt is a dead end,
     not a start date. Taking the earliest would show a card waiting since May
     when it was killed two days later and only revived in August. So: last.

     Neither should ever be "corrected" to match the other.
     ========================================================================= */
  /* 'System Issuance Done' or 'System Issuance Done - <stream>', completed,
     with its completion date. The suffix is captured from the raw name. */
  var ISSUE = /^\s*system\s+issuance\s+done\s*(?:[-\u2013]\s*(.+?))?\s*$/i;
  function issuances(timeline) {
    return (timeline || []).filter(function (t) {
      return ISSUE.test(s(t && t.n)) && !isOpen(t) && t && t.d;
    });
  }
  function ph2Issued(timeline, stream) {
    var all = issuances(timeline);
    if (!all.length) return null;
    var want = s(stream).toLowerCase();
    var suffixOf = function (t) { var m = ISSUE.exec(s(t.n)); return m && m[1] ? s(m[1]).toLowerCase() : ''; };
    var byDate = function (a, b) { return ms(a.d) - ms(b.d); };
    /* this stream's own stage, if WorkHub named one */
    var mine = all.filter(function (t) { return suffixOf(t) === want && want; });
    if (mine.length) return mine.sort(byDate)[0].d;
    /* otherwise the unsuffixed one, which belongs to whichever stream has no
       stage of its own. EARLIEST, to match every other date on this row. */
    var plain = all.filter(function (t) { return !suffixOf(t); });
    return plain.length ? plain.sort(byDate)[0].d : null;
  }
  function ph2Ready(stream, timeline) {
    var st = stream || {};
    if (!s(st.reservation)) return null;
    return ph2Issued(timeline, st.stream);
  }
  /* WHICH EVIDENCE A ROW STANDS ON, derived and not stored.

     done_at and notes are both on the row already, so a column for this
     would hold nothing they do not: a PH2 row with a date is ready on its
     stage, and notes says whether any paper came with it. Storing it would
     be a migration, a publish field and a second thing to keep in step for
     a value that can never disagree with the two beside it.

     It is never hidden, though. 'stage' and 'stage+note' are different
     facts and the page says which one it is looking at. */
  function readyBy(t) {
    if (!t || s(t.phase) !== 'PH2' || !t.done_at) return null;
    return Number(t.notes) > 0 ? 'stage+note' : 'stage';
  }
  /* How many issuances a stream has had. One is the ordinary case; more than
     one is why done_at is the earliest, and the row says so. */
  function noteCount(stream) {
    return ((stream || {}).gins || []).filter(Boolean).length;
  }

  /* ------------------------------------------- PH2: when it was collected

     This was missing entirely, and its absence was the worst bug in the
     widening: with collectedAt hard-coded null, no PH2 row could EVER record
     a collection. A row the vendor had signed for would sit in "Can collect"
     for ever, and the tool would send somebody to fetch material that had
     already gone. Showing nothing is better than that.

     WorkHub records the collection as "Material Collection Confirmation by
     Vendor". Those tasks are UNSUFFIXED, so unlike the issuance tasks they
     cannot be attributed to Advantis or ACE by name - and they must not be
     paired off 1:1 with streams either. On a real card: ACE issued 27 Nov,
     Advantis issued 5 Mar, confirmations closed 17 Mar and 16 Sep. Pair them
     in order and ACE waits seven months; pair them the other way and Advantis
     is confirmed before it was issued. Two of each is a coincidence.

     So causality, the same test that settled the date field: material issued
     on a date cannot be collected by a confirmation that closed BEFORE it.

       the earliest confirmation that CLOSED after this stream's done_at
       stops this stream's clock, at that close date

     Earliest, to match the earliest-note rule, and because the first one to
     qualify is the first moment the material could have left.

     This can OVER-claim: one confirmation stops two clocks when only one
     stream was actually collected, and on the cards seen that happens - one
     has two streams and a single confirmation. Over-claiming is the safe
     direction (nothing is sent to be fetched twice) but it is never silent:
     the row says how many confirmations there were and on what dates, and a
     row whose confirmation also stopped another stream is labelled
     unattributed rather than collected. */
  function confirmations(timeline) {
    return (timeline || [])
      .filter(function (t) { return stems(t.n, 'material collection confirmation') && t.d; })
      .sort(function (a, b) { return ms(a.d) - ms(b.d); });
  }
  function ph2Collected(timeline, doneAt) {
    if (!doneAt) return null;                 /* never issued, nothing to stop */
    var after = confirmations(timeline).filter(function (t) { return ms(t.d) > ms(doneAt); });
    return after.length ? after[0].d : null;
  }

  /* ---- Bulk ----
     Completed, and the card's own Initiation Status reading Approved. done_at
     is when the LAST Material Reservation Initiation task completed.

     This is an APPROVAL, not an issuance. WorkHub records no issuance step
     anywhere in the Bulk workflow, so nothing on the card is evidence that
     any material moved. That is why a Bulk row never enters "Can collect".

     No rejection round-trip is modelled and no stage history is kept: the
     tool re-reads WorkHub on every sync, so a card rejected again simply
     comes back rejected. Current state from the source, nothing retained. */
  function bulkApproved(raw) {
    var tl = raw.timeline || [];
    if (tl.some(isOpen)) return null;
    if (!/^approved$/i.test(s(bulkStatus(raw).value))) return null;
    var init = tl.filter(function (t) {
      return stems(t.n, 'material reservation initiat') &&
            !stems(t.n, 'material reservation initiat reject') && t.d;
    }).sort(function (a, b) { return ms(a.d) - ms(b.d); });
    var last = init[init.length - 1];   /* LAST - see the block above */
    return (last && last.d) || null;
  }

  /* ---- which column is the Initiation Status ----
     The form carries two that both read 'Approved' on the cards seen so far,
     and one card cannot tell them apart. So BOTH are carried on the row and
     neither is chosen: this reads the first that has a value, says which one
     it read, and says whether the other agreed. Real data across every Bulk
     card settles it; if they never disagree the question was moot. */
  function bulkStatus(raw) {
    var a = s(raw && raw.initiationStatusA), b = s(raw && raw.initiationStatusB);
    var from = a ? 'A' : (b ? 'B' : null);
    return { value: a || b, a: a || null, b: b || null, from: from,
             agree: (a && b) ? (a.toLowerCase() === b.toLowerCase()) : null };
  }

  /* ------------------------------------------------- which note, which stream

     The sync reads a card's PDFs and hands them back keyed on the CARD. For
     PH1 and Bulk that is enough - one card, one row, every document is its
     own. A PH2 card has two rows and two documents, and putting them on the
     wrong rows would show the Advantis note while reading the ACE line, which
     is worse than showing none.

     The documents say which is which, so nothing here guesses from the order
     they arrived in:

       - a Goods Issue Note carries the reservation it was issued against, so
         it goes to the stream holding that reservation. A STREAM HOLDS MORE
         THAN ONE: a card raised against three reservations stores them as
         "1700011 / 1700012 / 1700013" in one field, and has one note per
         reservation, all on the same stream. Comparing a note's single
         reservation to that whole string with === never matched, and the
         stream was allowed only one note in any case, so those cards came
         back with none. 66 of 93 PH2 rows carry more than one reservation
         and not one of them held a note - the rule that reads them was not
         failing, it was unreachable
       - an Activity Report carries no reservation, so it goes to the stream
         whose Activity / GRN number it matches
       - with exactly one stream and one document left over, that pairing is
         the only one possible and is taken

     Anything still unplaced is left off rather than put somewhere plausible.
     A stream with no note is not ready, which is the honest answer. */
  /* A reservation field holds one number, or several written out with
     slashes - "1700011 / 1700012 / 1700013". Commas and semicolons are
     taken too, because the field is typed by hand in WorkHub and all
     three separators appear in it. Blanks are dropped so a trailing
     slash cannot produce an empty string that matches a note with no
     reservation on it. */
  function resList(v) {
    return s(v).split(/[\/,;]/)
      .map(function (x) { return s(x); })
      .filter(function (x) { return !!x; });
  }
  function attachDocs(raw, docs) {
    var list = (docs || []).slice();
    if (s(raw && raw.phase) !== 'PH2') {
      var o = {}; for (var k in raw) if (Object.prototype.hasOwnProperty.call(raw, k)) o[k] = raw[k];
      o.gins = list;
      return o;
    }
    var streams = (raw.streams || []).map(function (x) {
      var c = {}; for (var k2 in x) if (Object.prototype.hasOwnProperty.call(x, k2)) c[k2] = x[k2];
      c.gins = []; return c;
    });
    var taken = {};
    /* by reservation - every reservation the stream holds, and every note
       that matches one of them, because three reservations means three
       notes on the one stream */
    streams.forEach(function (st) {
      var want = resList(st.reservation);
      if (!want.length) return;
      for (var i = 0; i < list.length; i++) {
        if (taken[i]) continue;
        var r = s(list[i].res);
        if (r && want.indexOf(r) >= 0) { st.gins.push(list[i]); taken[i] = 1; }
      }
    });
    /* by activity / GRN number */
    streams.forEach(function (st) {
      if (st.gins.length || !s(st.grn)) return;
      for (var i = 0; i < list.length; i++) {
        if (taken[i]) continue;
        var n = s(list[i].gi) || s(list[i].rep);
        if (n && s(st.grn).indexOf(n) >= 0) { st.gins.push(list[i]); taken[i] = 1; }
      }
    });
    /* one left, one place for it */
    var spare = streams.filter(function (st) { return !st.gins.length; });
    var free = list.filter(function (d, i) { return !taken[i]; });
    if (spare.length === 1 && free.length === 1) spare[0].gins.push(free[0]);

    var out = {}; for (var k3 in raw) if (Object.prototype.hasOwnProperty.call(raw, k3)) out[k3] = raw[k3];
    out.streams = streams;
    return out;
  }

  /* ------------------------------------ what every row inherits from its card

     LISTED ONCE. The PH2 and Bulk branches below used to spell out the card
     fields they copied, and `title` was added to the card and to record() and
     to the migration and to the page - and not to those two lists. So PH1,
     which hands its raw card straight to record() and needs the title least,
     kept it; PH2 and Bulk, which have no site field at all and need it most,
     published null on every row.

     A hand-written copy list is a place for exactly that to happen again, so
     the card's own fields are spread and the branches override only what they
     actually change. Adding a field to a card now reaches every row by
     default rather than by remembering. */
  function fromCard(raw) {
    var o = {};
    for (var k in raw) if (Object.prototype.hasOwnProperty.call(raw, k)) o[k] = raw[k];
    /* these belong to the CARD and are replaced per row, never inherited */
    delete o.streams; delete o.__t;
    return o;
  }
  function withCard(raw, own) {
    var o = fromCard(raw);
    for (var k in own) if (Object.prototype.hasOwnProperty.call(own, k)) o[k] = own[k];
    return o;
  }

  /* One card in, the rows it should become out. */
  function rowsFor(raw) {
    var phase = s(raw && raw.phase);
    if (phase === 'PH2') {
      /* A card enters only once a stream carries a reservation number. Before
         that there is nothing to collect and nothing to call it - a row with
         no reservation is a work order, not a material request. */
      var live = (raw.streams || []).filter(function (x) { return s(x.reservation); });
      /* Which confirmation stops which stream, worked out ACROSS the card so a
         row can say whether the one that stopped it also stopped another. That
         is the whole of what "unattributed" means here, and it cannot be known
         from one stream alone. */
      var conf = confirmations(raw.timeline);
      var stopped = live.map(function (x) { return ph2Collected(raw.timeline, ph2Ready(x, raw.timeline)); });
      var usedTwice = {};
      stopped.forEach(function (d) { if (d) usedTwice[d] = (usedTwice[d] || 0) + 1; });
      return live
        .map(function (x, i) {
          return record(withCard(raw, {
            collectedAt: stopped[i],
            /* true only when the confirmation that stopped this stream also
               stopped another on the same card - one event, two clocks, and at
               most one of them is the truth */
            unattributed: !!(stopped[i] && usedTwice[stopped[i]] > 1),
            confirmations: conf.length,
            confirmed_on: conf.map(function (t) { return localDay(t.d); }),
            stream: x.stream,
            reservation: x.reservation, orderNo: x.orderNo, grn: x.grn,
            requested: x.requested, removed: x.removed, gins: x.gins,
            /* The card's own material table. It is the SITE's whole
               requirement and is neither vendor's - its CTL / Non_CTL tag is
               a storing location, not a stream - so it is carried for the
               expanded ticket to show and kept off the row, whose lines come
               from that stream's own document. */
            siteLines: raw.requested,
            /* PH2's own collection sections only. The card also carries
               Dependency Clearance, the Sub WOs, Commissioning, Warehouse
               Selection, Vendor Allocation and Task Acceptance, none of which
               says anything about material, and all of which would otherwise
               become the "current stage" and move the row to a state it is
               not in. */
            timeline: (raw.timeline || []).filter(ph2Material),
            doneAt: ph2Ready(x, raw.timeline),
            notes: noteCount(x)
          }));
        });
    }
    if (phase === 'Bulk') {
      return [record(withCard(raw, {
        stream: '',
        initiation_status: bulkStatus(raw).value,
        initiation_status_a: raw.initiationStatusA,
        initiation_status_b: raw.initiationStatusB,
        status_from: bulkStatus(raw).from,
        status_agree: bulkStatus(raw).agree,
        doneAt: bulkApproved(raw), collectedAt: null
      }))];
    }
    return [record(raw)];
  }

  /* The PH2 sections that are about material. Everything else on that card is
     a different job sharing a work order. Named as what to KEEP, so a section
     added to the form later is ignored until somebody decides it belongs -
     the opposite way round would quietly let it through. */
  /* These are the stems a PH2 card ACTUALLY carries, read off a dump of real
     cards. The list that was here before was written from the shape of the
     problem rather than from the form, and every name in it was wrong: PH2
     does not have collection sections of its own wording, it reuses PH1's
     vocabulary - System Issuance Pending, System Issuance Done, Material
     Shortage, Infomate - and adds a few of its own around them. */
  var PH2_KEEP = ['system issuance pending', 'system issuance done',
                  'material shortage', 'infomate',
                  'material reservation', 'additional material reservation request',
                  'material collection confirmation', 'issue review - material collection',
                  'teco/unteco'];
  function ph2Material(t) {
    var st = stem(t && t.n);
    return PH2_KEEP.some(function (k) { return st.indexOf(k) === 0; });
  }

  /* ------------------------------------------------------- where it stands

     The date WorkHub closed Done is when it was collected, unless somebody
     has said otherwise: a date set on the page wins, because the person at
     the counter knows better than the ticket does. */
  function localDay(v) {
    if (!v) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    var d = new Date(v);
    if (isNaN(d)) return '';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  /* Is this a day that happened? localDay above accepts any YYYY-MM-DD shape
     without asking whether the calendar agrees, so '2026-09-31' survives it
     intact and reads as an ordinary date everywhere downstream.

     This only answers the question. What to do about a no is the caller's -
     see the detector at nice() in index.html, which marks and warns and
     changes nothing. */
  function realDay(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
    if (!m) return false;
    var y = +m[1], mo = +m[2], dd = +m[3];
    var t = new Date(Date.UTC(y, mo - 1, dd));
    return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === dd;
  }
  function collectedOn(t, mark) {
    if (mark && mark.collected_on) return localDay(mark.collected_on);
    return localDay(t && t.wh_collected_at);
  }
  /* Whole days between two YYYY-MM-DD dates, counted at noon so a clock
     change never makes a day 23 hours and the count one short. */
  function daysBetween(a, b) {
    var x = new Date(a + 'T12:00:00'), y = new Date(b + 'T12:00:00');
    return Math.round((y - x) / DAY);
  }

  /* ready      issued and waiting at the warehouse - this is the list
     collected  picked up
     issuing    reserved, waiting on ACE
     reserving  with Infomate
     shortage   ACE said it is not there
     rejected   the reservation came back
     other      anything else WorkHub invents */
  function state(t, mark) {
    if (!t) return 'other';
    /* A date somebody typed is attributed by definition - they were there and
       said which stream. Only a collection INFERRED from an unattributed
       confirmation gets the hedged state. */
    if (collectedOn(t, mark)) {
      return (t && t.unattributed && !(mark && mark.collected_on)) ? 'collected_un' : 'collected';
    }
    if (s(t.phase) === 'Bulk') return bulkState(t);
    var st = s(t.stage);

    /* A PROBLEM BEATS A DONE DATE, and this used to be the other way round.
       Ticket #5057 read "Can collect" with the stage "Material Shortage -
       ACE": it had been issued once, the card had since gone back for a
       shortage, and done_at was tested first so the row sat in the collect
       queue. Somebody would have driven to the warehouse for material that
       was not there.

       Errors must under-claim readiness, never over-claim - a missed row
       costs a delay, a phantom row costs a wasted trip and the team's trust.
       So the CURRENT stage wins: if the card says something is wrong now,
       nothing it said earlier makes it collectable. */
    if (/Shortage/i.test(st)) return 'shortage';
    if (/Rejected|Rejection/i.test(st)) return 'rejected';

    if (t.done_at) return 'ready';
    if (/^System Issuance Pending/i.test(st)) return 'issuing';
    if (/Material Reservation|Infomate|Activity|FL Creation|Vendor|Issuance|Collection|Resubmit/i.test(st))
      return 'reserving';
    return 'other';
  }

  /* ---- Bulk's own states ----

     'approved' is NOT 'ready' and must never be counted with it. Dialog
     approving a bulk request is the end of what WorkHub records: there is no
     issuance task, no GIN, no evidence anywhere on the card that the material
     left a warehouse. Putting an approved Bulk row in "Can collect" would be
     the tool asserting something it has not been told.

     The two failures go to Problems, neither to Reserving: a rejected
     initiation is a decision against the request, and a resubmit is the
     request bounced back for more - both are somebody's move to make, which
     is what Problems means here and is not what Reserving means. */
  function bulkState(t) {
    var st = s(t.stage);
    if (stems(st, 'material reservation initiat reject')) return 'rejected';
    if (stems(st, 'resubmit material request')) return 'shortage';
    if (t.done_at) return 'approved';
    if (stems(st, 'ud approval') || stems(st, 'material reservation initiat')) return 'reserving';
    return 'other';
  }

  /* ------------------------------------------------- a mark that outlived its stage

     wh24_marks is OUR data. It does not come back from WorkHub and a sync
     never touches it. So a ticket marked collected whose stage later resets -
     rejected, sent back for a shortage, re-reserved - keeps the mark while the
     card goes backwards underneath it.

     state() says 'collected', because somebody stood at the counter and said
     so and that is the better of the two facts. But the row should LOOK odd,
     not normal: the mark is not auto-cleared and never will be, because it is
     a record of something that happened and the tool does not get to decide
     it did not. It is flagged, and a person decides.

     Null when there is nothing strange, so a caller can draw the badge only
     when there is something to say. */
  function markOdd(t, mark) {
    if (!t || !mark || !mark.collected_on) return null;
    var st = s(t.stage);
    if (/Rejected|Rejection/i.test(st)) return 'marked collected, but the stage is now ' + st;
    if (/Shortage/i.test(st)) return 'marked collected, but the stage is now ' + st;
    /* The remaining two tests are about a card that has no issuance when it
       should have one. Bulk never has one - that is the whole point of its
       own band - so neither applies to it, and "Material Reservation
       Initiation" is Bulk's ordinary stage rather than a sign of anything. */
    if (s(t.phase) === 'Bulk') return null;
    /* back with whoever reserves it, after it had already been collected */
    if (/^Material Reservation|Infomate/i.test(st) && !t.done_at)
      return 'marked collected, but the card has gone back to ' + st;
    /* collected before it was ever issued */
    if (!t.done_at)
      return 'marked collected, but nothing on the card says it was issued';
    return null;
  }

  /* ==================================================== NEEDS CHECKING =====

     A problem is per TICKET, not per tool. The temptation with any of the
     cases below is to hedge every row so that the few bad ones are covered -
     brackets everywhere, "approximately" everywhere - and the result is a
     tool nobody can read and a backlog nobody can act on.

     So: a row the tool can state confidently reads plainly. Exact date, exact
     day count, no brackets and no qualifiers. A row it CANNOT state
     confidently is pulled out here with a reason in plain English, and settled
     by hand. Exceptions being visible and FEW is the whole point.

     Rows in this group are in neither Can collect nor the pick list, and are
     never counted into a waiting average. Clean rows are untouched.

     Returns null for a clean row, or { key, why } for one that is not. */
  function needsCheck(t, mark) {
    if (!t) return null;
    var ph = s(t.phase);

    /* my own mark against a card that has gone backwards - first, because it
       is the one case where two sources actively disagree */
    var odd = markOdd(t, mark);
    if (odd) return { key: 'mark', why: odd };

    /* one confirmation stopped more than one stream's clock, so at most one
       of them is the truth */
    if (t.unattributed && !(mark && mark.collected_on))
      return { key: 'unattributed',
               why: 'one collection confirmation stopped more than one stream - at most one is this row' };

    /* the two Bulk status columns do not agree */
    if (t.status_agree === false)
      return { key: 'status',
               why: 'the two initiation-status fields disagree: ' +
                    s(t.initiation_status_a) + ' and ' + s(t.initiation_status_b) };

    /* A STATE WITH NO LABEL. This printed as the literal string "undefined"
       on 36 rows, because the dashboard's label table had no entry for the
       two states the widening added. A row whose state nothing can name is
       exactly a row the tool cannot speak for, so it comes here with the raw
       value in the sentence rather than being rendered as a word nobody
       chose. The guard is here and not only in the page so that adding a
       state without a label can never again be silent. */
    var st = state(t, mark);
    if (KNOWN_STATES.indexOf(st) < 0)
      return { key: 'state', why: 'the tool has no name for this row’s state (' + st + ')' };

    /* a document was attached and could not be read */
    if (t.docs_failed)
      return { key: 'unreadable',
               why: t.docs_failed + ' attached document' + (t.docs_failed === 1 ? '' : 's') +
                    ' could not be read' };

    if (ph === 'PH2' && !t.done_at) {
      /* A NOTE WITHOUT A STAGE IS NOT NOTHING, and it is not the same
         complaint as an empty card: somebody has issuance paper for this
         reservation while WorkHub has not completed the stage, which is a
         card to go and look at rather than a queue to wait on. */
      if (t.notes)
        return { key: 'nostage',
                 why: 'an issuance note is attached but no issuance stage is complete in WorkHub - ' +
                      'the paper and the workflow disagree' };
      /* reserved and nothing issued yet. Not ready - but shown here rather
         than left to look like an empty queue. */
      return { key: 'nonote',
               why: 'reserved, but no issuance stage is complete - nothing says the material moved' };
    }

    /* Bulk, approved, and WorkHub records no issuance step anywhere in that
       workflow - so nothing on the card is evidence the material moved */
    if (ph === 'Bulk' && t.done_at && !collectedOn(t, mark))
      return { key: 'bulk',
               why: 'approved, but WorkHub records no issuance for a Bulk request - collection is not tracked' };

    /* "OTHER" IS NOT AN ANSWER. It is the tool saying it does not recognise
       the stage, which is precisely a row it cannot speak for - so it comes
       here and the sentence NAMES the stage, because "Other: 1" tells you
       nothing and "stage the tool does not recognise: Vendor Allocation"
       tells you where to look. Anything that turns out to be a problem gets
       a pattern in state() and stops arriving here. */
    if (st === 'other')
      return { key: 'unknown',
               why: s(t.stage) ? 'the tool does not recognise the stage "' + s(t.stage) + '"'
                               : 'the card has no stage at all' };

    /* LAST, deliberately. A row with no site AND no issuance note has two
       things wrong with it, and "no note attached" is the one that tells you
       what to do about it: the missing site is a labelling problem, the
       missing note is a material one. The more actionable reason wins. */
    if (!s(t.site))
      return { key: 'notitle',
               why: t.title ? 'could not read a site code from the card title'
                            : 'the card carries no site code and no title' };

    return null;
  }

  /* -------------------------------------------- the bracket, inside the group

     ONLY for a row already in Needs checking. An unattributed collection is
     known to lie between the earliest confirmation that could have been it and
     the latest confirmation on the card, so the row says both ends and both
     day counts. Showing the near end alone would be picking the number that
     makes the backlog look smaller, which is the one thing this must not do.

     One qualifying confirmation collapses the bracket to a single date, and
     the row reads like any other. */
  function collectedBracket(t) {
    if (!t || !t.unattributed) return null;
    var on = localDay(t.wh_collected_at);
    if (!on) return null;
    var all = (t.confirmed_on || []).slice().filter(Boolean).sort();
    var to = all.length ? all[all.length - 1] : on;
    var from = localDay(t.done_at);
    return {
      from: on, to: to, single: on === to,
      days: from ? daysBetween(from, on) : null,
      daysMax: from ? daysBetween(from, to) : null
    };
  }

  /* How long it has been sitting there: from the day Done opened to the day
     it was picked up, or to today if nobody has gone yet. Null until it is
     ready, because a ticket still with ACE is not waiting on us. */
  function waiting(t, mark, today) {
    if (!t || !t.done_at) return null;
    var from = localDay(t.done_at), to = collectedOn(t, mark) || today;
    return Math.max(0, daysBetween(from, to));
  }

  /* How long ACE have had it: from Pending opening to now, while it is still
     pending. The old sheet's Days Pending column. */
  function issuing(t, today) {
    if (!t || !/^System Issuance Pending/i.test(s(t.stage))) return null;
    var open = (t.timeline || []).filter(function (x) { return isPending(x) && isOpen(x); });
    var since = open.length ? open[open.length - 1].c : t.wh_updated_at;
    return since ? Math.max(0, daysBetween(localDay(since), today)) : null;
  }

  /* Was everything asked for issued? */
  function issueCheck(line) {
    if (!line.gin) return 'Not in GIN';
    if (line.extra) return 'Extra in GIN';
    if (line.qty == null || line.gin.qty == null) return 'Issued';
    return line.gin.qty >= line.qty ? 'Full' : 'Partial';
  }

  /* --------------------------------------------------------- finding things */

  /* A ticket, a site, a name, a code, a reservation, a GI number or a serial:
     whatever is to hand at the warehouse counter finds the ticket. */
  /* WHERE it matched, not just whether.

     A search at the warehouse counter is almost always one number off a
     label - a serial, a reservation, a GI number - and the answer "this
     ticket" is only half of it. Which of a ticket's thirty fields carried
     that number is the other half, and on a card with three material lines
     and two serials it is not obvious by eye.

     So the search keeps the hit: the field's own name, the value it was
     found in, and where in that value. matchesAt returns every hit, best
     first; matches is the same question asked for a yes or no, kept
     because three call sites only want the boolean. */
  var FIELDS = [
    ['id', 'Ticket'], ['reservation', 'Reservation'], ['wo', 'Indent / WO'],
    ['site', 'Site'], ['site_name', 'Site name'], ['grn', 'GRN'],
    ['order_no', 'Order'], ['stage', 'Stage'], ['stream', 'Stream'], ['phase', 'Source']
  ];
  function matchesAt(t, q) {
    q = s(q).toUpperCase().trim();
    if (!q || !t) return [];
    var out = [];
    var take = function (label, value, extra) {
      var v = s(value); if (!v) return;
      var at = v.toUpperCase().indexOf(q);
      if (at < 0) return;
      out.push({ label: label, value: v, at: at, len: q.length,
                 line: extra && extra.line, code: extra && extra.code });
    };
    FIELDS.forEach(function (f) { take(f[1], t[f[0]]); });
    (t.lines || []).forEach(function (l, i) {
      var ctx = { line: i, code: s(l.code) };
      take('Material code', l.code, ctx);
      take('Description', l.desc, ctx);
      if (l.gin) {
        take('GIN reservation', l.gin.res, ctx);
        take('GI number', l.gin.gi, ctx);
        (l.gin.sn || []).forEach(function (sn) { take('Serial', sn, ctx); });
      }
    });
    /* An exact whole-value hit beats one buried inside a longer string, and
       a short field beats a long one - searching 25782 should say Ticket,
       not Description, when both contain it. */
    out.sort(function (a, b) {
      var ea = a.value.length === q.length ? 0 : 1, eb = b.value.length === q.length ? 0 : 1;
      return ea - eb || a.value.length - b.value.length;
    });
    return out;
  }
  function matches(t, q) {
    if (!s(q).trim()) return true;
    return matchesAt(t, q).length > 0;
  }

  /* ------------------------------------------------------- the dashboard

     How many tickets sit in each state, in the order a ticket moves through
     them - the strip across the top of the page. */
  /* 'approved' sits between reserving and ready in the strip because that is
     where it is in the life of a Bulk request - past the approval, and not at
     a warehouse counter. It is its own band and is never added to ready. */
  /* Every state the tool can name. needsCheck refuses any row whose state
     is not on this list, so a state added without a label is caught by the
     model rather than printed as the word "undefined" on the dashboard. */
  /* ------------------------------------------------- is this really a PDF?

     The whole point of storing documents is that the file in the tool is the
     file in the ticket, byte for byte. Nothing is generated, so anything that
     is not already a PDF is not a document - it is a zero-byte buffer, a
     sign-in page, or an error body that arrived with a 200 and got named
     .pdf on the way.

     All three of those upload cleanly and come back as a broken download.
     This is what stands between them and the one part of the system that has
     no backup, so it runs before the bytes are used for anything at all.

     1024: a real SAP note is tens of kilobytes over several pages. The
     smallest conceivable valid PDF is a few hundred bytes, so this cannot
     refuse anything the tool would ever legitimately be handed, and it does
     refuse every error body short enough to be one. */
  var PDF_MIN = 1024;
  function isPdf(bytes) {
    if (!bytes) return false;
    var n = bytes.byteLength == null ? bytes.length : bytes.byteLength;
    if (!(n >= PDF_MIN)) return false;
    var u = bytes.BYTES_PER_ELEMENT === 1 ? bytes : new Uint8Array(bytes);
    /* %PDF */
    return u[0] === 0x25 && u[1] === 0x50 && u[2] === 0x44 && u[3] === 0x46;
  }

  /* ------------------------------------ what a downloaded document is called

     The RESERVATION NUMBER, and nothing else: 1776693.pdf. That is the number
     the warehouse, the indent and the ticket are all filed under, so it is the
     one a saved file has to carry.

     THE DOCUMENT'S OWN reservation, not the ticket's. A ticket can carry two -
     1764339 and 1776693 - and each GIN names the one it was issued against.
     Taking it from the ticket would file a document under a reservation it has
     nothing to do with, which is worse than an awkward name.

     Falling back to the GI or report number, because an Activity Report has
     neither a reservation nor a GI (sapdocs moveShape sets both to '') and the
     alternative is a file called ".pdf". A name nothing can be derived from is
     'document.pdf' rather than 'undefined.pdf'.

     THIS IS THE DOWNLOAD NAME ONLY. The storage path stays a pure function of
     id/stream/site/gi - see 043: upsert overwrites in place only while the
     path for a document never changes, and the 617 objects already up there
     cannot be deleted from SQL.

     COLLISIONS ARE RESOLVED PER TICKET, from the documents actually on it.
     Thirteen tickets carry two GINs against one reservation, issued a day
     apart - a partial issuance and its remainder across midnight - and both
     would have come down as 1718878.pdf with the browser adding "(1)" by
     download order. So where a name would be shared, the document date is
     appended TO EACH of them:

       1718878 2026-04-28.pdf
       1718878 2026-04-29.pdf

     and where it would not, the name stays the bare reservation number. No
     stored flag decides this: it is computed from the list each time, so it
     stays right as documents are added to a ticket or drop off it.

     If the date does not separate them either - same reservation, same day -
     the GI number does, and it is unique. If even that fails the name is
     numbered, because two files must never come down as one. */
  function docClean(n) {
    return s(n).replace(/[^A-Za-z0-9._ -]+/g, '-').replace(/\s+/g, ' ').trim()
               .replace(/^[-.]+|[-.]+$/g, '');
  }
  /* What gets added, in the order it is tried. Date first: it is what tells a
     partial from its remainder, and it is what you are reading the document
     for. The GI number is a last resort because it identifies the paperwork
     rather than the movement. */
  function docExtra(g, tier) {
    return tier === 1 ? s(g.date) : tier === 2 ? (s(g.gi) || s(g.rep)) : '';
  }
  function docNames(gins) {
    var list = (gins || []).map(function (g) { return g || {}; });
    var names = list.map(function (g) { return s(g.res) || s(g.gi) || s(g.rep); });
    for (var tier = 1; tier <= 2; tier++) {
      var seen = {}, changed = false;
      names.forEach(function (n) { seen[n] = (seen[n] || 0) + 1; });
      names = names.map(function (n, i) {
        if (seen[n] < 2) return n;                 /* already unique, leave it */
        var extra = docExtra(list[i], tier);
        if (!extra) return n;
        changed = true;
        return n + ' ' + extra;
      });
      if (!changed) break;
    }
    /* The guarantee, after sanitising - which can itself make two different
       numbers into one name. Matched case-insensitively because the machines
       these land on do not tell Reservation.pdf from reservation.pdf. */
    var used = {};
    return names.map(function (n) {
      var b = docClean(n) || 'document', name = b, k = 2;
      while (used[name.toLowerCase()]) name = b + ' ' + k++;
      used[name.toLowerCase()] = true;
      return name + '.pdf';
    });
  }
  /* One document on its own is a list of one, so there is a single naming
     rule rather than two that can drift apart. */
  function docName(g) { return docNames([g])[0]; }

  var KNOWN_STATES = ['reserving', 'approved', 'issuing', 'ready', 'collected',
                      'collected_un', 'shortage', 'rejected', 'other'];

  var ORDER = ['reserving', 'approved', 'issuing', 'ready', 'collected', 'collected_un', 'shortage', 'rejected', 'other'];
  function pipeline(tickets, marks) {
    var n = {};
    ORDER.forEach(function (k) { n[k] = 0; });
    (tickets || []).forEach(function (t) { n[state(t, markOf(marks, t))]++; });
    return ORDER.map(function (k) { return { state: k, n: n[k] }; });
  }

  /* What to ask for at the counter: every line on every ticket that can be
     collected, added up by material code. What the GIN says was issued wins
     over what was asked, because the issued quantity is what is on the
     shelf. Biggest pile of tickets first, then by code. */
  function pickList(tickets, marks) {
    var by = {};
    (tickets || []).forEach(function (t) {
      if (state(t, markOf(marks, t)) !== 'ready') return;
      (t.lines || []).forEach(function (l) {
        if (!l.code) return;
        var q = l.gin && l.gin.qty != null ? l.gin.qty : l.qty;
        var k = by[l.code] || (by[l.code] = { code: l.code, desc: '', uom: '', qty: 0, sn: 0, tickets: [] });
        if (!k.desc && l.desc) k.desc = l.desc;
        if (!k.uom) k.uom = (l.gin && l.gin.uom) || l.uom || '';
        k.qty += q || 0;
        k.sn += l.gin && l.gin.sn ? l.gin.sn.length : 0;
        if (k.tickets.indexOf(key(t)) < 0) k.tickets.push(key(t));
      });
    });
    return Object.keys(by).map(function (c) { return by[c]; }).sort(function (a, b) {
      return b.tickets.length - a.tickets.length || (a.code < b.code ? -1 : 1);
    });
  }

  /* ------------------------------------------------------------- the sheet

     The same columns as the Excel it replaces, so a file that went to the
     warehouse last week and one going today line up. One row per material
     line; the ticket's own fields on its first line only. */
  var HEADERS = ['Ticket ID', 'Current Stage', 'Last Update', 'Reservation No', 'Indent/WO',
    'Site ID', 'Site Name', 'Material Code', 'Material description', 'Quantity', 'Unit of Measure',
    'Owner Team', 'Status', 'Days Pending (Issuance)', 'Issuance Done Date', 'Collected Date',
    'Days Pending (Collection)', 'GIN Reservation No', 'GI Number', 'GI Date', 'Issued Qty',
    'Serial Number(s)', 'Issue S.Loc', 'GIN WBS', 'Issue Check',
    /* Appended, never inserted: a column added in the middle would move every
       other one and break anybody's template. Blank for PH1 and Bulk; a PH2
       card writes two rows with the same Ticket ID and these tell them apart,
       which is the whole reason they are here. */
    'Source', 'Stream', 'Project / PM Order', 'Activity / GRN No'];

  function sheet(tickets, marks, today) {
    var out = [HEADERS.slice()];
    (tickets || []).forEach(function (t) {
      var mk = markOf(marks, t), lines = t.lines && t.lines.length ? t.lines : [{}];
      var done = localDay(t.done_at), got = collectedOn(t, mk);
      lines.forEach(function (l, i) {
        var g = l.gin || {};
        /* ---- ONE ROW PER SERIAL ----

           A line issued against 24 serials is 24 pieces, and the sheet is
           counted against at a warehouse counter. Serials used to arrive
           comma-joined in a single cell, so a 24-piece line was one row
           holding a 24-item list - impossible to tick off, filter, or paste
           beside a scanner's output.

           Each piece gets its own row. Quantity and Issued Qty are 1 on each,
           so the column still sums to the quantity issued, and the material
           columns repeat so every row stands on its own. The ticket's own
           columns stay on the ticket's FIRST row only, exactly as before - a
           ticket is still one ticket however many pieces it has.

           A line with one serial or none is untouched: one row, and the
           serial cell is the single serial or blank. Only a line that
           actually has something to split gets split, so nothing moves for
           the 2,113 of 3,484 lines that carry no serials at all.

           In the live data every line with serials has exactly as many as
           its Issued Qty - 1,371 of 1,371, no exceptions - so splitting on
           the serial count and writing 1 per row cannot disagree with the
           quantity. If that ever stops being true the serial count wins,
           because the serials are the things being counted. */
        var sns = (g.sn || []), reps = sns.length > 1 ? sns.length : 1, split = reps > 1;
        for (var r = 0; r < reps; r++) {
          var first = i === 0 && r === 0;
          out.push([
            first ? t.id : '', first ? (t.stage || '') : '', first ? localStamp(t.wh_updated_at) : '',
            first ? (t.reservation || '') : '', t.wo || '', t.site || '', t.site_name || '',
            l.code || '', l.desc || '', split ? 1 : (l.qty == null ? '' : l.qty), l.uom || '',
            first ? (t.team || '') : '', first ? (t.status === 'completed' ? 'Completed' : 'Inprogress') : '',
            first ? nz(issuing(t, today)) : '', first ? done : '', first ? got : '',
            first && done && !got ? nz(waiting(t, mk, today)) : '',
            g.res || '', g.gi || '', g.date || '', split ? 1 : (g.qty == null ? '' : g.qty),
            split ? sns[r] : sns.join(', '), g.sloc || '', g.wbs || '',
            l.code && t.done_at ? issueCheck(l) : '',
            first ? (t.phase || '') : '', first ? (t.stream || '') : '',
            first ? (t.order_no || '') : '', first ? (t.grn || '') : ''
          ]);
        }
      });
      /* The lines the card struck off, under the live ones, marked as what
         they are. Leaving them out of the sheet would make the sheet disagree
         with the screen, and somebody would reconcile the difference by hand. */
      (t.removed || []).forEach(function (r) {
        var row = new Array(HEADERS.length).fill('');
        row[7] = r.code || ''; row[8] = r.desc || '';
        row[9] = r.qty == null ? '' : r.qty; row[10] = r.uom || '';
        row[4] = t.wo || ''; row[5] = t.site || ''; row[6] = t.site_name || '';
        row[24] = 'Removed';
        row[25] = t.phase || ''; row[26] = t.stream || '';
        out.push(row);
      });
    });
    return out;
  }
  /* ---- the collection sheet ----

     Export selected writes THESE ten columns, not the twenty-nine the
     filter export writes. The two sheets answer different questions and
     were wrongly made identical: the wide one is the WorkHub record, for
     reconciling; this one is carried to a counter to collect against, and
     the columns are the ones you read out loud at the window.

     The layout is Sithuwaaa's, taken from the sheet he sent on 11 November
     rather than invented here:

       Ticket ID · Site ID · Site Name · GI Number · Reservation No ·
       Material Code · Material Description · UOM · Qty · S/N

     EVERY ROW STANDS ALONE. No column is left blank just because the row
     above repeats it - a counting sheet gets sorted and filtered, and a
     ticket number that only appears on the first of its rows disappears
     the moment anybody sorts by material.

     UOM COMES FROM THE NOTE FIRST. The line's own unit is blank on 646 of
     the lines that have one on the Goods Issue Note, and the sheet he sent
     reads "EA" where the line says nothing - so the note wins and the
     line is the fallback. Qty the same way.

     RESERVATION IS THE NOTE'S, not the card's. It sits beside GI Number
     and belongs to it; a note can be issued against a reservation the card
     never mentions, and that is the number asked for at the counter. The
     card's own field is the fallback.

     Removed lines are left out. The wide sheet carries them marked
     'Removed' in a column this sheet does not have, and a struck-off line
     with nowhere to say so is worse than an absent one on a sheet somebody
     collects from. */
  var PICK_HEADERS = ['Ticket ID', 'Site ID', 'Site Name', 'GI Number', 'Reservation No',
    'Material Code', 'Material Description', 'UOM', 'Qty', 'S/N'];

  function pickSheet(tickets) {
    var out = [PICK_HEADERS.slice()];
    (tickets || []).forEach(function (t) {
      (t.lines || []).forEach(function (l) {
        var g = l.gin || {};
        var uom = s(g.uom) || s(l.uom);
        var qty = g.qty == null ? l.qty : g.qty;
        var res = s(g.res) || s(t.reservation);
        var sns = (g.sn || []), reps = sns.length > 1 ? sns.length : 1, split = reps > 1;
        for (var r = 0; r < reps; r++) {
          out.push([
            nz(t.id), s(t.site), s(t.site_name), s(g.gi), res,
            s(l.code), s(l.desc), uom,
            split ? 1 : (qty == null ? '' : qty),
            split ? sns[r] : (sns[0] || '')
          ]);
        }
      });
    });
    return out;
  }

  function nz(v) { return v == null ? '' : v; }
  function localStamp(v) {
    if (!v) return '';
    var d = new Date(v);
    return isNaN(d) ? '' : localDay(v) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* Every reservation a ticket knows about, distinct, in the order first met.
     Three places can carry one and they do not always agree:

       t.reservation   what WorkHub writes on the card. Already more than one
                       when there is more than one - '1772793 / 1764338'.
       gin.res         what each Goods Issue Note was issued against. A note
                       can name a reservation the card never mentioned, which
                       is exactly the case where showing only the card's field
                       hides the number you need at the counter.

     Split on both / and , because the card's own field uses the first and a
     pasted list uses the second. */
  function reservations(t) {
    var out = [], seen = {};
    var add = function (v) {
      s(v).split(/[\/,]/).forEach(function (p) {
        var k = p.trim();
        if (k && !seen[k]) { seen[k] = 1; out.push(k); }
      });
    };
    if (!t) return out;
    add(t.reservation);
    (t.gins || []).forEach(function (g) { if (g) add(g.res); });
    (t.lines || []).forEach(function (l) { if (l && l.gin) add(l.gin.res); });
    return out;
  }

  /* ------------------------------------------------ how old is this screen

     Two stamps, because they answer two different questions:

       checked_at   when WorkHub24 was last ASKED. Written by every sync,
                    including one that found nothing - that is the whole
                    reason wh24_sync exists (migration 038).
       updatedAt    when a ticket last actually CHANGED, which is the newest
                    synced_at across the rows on screen.

     A sync that finds nothing moves the first and not the second, so
     "checked ten minutes ago and nothing had moved" and "nobody has synced
     since Tuesday" are different answers and must never look the same.

     The thresholds live here because two controls ask this same question -
     the hero tile's note and the bar's status button - and a copy each is how
     they end up disagreeing about what "stale" means. Hours, not days: the
     warehouse issues through the morning and the number anybody acts on is
     "can collect now". */
  var FRESH_WARN = 12, FRESH_BAD = 24;              /* hours */
  function freshness(f) {
    f = f || {};
    var now = f.now != null ? new Date(f.now).getTime() : Date.now();
    var checked = f.checkedAt || null, updated = f.updatedAt || null;
    /* The check where there is one. It is the later of the two by definition -
       a row cannot be written without a sync writing it - and it is the one
       that says somebody looked. */
    var at = checked || updated;
    var hours = at ? (now - new Date(at).getTime()) / 3600000 : null;
    var level = hours == null ? 'never'
              : hours >= FRESH_BAD ? 'bad'
              : hours >= FRESH_WARN ? 'warn' : 'ok';
    var changed = f.changed == null ? null : +f.changed;
    return {
      level: level,
      hours: hours,
      checkedAt: checked,
      updatedAt: updated,
      checkedBy: f.checkedBy || null,
      tickets: f.tickets == null ? null : +f.tickets,
      changed: changed,
      headline: level === 'never' ? 'Never synced'
              : level === 'bad'   ? 'Out of date'
              : level === 'warn'  ? 'Worth a sync'
              :                     'Up to date',
      why: level === 'never'
             ? 'Nothing has been read from WorkHub24 yet, so none of these numbers are real.'
           : level === 'bad'
             ? 'Nobody has asked WorkHub24 in over a day – sync before you act on this.'
             /* the hours, not "half a day": the person reading this is deciding
                whether to drive to the warehouse */
           : level === 'warn'
             ? 'Nobody has asked WorkHub24 in over ' + FRESH_WARN + ' hours.'
             : 'WorkHub24 was asked recently, so this is what WorkHub says.',
      /* Said out loud, because "checked, and nothing had moved" is a real and
         reassuring answer that an unchanged timestamp cannot give. Null when
         nothing has ever been checked - there is no result to report. */
      result: checked == null ? null
            : changed === 0 ? 'nothing had moved'
            : changed > 0 ? changed + (changed === 1 ? ' ticket changed' : ' tickets changed')
            : null
    };
  }

  /* ------------------------------------------------------ what has happened

     A week of changes, newest first, built from rows the page already has.
     No table of its own, and nothing to prune: an entry falls out of the
     window when its stamp ages past seven days, and a sync that changes
     nothing writes no rows, so a quiet week leaves the list exactly as it
     was. That is the behaviour, not a happy accident of it.

     THREE THINGS IT IS CAREFUL ABOUT, each of which it got wrong first:

     1. synced_at says the ROW was written, not what about it moved. A
        corrected title or a newly stored document writes a fresh stamp too.
        So the verdict comes from prev_state, which the sync writes at the
        one moment it holds both versions, and never from the stamp:

          prev === ''        a new ticket
          prev == null       unknown - the row predates migration 044, or
                             was written by a page talking to a database
                             without the column. Reads 'update', never a
                             state change, because we do not know there was
                             one.
          prev === state     the row changed for some other reason
          otherwise          a real move, prev -> state

     2. A MASS REPUBLISH IS NOT A WEEK OF NEWS. The widening rewrote every
        row; so did the document re-sync. Either would have filled the feed
        with 696 identical lines and buried the twelve tickets that actually
        moved - useless precisely when something big has just happened. Rows
        written by one publish share one synced_at (wh24Publish stamps the
        whole publish, not each chunk), so a publish is countable, and one
        over `bulk` rows collapses to a single entry carrying its own events
        for whoever wants to open it. Collapsed, never hidden: a mass
        republish is a real event and should be visible as one.

     3. ONE ENTRY PER TICKET. A row carries only its latest write, so a
        ticket that moved twice this week shows its latest move and the state
        it was in just before that - not the whole path. Known and accepted;
        the alternative is a history table.

     Hand-marked collections come from the mark, not the ticket: marking
     collected writes wh24_marks and never touches the ticket row, so without
     this the one event somebody enters by hand would be the one event the
     feed never mentioned. */
  var NEWS_DAYS = 7, NEWS_BULK = 50;
  function news(tickets, marks, opt) {
    opt = opt || {};
    var now = opt.now != null ? new Date(opt.now).getTime() : Date.now();
    var days = opt.days == null ? NEWS_DAYS : opt.days;
    var bulk = opt.bulk == null ? NEWS_BULK : opt.bulk;
    var cut = now - days * 86400000;
    var list = (tickets || []).filter(function (t) { return !!t; });

    /* How big each publish was. Counted over EVERY row held, not only the
       ones in the window: a publish's size is its size, and a row rewritten
       since legitimately no longer counts towards the one that wrote it. */
    var size = {};
    list.forEach(function (t) {
      if (t.synced_at) size[t.synced_at] = (size[t.synced_at] || 0) + 1;
    });

    var items = [];
    list.forEach(function (t) {
      var mk = markOf(marks, t);
      var rowAt = t.synced_at || null;
      var markAt = mk && mk.updated_at ? mk.updated_at : null;
      var rowMs = rowAt ? Date.parse(rowAt) : NaN;
      var markMs = markAt ? Date.parse(markAt) : NaN;
      /* The later of the two is what happened to this ticket most recently.
         A mark is its own kind of event and carries no prev_state - nobody
         recorded what the ticket was before somebody wrote the date on it. */
      var byMark = !isNaN(markMs) && (isNaN(rowMs) || markMs > rowMs);
      var at = byMark ? markAt : rowAt, ms = byMark ? markMs : rowMs;
      if (at == null || isNaN(ms) || !(ms > cut)) return;

      var st = state(t, mk);
      var prev = byMark ? null : t.prev_state;
      var kind = byMark ? 'mark'
               : prev === '' ? 'new'
               : prev == null ? 'update'
               : prev === st ? 'update'
               : 'move';
      items.push({
        key: key(t), id: t.id, stream: s(t.stream),
        site: s(t.site), siteName: s(t.site_name),
        at: at, ms: ms, state: st,
        prev: kind === 'move' ? prev : null,
        kind: kind,
        /* KNOWN to have landed where it started. prev == null is a row
           written before migration 044 - unknown, not unchanged - so it is
           deliberately not folded in here. Only a row that recorded what it
           was and matches it can be called quiet. */
        same: !byMark && prev != null && prev === st,
        by: byMark ? ((mk && mk.collected_by) || null) : null,
        /* which publish wrote it, so the caller can see the grouping it was
           put in rather than having to trust it */
        batch: byMark ? null : rowAt,
        batchSize: byMark ? 0 : (size[rowAt] || 0)
      });
    });

    /* Collapse the mass publishes. A batch keeps its own events so it can be
       opened, and takes the time of the publish that made it. */
    var out = [], batches = {};
    items.forEach(function (it) {
      if (it.batch && it.batchSize > bulk) {
        var b = batches[it.batch];
        if (!b) {
          b = batches[it.batch] = { kind: 'batch', at: it.batch, ms: Date.parse(it.batch),
                                    n: it.batchSize, events: [] };
          out.push(b);
        }
        b.events.push(it);
        return;
      }
      out.push(it);
    });
    var byTime = function (a, b) { return b.ms - a.ms || (a.key < b.key ? -1 : 1); };
    out.sort(byTime);
    Object.keys(batches).forEach(function (k) { batches[k].events.sort(byTime); });
    return out;
  }
  /* ------------------------------------------------- the digest

     news() gives one entry per thing that happened. That is the right
     model and the wrong thing to read: after a maintenance sync it is six
     hundred lines of "re-synced", with the two tickets that actually moved
     somewhere in the middle of them.

     The digest answers the question a person actually has - what happened
     in that sync - by bucketing per publish and grouping by where each
     ticket LANDED. Three tickets becoming ready is one line saying three,
     not three lines saying one.

     Two things are deliberately kept rather than dropped:

       quiet   rows that recorded what they were and landed on it. They
               are counted, never listed, and the caller shows them as one
               muted line. Dropping them entirely would make a sync that
               ran and found nothing look identical to a sync that never
               ran, which is the distinction the whole tool turns on.

       byHand  a collection date somebody typed is not part of any sync
               and has no publish stamp, so it is not bucketed into one.
               It is its own list. */
  /* ---- the feed as it was RECORDED, not as it is worked out (094) -------

     news() above infers what happened from the tickets as they stand now.
     A ticket carries one prev_state - one transition - so it can only ever
     account for its most recent event, and a later sync that rewrote it
     took it out of every earlier sync's group. That is how a month of real
     movements came to read as a month of \u201cNothing moved\u201d. This reads the
     log instead, which no later sync can reach.

     SAME ENTRY SHAPE, so newsDigest groups either without knowing which it
     was handed - with one addition. A run that moved nothing still has to
     produce something, because \u201cthis sync compared 24 rows and none of them
     moved\u201d is a sentence the Inbox says and no movement row can carry it.
     That is kind 'run', and it is the only entry here that is not an event.

     MARKS ARE NOT IN HERE. Somebody writing a collection date is not a
     sync, and a mark is never overwritten by one, so deriving those from
     the marks themselves stays complete and stays where it was. */
  function newsLogged(moves, runs, opt) {
    opt = opt || {};
    var now = opt.now != null ? new Date(opt.now).getTime() : Date.now();
    var days = opt.days == null ? NEWS_DAYS : opt.days;
    var cut = now - days * 86400000;
    var size = {};
    (moves || []).forEach(function (m) { if (m && m.at) size[m.at] = (size[m.at] || 0) + 1; });
    var out = [];
    (moves || []).forEach(function (m) {
      if (!m || !m.at) return;
      var ms = Date.parse(m.at); if (isNaN(ms) || !(ms > cut)) return;
      var isNew = m.kind === 'new';
      out.push({
        key: String(m.ticket) + '|' + s(m.stream), id: m.ticket, stream: s(m.stream),
        site: s(m.site), siteName: s(m.site_name),
        at: m.at, ms: ms, state: m.to_state,
        /* prev only where there IS a before. A logged move whose from_state
           is null is a row first seen by the log, not a transition. */
        prev: isNew ? null : (m.from_state || null),
        kind: isNew ? 'new' : 'move',
        same: false, by: null, batch: m.at, batchSize: size[m.at] || 0
      });
    });
    (runs || []).forEach(function (r) {
      if (!r || !r.at) return;
      var ms = Date.parse(r.at); if (isNaN(ms) || !(ms > cut)) return;
      out.push({ kind: 'run', at: r.at, ms: ms, batch: r.at,
                 quiet: Number(r.quiet) || 0, tickets: Number(r.tickets) || 0 });
    });
    out.sort(function (a, b) { return b.ms - a.ms; });
    return out;
  }

  function newsDigest(entries) {
    var flat = [];
    (entries || []).forEach(function (e) {
      if (!e) return;
      if (e.kind === 'batch') { (e.events || []).forEach(function (x) { flat.push(x); }); return; }
      flat.push(e);
    });

    var syncs = {}, order = [], byHand = [];
    flat.forEach(function (e) {
      if (e.kind === 'mark') { byHand.push(e); return; }
      var k = e.batch || e.at;
      if (!k) return;
      var S = syncs[k];
      if (!S) { S = syncs[k] = { at: k, ms: Date.parse(k), moved: 0, quiet: 0, g: {}, order: [] }; order.push(k); }
      /* A RUN'S OWN LINE (094). It is not an event and must not be counted
         as one: it exists so a sync that moved nothing still appears, and
         so the re-synced count comes from what the run actually compared
         rather than from how many quiet rows happened to be written. */
      if (e.kind === 'run') { S.quiet = e.quiet || 0; S.ran = true; return; }
      if (e.same) { S.quiet++; return; }
      S.moved++;
      /* grouped by where it LANDED, which is the thing being scanned for.
         A new ticket is its own group - it did not land anywhere, it
         arrived - and is not folded in with tickets that moved into the
         same state. */
      var gk = e.kind === 'new' ? 'new' : e.state;
      var g = S.g[gk];
      if (!g) { g = S.g[gk] = { key: gk, kind: e.kind === 'new' ? 'new' : 'move', state: e.state, n: 0, items: [] }; S.order.push(gk); }
      g.n++; g.items.push(e);
    });

    var newest = function (a, b) { return b.ms - a.ms; };
    var list = order.map(function (k) {
      var S = syncs[k];
      var groups = S.order.map(function (g) { return S.g[g]; });
      /* biggest group first, then by name so two groups of equal size do
         not swap places between renders */
      groups.sort(function (a, b) { return b.n - a.n || (a.key < b.key ? -1 : 1); });
      groups.forEach(function (g) { g.items.sort(newest); });
      return { at: S.at, ms: S.ms, moved: S.moved, quiet: S.quiet, groups: groups, ran: !!S.ran };
    }).filter(function (S) { return !isNaN(S.ms); }).sort(newest);

    byHand.sort(newest);
    return { syncs: list, byHand: byHand };
  }

  /* How many of them are newer than the last time this person looked. A
     collapsed publish counts as the one line it draws, not as its 696 rows -
     a badge saying 696 after a maintenance sync is the same flood in a
     smaller place. */
  function newsUnseen(entries, since) {
    var t = since ? Date.parse(since) : NaN;
    if (isNaN(t)) return (entries || []).length;
    return (entries || []).filter(function (e) { return e.ms > t; }).length;
  }

  return { splitTask: splitTask, current: current, doneTimes: doneTimes, num: num, ginDate: ginDate,
           reservations: reservations,
           freshness: freshness, FRESH_WARN: FRESH_WARN, FRESH_BAD: FRESH_BAD,
           news: news, newsLogged: newsLogged, newsDigest: newsDigest, newsUnseen: newsUnseen, NEWS_DAYS: NEWS_DAYS, NEWS_BULK: NEWS_BULK,
           stem: stem, stems: stems, key: key, markOf: markOf,
           rowsFor: rowsFor, ph2Ready: ph2Ready, readyBy: readyBy, ph2Issued: ph2Issued, ph2Material: ph2Material, attachDocs: attachDocs,
           bulkApproved: bulkApproved, bulkState: bulkState, bulkStatus: bulkStatus,
           noteCount: noteCount, markOdd: markOdd,
           ph2Collected: ph2Collected, confirmations: confirmations,
           needsCheck: needsCheck, collectedBracket: collectedBracket,
           siteFromTitle: siteFromTitle, KNOWN_STATES: KNOWN_STATES,
           isPdf: isPdf, PDF_MIN: PDF_MIN, docName: docName, docNames: docNames,
           match: match, record: record, localDay: localDay, realDay: realDay,
           collectedOn: collectedOn, daysBetween: daysBetween, state: state, waiting: waiting,
           issuing: issuing, issueCheck: issueCheck, matches: matches, matchesAt: matchesAt, sheet: sheet,
           pipeline: pipeline, pickList: pickList,
           HEADERS: HEADERS, PICK_HEADERS: PICK_HEADERS, pickSheet: pickSheet };
}));
