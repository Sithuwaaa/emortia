/* attendance.js - what the day adds up to.

   No DOM in here, so it runs under node and the tests are real:

     node tools/attendance/attendance.test.js

   HOW THE DAY WORKS

   A photo is the record. Somebody on the shared device takes one picture of
   whoever is starting the shift and submits it; the time and the location are
   stamped on it at that moment, not typed afterwards. The same again when the
   shift ends. The office then ticks the faces it can see in each photo, and
   the attendance sheet fills itself in from those ticks.

   Nothing here trusts a person to type a time. The only thing anybody enters
   by hand is which names are in which photograph, and that is a judgement a
   person has to make anyway. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ATT = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var s = function (v) { return String(v == null ? '' : v).trim(); };
  var pad = function (n) { return String(n).padStart(2, '0'); };

  /* The local calendar day, not UTC. A shift that starts at 06:00 in Colombo
     is the 4th here and the 3rd in London, and the sheet is read in Colombo. */
  function dstr(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function hm(mins) { return pad(Math.floor(mins / 60)) + ':' + pad(mins % 60); }
  function minsOf(ts) { var d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); }
  /* A LENGTH OF TIME, WRITTEN THE WAY THE CLOCKS ABOVE IT ARE.

     Hours used to be decimal: 09:00 to 20:10 came out as 11.17, which is
     eleven hours and ten minutes written as a fraction. Sat in a column
     between two clock times it read as 11:17 and was wrong by seven
     minutes; 08:00 to 18:30 read 10.50 for ten and a half hours. Nobody
     converts .17 back to :10 in their head, and the sheet never said it
     should be.

     Hours are NOT zero-padded, so a duration cannot be mistaken for a time
     of day - 8:30 is eight and a half hours, 08:30 is half past eight in
     the morning. Minutes always are. It carries past 24 without wrapping,
     because a month's total is 139:25 and not 19:25. */
  function dur(mins) {
    var m = Math.max(0, Math.round(mins || 0));
    return Math.floor(m / 60) + ':' + pad(m % 60);
  }
  function fmt(ts) { return ts ? hm(minsOf(ts)) : '—'; }

  /* Late is the shift start plus whatever grace is allowed. Both are settings
     rather than constants: the lamp-pole crews do not all start at nine.

     The fallback matters more than it looks. Five places below call
     lateAfter() with nothing when they are handed no cutoff, so whatever is
     written here is a second rule living in the same codebase as the first.
     It used to say 08:30 while the tool said 09:00, which meant any caller
     that forgot to pass the cutoff would quietly mark people late by a rule
     nobody had chosen. It now agrees with the tool. */
  function lateAfter(shiftStart, graceMinutes) {
    var p = s(shiftStart || '09:00').split(':');
    var h = parseInt(p[0], 10), m = parseInt(p[1], 10);
    if (isNaN(h)) h = 9; if (isNaN(m)) m = 0;
    var g = parseInt(graceMinutes, 10);
    return h * 60 + m + (isNaN(g) ? 15 : g);
  }

  /* A reference somebody can quote on the phone. Date and the tail of the
     timestamp: short enough to read out, unique enough within a day. */
  function refFor(date, ts) {
    return 'A' + s(date).replace(/-/g, '') + '-' + String(ts).slice(-4);
  }

  function isNight(u) { return !!u && /^N:/.test(u.ref || ''); }
  function ofDay(records, date) {
    return (records || []).filter(function (r) { return s(r.date) === s(date); });
  }

  /* ---------------------------------------------------------- the sheet

     One row per person on the roster, whether or not they turned up - an
     attendance sheet that only lists the people who came is a list of the
     people who came, and the useful half of it is who did not.

     The earliest clock-in they appear in and the latest clock-out: if two
     photos were taken at the start of a shift, being in either one is being
     there, and the first is when they arrived. */
  /* Leave is a mark the office puts against a person for a day: it is not the
     same fact as not turning up, and a sheet that calls them both Absent is
     wrong about somebody who asked in advance. A photograph outranks it - if
     they were marked on leave and came in anyway, they were here. */
  /* Which days the tool has anything at all for. A day nobody filed on is not
     a day twenty-five people were absent - it is a day the tool was not being
     used, and painting it red says something about people that is not true.
     Before any of this was switched on every day would have read as a full
     team absence, which is worse than showing nothing. */
  function daysWithRecords(records) {
    var seen = {};
    (records || []).forEach(function (r) { if (r && r.date) seen[r.date] = true; });
    return seen;
  }

  /* A public holiday is a fact about the country, not about a person. It has
     to be written down somewhere - Poya days follow the moon and the rest are
     gazetted - so it is read from a list rather than worked out. */
  function holidayOn(date, holidays) {
    var hit = null;
    (holidays || []).forEach(function (h) { if (h && h.day === date && !hit) hit = h; });
    return hit;
  }

  function buildSheet(people, records, date, lateMins, leave, opts) {
    var o = opts || {};
    var hol = o.holiday || null;
    /* noData is decided by the caller, which can see the whole month; a single
       day cannot tell "nobody came" from "nothing was filed". */
    var blank = !!o.noData;
    var marks = {}, nightMark = {};
    /* A NIGHT SHIFT RIDES IN WITH THE LEAVE MARKS, flagged night: true, so
       every caller that already hands the sheet its leave hands it the
       night marks too without a second argument threaded through them all.
       It is not leave: it never changes the day's status. (31 Dec) */
    (leave || []).forEach(function (l) {
      if (!l || l.day !== date) return;
      if (l.night) nightMark[l.person] = l; else marks[l.person] = l;
    });
    /* Night stamps are typed by the office with an N: reference. They are
       a second pair - the day's clock in and out are read without them. */
    var dayAll = ofDay(records, date);
    var ups = dayAll.filter(function (u) { return !isNight(u); });
    var nups = dayAll.filter(isNight);
    var la = lateMins == null ? lateAfter() : lateMins;
    return (people || []).map(function (p) {
      var mine = function (kind) {
        return ups.filter(function (u) {
          return u.kind === kind && (u.members || []).indexOf(p.id) > -1;
        });
      };
      var ins = mine('in').sort(function (a, b) { return a.ts - b.ts; });
      var outs = mine('out').sort(function (a, b) { return b.ts - a.ts; });
      var i = ins[0] || null, o = outs[0] || null;
      var nmine = function (kind) {
        return nups.filter(function (u) { return u.kind === kind && (u.members || []).indexOf(p.id) > -1; });
      };
      var ni = nmine('in').sort(function (a, b) { return a.ts - b.ts; })[0] || null;
      var no = nmine('out').sort(function (a, b) { return b.ts - a.ts; })[0] || null;
      var night = (nightMark[p.id] || ni || no) ? {
        marked: !!nightMark[p.id], in: fmt(ni && ni.ts), out: fmt(no && no.ts),
        inId: ni ? ni.id : '', outId: no ? no.id : '',
        mins: ni && no && no.ts > ni.ts ? Math.round((no.ts - ni.ts) / 60000) : null,
        hours: ni && no && no.ts > ni.ts ? dur(Math.round((no.ts - ni.ts) / 60000)) : '—',
        worked: !!ni, closed: !!(ni && no),
        note: (nightMark[p.id] && nightMark[p.id].note) || '' } : null;

      var late = !!i && minsOf(i.ts) > la;
      var mark = marks[p.id] || null;
      var status = 'Absent', tag = 'tag-out';
      /* The order matters, weakest claim first.

         "Nothing was filed" is the weakest thing the sheet can say, so
         anything else outranks it - a leave mark is the office stating a fact
         about this person on this day, and it stays visible whether or not
         anybody else clocked in. A holiday outranks both. And a photograph
         outranks everything: somebody who came in on a Poya day, or on a day
         marked leave, was here, and the sheet says so. */
      if (blank && !i) { status = 'No record'; tag = 'tag-none'; }
      if (hol && !i)   { status = hol.name || 'Holiday'; tag = 'tag-holiday'; }
      if (mark && !i)  { status = mark.label || 'Leave'; tag = 'tag-leave'; }
      /* came only for the night: worked, not absent */
      if (!i && night && night.worked && !(mark && !hol)) { status = 'Night shift'; tag = 'tag-night'; }
      if (i) { status = late ? 'Late' : 'On time'; tag = late ? 'tag-late' : 'tag-ok'; }
      /* still on site: clocked in, no photo out yet */
      if (i && !o) { status = status + ' · in'; }

      /* A stamp the office typed is not the same evidence as a photograph, and
         the sheet should not pretend otherwise. It counts identically - the
         crews often do not send a picture and a day worked is a day worked -
         but it says which it is, so a disputed row can be traced back to
         either a face or a decision somebody made. */
      var typed = function (u) { return !!u && /^M:/.test(u.ref || ''); };

      return {
        id: p.id, name: p.name, role: p.role || '',
        in: fmt(i && i.ts), out: fmt(o && o.ts),
        inId: i ? i.id : '', outId: o ? o.id : '',
        inTyped: typed(i), outTyped: typed(o),
        /* WHETHER THE CREW PHONE TOOK A PICTURE - not the picture itself.

           Clock in and clock out are separate stamps with separate pictures,
           so these are separate fields: one flag on the row would have had
           to pick an end, and the one it did not pick would have read as a
           stamp nobody photographed.

           It is a flag and not the image because the images are about 35 kB
           of base64 each. A full roster of twenty clocking both ends is
           forty of them - measured at 1,450.9 kB of day view against 55.6 kB
           without, twenty-six times the weight - so attendDay no longer
           reads them at all. It reads which records have one, and the page
           fetches a single picture when somebody opens it.

           Two ways in, because there are two ways a record arrives: hasPhoto
           from the day read, and photo from a record that already carries
           the image (the office filing one by hand, and the tests).

           False, never the person's profile picture, when the stamp carries
           no image. Most carry none: of 14 stamps filed so far, 3 have a
           picture. A fallback would put a face the camera never saw on the
           other eleven. */
        inHasPhoto: !!(i && (i.hasPhoto || i.photo)), outHasPhoto: !!(o && (o.hasPhoto || o.photo)),
        inGeo: i ? (i.geo || '—') : '—', outGeo: o ? (o.geo || '—') : '—',
        /* hours only when both ends exist - half a day is not a number.
           mins is the one that is added up; hours is the one that is read. */
        mins: i && o ? Math.round((o.ts - i.ts) / 60000) : null,
        hours: i && o ? dur(Math.round((o.ts - i.ts) / 60000)) : '—',
        status: status, tagClass: tag, late: late, present: !!i, closed: !!(i && o),
        /* on leave and not here: the one case an empty row is accounted for */
        leave: !!(mark && !i), note: mark ? (mark.note || '') : '',
        /* A DAY OFF IS NOT LEAVE. It is a mark like leave - the office wrote it
           down - but the day is unpaid and not worked by arrangement, so it is
           counted on its own and never as leave or as an absence. */
        dayoff: !!(mark && !i && /^day\s*off$/i.test(String(mark.label || '').trim())),
        /* the night pair, when there is one (marked, or a night time typed) */
        night: night,
        nightOnly: !i && !!(night && night.worked) && !mark,
        /* Nothing was filed that day by anybody, so this row is a gap in the
           record rather than a statement about this person. Everything that
           counts days has to skip it or the figures are fiction. A leave mark
           or a holiday is not a gap - somebody wrote those down. */
        noData: blank && !i && !mark && !hol && !night,
        /* A day off for the country. Not present, and not absent either. */
        holiday: (!i && !!hol) ? (hol.name || 'Holiday') : ''
      };
    });
  }

  /* Twenty-five names in one column is a list to be scrolled; the same names
     under Office, Supervisor, Trainee and Field is a sheet somebody can find
     their crew in. The roster is already ordered so the groups fall together,
     so this only has to notice where one ends. */
  function groupSheet(sheet) {
    var out = [], last = null;
    (sheet || []).forEach(function (r) {
      var g = r.role || 'Everyone else';
      if (!last || last.role !== g) { last = { role: g, rows: [] }; out.push(last); }
      last.rows.push(r);
    });
    return out;
  }

  function stats(sheet, dayRecords) {
    var present = (sheet || []).filter(function (r) { return r.present; });
    var late = (sheet || []).filter(function (r) { return r.late; });
    var named = (dayRecords || []).reduce(function (a, u) { return a + (u.members || []).length; }, 0);
    var onLeave = (sheet || []).filter(function (r) { return r.leave; });
    return {
      photos: (dayRecords || []).length,
      named: named,
      present: present.length,
      roster: (sheet || []).length,
      late: late.length,
      leave: onLeave.length,
      /* absent means unaccounted for: on leave is accounted for */
      absent: (sheet || []).length - present.length - onLeave.length
    };
  }

  /* The last ten days, newest first. Ten because a sheet older than that is a
     question for the export rather than the screen. */
  function dateOpts(today, n) {
    var base = today ? new Date(today + 'T12:00:00') : new Date();
    var out = [];
    for (var i = 0; i < (n || 10); i++) {
      var d = new Date(base.getTime());
      d.setDate(d.getDate() - i);
      out.push({
        value: dstr(d),
        label: (i === 0 ? 'Today · ' : '') +
          d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
      });
    }
    return out;
  }

  /* What the device does next. Its own clock-in closes when its own clock-out
     is filed, and the whole thing expires after a day so a phone left on a
     shelf is ready again tomorrow rather than stuck on yesterday. */
  function deviceState(device, now) {
    now = now || Date.now();
    if (!device || !device.expires || device.expires <= now) return { in: null, out: null, next: 'in', done: false };
    return {
      in: device.in || null,
      out: device.out || null,
      next: device.in ? 'out' : 'in',
      done: !!(device.in && device.out)
    };
  }
  /* CLEARING ONE PERSON'S DAY, WITHOUT CLEARING ANYBODY ELSE'S.

     A photograph is shared. One picture can have six faces ticked on it, so
     deleting the record to clear one person's day would take the other five
     with it - and the office would not find out until somebody noticed a
     day missing a week later.

     So the decision is per stamp, and there are only two of them:
       drop   this person is the last name on the record, and an empty
              record is litter
       untick the record stays with the other names on it

     It is here rather than in the page because it is the part that can be
     wrong in a way nobody sees. The page turns the plan into two questions
     and then into calls; this decides which call each stamp gets, and it is
     the only thing in the chain that is worth a test.

     Returns [] when there is nothing filed, so the caller can say so rather
     than asking a question about no work. */
  function clearPlan(personId, records, day) {
    var out = [];
    (records || []).forEach(function (r) {
      if (day && r.date !== day) return;
      var members = r.members || [];
      if (members.indexOf(personId) < 0) return;
      var others = members.filter(function (m) { return m !== personId; });
      out.push({ id: r.id, kind: r.kind, ts: r.ts,
                 drop: others.length === 0, others: others });
    });
    /* clock-in before clock-out, so the questions and any half-done
       failure read in the order the day happened */
    out.sort(function (a, b) {
      if (a.kind !== b.kind) return a.kind === 'in' ? -1 : 1;
      return (a.ts || 0) - (b.ts || 0);
    });
    return out;
  }
  function hoursBetween(a, b) {
    return (a && b) ? dur(Math.round((b - a) / 60000)) : '';
  }

  /* Ticking a face on or off. Returns a new record rather than editing the one
     handed in, so a failed save leaves what is on screen untouched. */
  function toggleMember(record, personId) {
    var members = (record.members || []).slice();
    var at = members.indexOf(personId);
    if (at > -1) members.splice(at, 1); else members.push(personId);
    var out = {};
    Object.keys(record).forEach(function (k) { out[k] = record[k]; });
    out.members = members;
    return out;
  }

  /* The rows the export writes. Built here rather than in the page so the
     spreadsheet and the table on screen can never disagree about a day. */
  function exportRows(sheet, date, lateMins) {
    var head = ['Staff', 'Role', 'Clock in', 'In location', 'Clock out', 'Out location', 'Hours', 'Status'];
    var rows = (sheet || []).map(function (r) {
      return [r.name, r.role, r.in, r.inGeo, r.out, r.outGeo, r.hours, r.status];
    });
    var st = stats(sheet, []);
    return {
      title: 'Daily attendance · ' + s(date),
      note: st.present + ' of ' + st.roster + ' present · ' + st.late +
            ' late · ' + st.leave + ' on leave · ' + st.absent + ' absent · late is any clock-in after ' +
            hm(lateMins == null ? lateAfter() : lateMins),
      head: head, rows: rows
    };
  }

  /* ------------------------------------------------------------- a month

     The day sheet answers who is here. A month answers how much somebody
     worked, which is the question the office is actually asked - by a payroll
     line, by a query about one person, by a query about the crew. All three
     are built out of buildSheet, one day at a time, so a month can never
     disagree with the days it is made of.

     Days that have not happened yet are left out rather than counted absent:
     an export taken on the 5th should not say a person missed the rest of the
     month. */
  /* The last day of a month, counted rather than assumed. Day 0 of the month
     after is the last day of this one, which is the only way to get this right
     without a table of month lengths and a leap-year rule of one's own.
     Anything that asks the database for "the month" has to go through here:
     a range that ends on the 31st of September is not a late row, it is an
     error the whole query dies of. */
  function monthEnd(ym) {
    var p = s(ym).split('-');
    var y = parseInt(p[0], 10), m = parseInt(p[1], 10);
    if (!y || !m || m < 1 || m > 12) return '';
    return y + '-' + pad(m) + '-' + pad(new Date(y, m, 0).getDate());
  }
  function monthStart(ym) {
    var e = monthEnd(ym);
    return e ? e.slice(0, 8) + '01' : '';
  }
  function monthDays(ym, today) {
    var p = s(ym).split('-');
    var y = parseInt(p[0], 10), m = parseInt(p[1], 10);
    if (!y || !m || m < 1 || m > 12) return [];
    var last = new Date(y, m, 0).getDate();
    if (today && s(today).slice(0, 7) === s(ym)) {
      var d = parseInt(s(today).slice(8, 10), 10);
      if (d && d < last) last = d;
    }
    var out = [];
    for (var i = 1; i <= last; i++) out.push(y + '-' + pad(m) + '-' + pad(i));
    return out;
  }
  function monthLabel(ym) {
    var p = s(ym).split('-');
    var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, 1);
    return isNaN(d.getTime()) ? s(ym) :
      d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }
  /* ---- 31 September, and days like it ----------------------------------

     A date that does not exist arrives as a perfectly ordinary string.
     new Date('2026-09-31T12:00:00') is an Invalid Date, so this used to
     return '' and the sheet printed a blank weekday beside a real-looking
     date - the quietest possible failure, and one that reads as a cosmetic
     gap rather than as data that cannot be true.

     THIS IS A DETECTOR. It says so, loudly, in the console and on the page,
     and it changes nothing. Correcting 31 Sep to 1 Oct would be inventing a
     day somebody may or may not have worked, and the reason the string is
     wrong is upstream of here. Finding that is the point. */
  var DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  function realDay(v) {
    var m = DAY_RE.exec(s(v));
    if (!m) return false;
    var y = +m[1], mo = +m[2], dd = +m[3];
    var d = new Date(Date.UTC(y, mo - 1, dd));
    return d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === dd;
  }
  /* one warning per distinct value: these run inside a .map over a month and
     an unthrottled warn would bury the first one under thirty copies */
  var SEEN_BAD = {};
  function flagDay(v, where) {
    var k = s(v) + '|' + s(where);
    if (SEEN_BAD[k]) return;
    SEEN_BAD[k] = 1;
    try {
      console.warn('[attendance] impossible date ' + JSON.stringify(v) +
        (where ? ' on ' + where : '') + ' - that day does not exist. ' +
        'Not corrected; the value is wrong where it was written.');
    } catch (e) {}
  }
  /* The marker is a character, not a span: weekdayOf feeds spreadsheet cells
     and plain-text labels as well as HTML, and markup in a .csv is a second
     bug on top of the first. */
  var BAD_MARK = '⚠';
  function nameOf(p) {
    if (!p) return '';
    return s(p.name || p.staff || p.id || p);
  }
  function weekdayOf(date, where) {
    /* no date at all is not a wrong date: a blank cell stays blank, the way
       it did before there was a detector here */
    if (!s(date)) return '';
    if (!realDay(date)) { flagDay(date, where); return BAD_MARK; }
    var d = new Date(s(date) + 'T12:00:00');
    if (isNaN(d.getTime())) { flagDay(date, where); return BAD_MARK; }
    return d.toLocaleDateString(undefined, { weekday: 'short' });
  }

  /* One cell of a month grid. Short because there are thirty-one of them
     across, and a dot rather than a second letter for the day somebody was
     photographed arriving and never photographed leaving - the hours for that
     day are not a number, and the grid should say so quietly. */
  function dayCode(row) {
    if (!row) return '';
    if (row.present) return (row.late ? 'L' : 'P') + (row.closed ? '' : '·');
    if (row.nightOnly) return 'N';
    return row.leave ? 'LV' : 'A';
  }

  function monthSheets(people, records, leave, ym, lateMins, today, holidays) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var filed = daysWithRecords(records);
    return monthDays(ym, today).map(function (d) {
      var hol = holidayOn(d, holidays);
      var blank = !filed[d];
      return { date: d, noData: blank, holiday: hol ? (hol.name || 'Holiday') : '',
        holidayKind: hol ? (hol.kind || '') : '',
        sheet: buildSheet(people, records, d, la, leave, { holiday: hol, noData: blank }) };
    });
  }

  /* The team, a month across: a person a row, a day a column, and the counts
     somebody would otherwise reach for a calculator to get. */
  /* ------------------------------------------------------ a stretch of days

     A month is one kind of question and a week is another, and the office asks
     both. Rather than a second copy of the counting for every shape, the range
     is the general case and the month is a range that happens to start on the
     first. */

  /* The week a date falls in, Monday to Sunday - the week the crews work to,
     not the American week that starts on Sunday. */
  function weekOf(date) {
    var d = new Date(String(date) + 'T12:00:00');
    if (isNaN(d)) return null;
    var back = (d.getDay() + 6) % 7;            // Monday is 0
    var from = new Date(d); from.setDate(d.getDate() - back);
    var to = new Date(from); to.setDate(from.getDate() + 6);
    return { from: dstr(from), to: dstr(to) };
  }

  function rangeLabel(from, to) {
    if (from === to) return weekdayOf(from, 'range label') + ' ' + from;
    return from + ' to ' + to;
  }

  function rangeSheets(people, records, leave, from, to, lateMins, today, holidays) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var filed = daysWithRecords(records);
    var now = today || dstr(new Date());
    return dayRange(from, to).map(function (d) {
      var hol = holidayOn(d, holidays);
      var blank = !filed[d];
      var dt = new Date(d + 'T12:00:00');
      return { date: d, noData: blank, fut: d > now,
        sun: dt.getDay() === 0, sat: dt.getDay() === 6,
        holiday: hol ? (hol.name || 'Holiday') : '',
        holidayKind: hol ? (hol.kind || '') : '',
        sheet: buildSheet(people, records, d, la, leave, { holiday: hol, noData: blank }) };
    });
  }

  /* One row per person, one column per day. Days that are not a statement
     about anybody - nothing filed, a Sunday, a holiday, a day not yet reached
     - are counted in their own buckets and never as an absence. */
  function tallyInto(t, row, day) {
    if (!row || day.fut) return '';
    /* a night worked is counted whatever the day was */
    if (row.night && row.night.worked) { t.nights++; if (row.night.mins) t.nightMins += row.night.mins; }
    if (row.present) { t.present++; if (row.late) t.late++;
      /* counted is the DENOMINATOR OF THE HOURS, and nothing else. A day
         clocked in and never out is present and contributes no hours, so
         present would be the wrong number to put beside a total.

         Minutes are what accumulate. Adding the printed strings back up
         would round every day to a fraction and then total the rounding. */
      if (row.hours !== '—') { t.mins += (row.mins || 0); t.counted++; }
      return dayCode(row); }
    if (row.nightOnly) { t.present++; return 'N'; }
    if (row.noData) { t.nodata++; return ''; }
    if (row.dayoff) { t.dayoff++; return 'OFF'; }
    if (row.leave)  { t.leave++;  return dayCode(row); }
    if (day.holiday){ t.holiday++; return 'H'; }
    if (day.sun)    { t.off++;    return ''; }
    t.absent++; return dayCode(row);
  }
  /* WHAT THE HOURS BESIDE IT WERE ADDED UP FROM.

     This cell sits next to the hours total, so it is read as the number of
     days that made it. It used to be the length of the range: fifteen
     calendar days against 139.42 hours, which reads as a 9.29-hour day when
     the thirteen days worked make it 10.72. The two Sundays in between are
     days off, not days with something missing.

     Both numbers are kept, because the span is worth seeing and because
     "13 of 15" cannot be misread as either one on its own. They collapse
     to one number when nothing was skipped. */
  function dayLabel(counted, span) {
    var c = counted || 0;
    if (c === span) return span + (span === 1 ? ' day' : ' days');
    return c + ' of ' + span + ' days';
  }
  function blankTally() {
    return { present: 0, late: 0, leave: 0, absent: 0, holiday: 0, off: 0, nodata: 0, dayoff: 0, nights: 0, nightMins: 0,
             mins: 0, counted: 0 };
  }

  function rangeTeamRows(people, records, leave, from, to, lateMins, today, holidays, title) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var days = rangeSheets(people, records, leave, from, to, la, today, holidays);
    var head = ['Staff', 'Role']
      .concat(days.map(function (d) {
        return weekdayOf(d.date, 'team sheet ' + from + '..' + to).slice(0, 2) +
               ' ' + parseInt(d.date.slice(8), 10); }))
      .concat(['Present', 'Late', 'On leave', 'Absent', 'Holiday', 'Hours']);
    var rows = (people || []).map(function (p) {
      var t = blankTally();
      var cells = days.map(function (d) {
        var r = null;
        d.sheet.forEach(function (x) { if (x.id === p.id) r = x; });
        return tallyInto(t, r, d);
      });
      return [p.name, p.role || ''].concat(cells)
        .concat([t.present, t.late, t.leave, t.absent, t.holiday,
                 dur(t.mins)]);
    });
    var filed = days.filter(function (d) { return !d.noData && !d.fut; }).length;
    return {
      title: title || ('Daily attendance – the team – ' + rangeLabel(from, to)),
      note: 'P present · L late · LV on leave · A absent · H holiday · a dot means no ' +
            'clock-out was photographed, so that day has no hours. Late is any clock-in ' +
            'after ' + hm(la) + '. ' + filed + ' of ' + days.length +
            ' days have anything filed; the rest are blank rather than absent.',
      head: head, rows: rows, days: days.length
    };
  }

  /* THE TEAM, A DAY AT A TIME, FOR THE PICTURE.

     The team picture is a grid of status chips and then, under it, each day
     with everybody's clock-in, clock-out, hours, status and what they did.
     rangeTeamRows gives the grid's codes but not the times, so this returns
     the same days with every person's row kept whole. A day not yet reached
     or with nothing filed by anybody is marked so the picture can leave it
     out of the list below the grid. */
  /* THE NIGHT PAIR AND THE NIGHT'S OWN NOTE, in front of whatever the note
     already says. The Note column is one cell in the spreadsheet and one
     wrapped block in the picture, so the night cannot have a column of its
     own here the way it has a line of its own on the sheet - the two notes
     share the cell and the punctuation has to say which is which. The
     night's words are tied to its times with a colon, so they read as part
     of the night; the day's note follows after the separator, where it has
     always been. (093) */
  function nightNote(r, rest) {
    var n = r && r.night;
    if (!n || (!n.in && !n.marked)) return rest || '';
    var w = 'Night ' + (n.in || '—') + '\u2013' + (n.out || '—') + (n.mins ? ' (' + n.hours + ')' : '');
    if (n.note) w += ': ' + n.note;
    return rest ? w + ' \u00b7 ' + rest : w;
  }
  function rangeTeamDays(people, records, leave, from, to, lateMins, today, holidays) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var days = rangeSheets(people, records, leave, from, to, la, today, holidays);
    var tallies = {};
    (people || []).forEach(function (p) { tallies[p.id] = blankTally(); });
    var out = days.map(function (d) {
      var rows = (people || []).map(function (p) {
        var r = null;
        d.sheet.forEach(function (x) { if (x.id === p.id) r = x; });
        var code = tallyInto(tallies[p.id], r, d);
        return { id: p.id, name: p.name, code: code,
                 in: r ? r.in : '—', out: r ? r.out : '—', hours: r ? r.hours : '—',
                 status: d.fut ? 'Not yet' : (r ? r.status : ''),
                 late: !!(r && r.late), dayoff: !!(r && r.dayoff), night: r ? r.night : null,
                 note: d.holiday || (r ? r.note : '') };
      });
      return { date: d.date, wd: weekdayOf(d.date, 'team days ' + from + '..' + to),
               sun: d.sun, fut: d.fut, noData: d.noData, holiday: d.holiday, rows: rows };
    });
    return { days: out, tallies: tallies };
  }

  function rangePersonRows(person, records, leave, from, to, lateMins, today, holidays, title) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var days = rangeSheets([person], records, leave, from, to, la, today, holidays);
    var t = blankTally();
    var rows = days.map(function (d) {
      var r = d.sheet[0] || null;
      tallyInto(t, r, d);
      return [d.date, weekdayOf(d.date, nameOf(person)), r ? r.in : '—', r ? r.inGeo : '—',
              r ? r.out : '—', r ? r.outGeo : '—', r ? r.hours : '—',
              d.fut ? 'Not yet' : (r ? r.status : ''),
              nightNote(r, d.holiday || (r ? r.note : ''))];
    });
    rows.push(['', '', '', '', '', '', '', '', '']);
    rows.push(['Total', dayLabel(t.counted, days.length), '', '', '', '',
               dur(t.mins),
               t.present + ' present · ' + t.late + ' late · ' + t.leave +
               ' on leave · ' + t.absent + ' absent',
               (t.nights ? t.nights + ' night' + (t.nights === 1 ? '' : 's') + (t.nightMins ? ' (' + dur(t.nightMins) + ')' : '') + ' · ' : '') + (t.dayoff ? t.dayoff + ' day off · ' : '') + t.holiday + ' holiday · ' + t.nodata + ' with nothing filed']);
    return {
      title: title || ('Daily attendance – ' + s(person && person.name) + ' – ' + rangeLabel(from, to)),
      note: (person && person.role ? person.role + ' · ' : '') +
            'Late is any clock-in after ' + hm(la) + '. Hours are h:mm, counted only where both ' +
            'a clock-in and a clock-out were photographed. Days with nothing filed by ' +
            'anybody are left blank rather than counted as an absence.',
      head: ['Date', 'Day', 'Clock in', 'In location', 'Clock out', 'Out location',
             'Hours', 'Status', 'Note'],
      rows: rows, totals: t
    };
  }

  function monthTeamRows(people, records, leave, ym, lateMins, today) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var days = monthSheets(people, records, leave, ym, la, today);
    var head = ['Staff', 'Role']
      .concat(days.map(function (d) { return String(parseInt(d.date.slice(8), 10)); }))
      .concat(['Present', 'Late', 'On leave', 'Absent', 'Hours']);
    var rows = (people || []).map(function (p) {
      var t = { present: 0, late: 0, leave: 0, absent: 0, mins: 0 };
      var cells = days.map(function (d) {
        var r = null;
        d.sheet.forEach(function (x) { if (x.id === p.id) r = x; });
        if (!r) return '';
        if (r.present || r.nightOnly) { t.present++; if (r.late) t.late++; }
        else if (r.leave) t.leave++;
        else t.absent++;
        if (r.hours !== '—') t.mins += (r.mins || 0);
        return dayCode(r);
      });
      return [p.name, p.role || ''].concat(cells)
        .concat([t.present, t.late, t.leave, t.absent, dur(t.mins)]);
    });
    return {
      title: 'Daily attendance – the team – ' + monthLabel(ym),
      note: 'P present · L late · LV on leave · A absent · a dot means no clock-out was ' +
            'photographed, so that day has no hours. Late is any clock-in after ' + hm(la) + '.',
      head: head, rows: rows, days: days.length
    };
  }

  /* One person, a month down: the shape somebody reads when they are being
     asked about their own month, or when a day of it is being disputed. */
  function monthPersonRows(person, records, leave, ym, lateMins, today) {
    var la = lateMins == null ? lateAfter() : lateMins;
    var days = monthSheets([person], records, leave, ym, la, today);
    var t = { present: 0, late: 0, leave: 0, absent: 0, mins: 0 };
    var rows = days.map(function (d) {
      var r = d.sheet[0] || null;
      if (r) {
        if (r.present || r.nightOnly) { t.present++; if (r.late) t.late++; }
        else if (r.leave) t.leave++;
        else t.absent++;
        if (r.hours !== '—') t.mins += (r.mins || 0);
      }
      return [d.date, weekdayOf(d.date, nameOf(person)), r ? r.in : '—', r ? r.inGeo : '—',
              r ? r.out : '—', r ? r.outGeo : '—', r ? r.hours : '—',
              r ? r.status : '', r ? r.note : ''];
    });
    rows.push(['', '', '', '', '', '', '', '', '']);
    rows.push(['Total', dayLabel(t.counted, days.length), '', '', '', '',
               dur(t.mins),
               t.present + ' present · ' + t.late + ' late · ' + t.leave +
               ' on leave · ' + t.absent + ' absent', '']);
    return {
      title: 'Daily attendance – ' + s(person && person.name) + ' – ' + monthLabel(ym),
      note: (person && person.role ? person.role + ' · ' : '') +
            'Late is any clock-in after ' + hm(la) + '. Hours are h:mm, counted only where both ' +
            'a clock-in and a clock-out were photographed.',
      head: ['Date', 'Day', 'Clock in', 'In location', 'Clock out', 'Out location',
             'Hours', 'Status', 'Note'],
      rows: rows, totals: t
    };
  }

  /* ------------------------------------------------------- leave, in advance

     Leave marked from the sheet is leave noticed after the fact. Somebody who
     says on Friday that they will be away on Wednesday should be able to be
     written down on Friday, which means a person, a date, and usually a date
     to as well. The days are spelled out one by one rather than kept as a
     range, because every other thing here is answered a day at a time. */
  function nextDay(date) {
    var d = new Date(s(date) + 'T12:00:00');
    if (isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + 1);
    return dstr(d);
  }
  function dayRange(from, to) {
    var a = s(from), b = s(to) || a;
    if (!a) return [];
    if (b < a) { var t = a; a = b; b = t; }
    var out = [], d = a, guard = 0;
    while (d && d <= b && guard++ < 400) { out.push(d); d = nextDay(d); }
    return out;
  }

  /* Six chips saying Nimal is off on six consecutive days is a worse way of
     saying one thing. Consecutive days for one person become one run. */
  function groupLeave(marks) {
    var by = {};
    (marks || []).forEach(function (m) {
      if (!m || !m.person || !m.day) return;
      (by[m.person] = by[m.person] || []).push(m);
    });
    var out = [];
    Object.keys(by).forEach(function (pid) {
      var ds = by[pid].slice().sort(function (a, b) {
        return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
      });
      var run = null;
      ds.forEach(function (m) {
        if (run && nextDay(run.to) === m.day) { run.to = m.day; run.days.push(m.day); }
        else {
          run = { person: pid, from: m.day, to: m.day, note: m.note || '', days: [m.day] };
          out.push(run);
        }
      });
    });
    return out.sort(function (a, b) {
      return a.from < b.from ? -1 : a.from > b.from ? 1 : String(a.person).localeCompare(String(b.person));
    });
  }

  /* A person's name is what everything else hangs off, so it has to be there;
     a role is a convenience and may be blank. */
  function cleanPerson(p) {
    var name = s(p && p.name);
    if (!name) return null;
    return { id: s(p.id) || ('P' + Date.now() + Math.random().toString(36).slice(2, 6)),
             name: name, role: s(p && p.role), sort: Number(p && p.sort) || 0 };
  }
  /* ---- a photograph's place, by name ----

     A record carries 'lat, lng' and nothing else. A name for that spot is a
     separate fact, kept in attend_sites, so this measures rather than guesses:
     the nearest site inside its own radius wins, and when nothing is near
     enough the answer is no name at all. Somebody clocking in from a site
     nobody has written down should see coordinates, not the wrong village.

     Equirectangular rather than haversine - at a few hundred metres the
     difference is centimetres, and this runs once per row on screen. */
  function parseGeo(g) {
    var m = String(g || '').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
    return m ? { lat: parseFloat(m[1]), lng: parseFloat(m[2]) } : null;
  }
  function metresBetween(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var x = (b.lng - a.lng) * rad * Math.cos((a.lat + b.lat) / 2 * rad);
    var y = (b.lat - a.lat) * rad;
    return Math.sqrt(x * x + y * y) * R;
  }
  function placeOf(geo, sites) {
    var p = parseGeo(geo);
    if (!p || !sites || !sites.length) return '';
    var best = null, bestD = Infinity;
    sites.forEach(function (s) {
      if (s.lat == null || s.lng == null) return;
      var d = metresBetween(p, { lat: s.lat, lng: s.lng });
      if (d < bestD) { bestD = d; best = s; }
    });
    return best && bestD <= (best.radius_m || 400) ? best.name : '';
  }

  /* WHICH OF THE THREE SOMEBODY IS IN.

     Office, Field and Warehouse are not something this tool has to work
     out - attend_people.crew already holds exactly those three on every
     active person, and the Team tab is where they are set. Role stays what
     it was: Site Engineer, Rigger, Accountant. One says where somebody
     works, the other says what they do, and the grids were grouping by
     the wrong one - twelve headings of one or two people each, when the
     question being asked of a month grid is which part of the company.

     Anybody with no crew set falls into Unassigned rather than being
     dropped or quietly counted as Office: an empty field is a thing to
     fix in the Team tab, and it has to be visible to get fixed. */
  function crewOfPerson(p) {
    var c = p && p.crew ? String(p.crew).trim() : '';
    return c || 'Unassigned';
  }

  /* The three in a fixed order, with anything unexpected after them and
     Unassigned last. Alphabetical would put Field before Office, which is
     not how anybody says it, and would float a typo into the middle. */
  var CREW_ORDER = ['Office', 'Field', 'Warehouse'];
  function crewRank(name) {
    var i = CREW_ORDER.indexOf(name);
    if (i > -1) return i;
    return name === 'Unassigned' ? 99 : 50;
  }
  function byCrewThenName(a, b) {
    var ca = crewOfPerson(a), cb = crewOfPerson(b);
    return (crewRank(ca) - crewRank(cb)) ||
           String(ca).localeCompare(String(cb)) ||
           String(a && a.name).localeCompare(String(b && b.name), undefined, { sensitivity: 'base' });
  }

  /* [{ crew, people }], in that order, for a grid or a set of chips. */
  function groupByCrew(people) {
    var seen = {}, out = [];
    (people || []).slice().sort(byCrewThenName).forEach(function (p) {
      var c = crewOfPerson(p);
      if (!seen[c]) { seen[c] = { crew: c, people: [] }; out.push(seen[c]); }
      seen[c].people.push(p);
    });
    return out;
  }

  /* THE ROSTER IS A TO Z, EVERYWHERE IT IS SHOWN.

     This used to lead with the sort field, which sounds like an order
     somebody chose. Nothing in the tool sets it: it is written once when
     a person is added, as the roster length plus one, and there is no way
     to change it afterwards. So it was the order people happened to be
     entered in, which on the live roster runs 18, 19, 401, 402, 403, 406 -
     invisible to anybody reading the list, and the clock-in sheet is read
     by looking for a name.

     Name first now. sort is kept as the tie-break so two people with the
     same name hold a stable position rather than swapping between paints,
     and id settles it if even that matches. The column is left in place
     and still written on insert; it is simply no longer what orders
     anything. Whether to drop it is a separate question. */
  function sortPeople(people) {
    return (people || []).slice().sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }) ||
             ((a.sort || 0) - (b.sort || 0)) ||
             String(a.id).localeCompare(String(b.id));
    });
  }

  return {
    pad: pad, dstr: dstr, hm: hm, minsOf: minsOf, fmt: fmt,
    lateAfter: lateAfter, refFor: refFor, ofDay: ofDay,
    buildSheet: buildSheet, groupSheet: groupSheet, stats: stats, dateOpts: dateOpts,
    deviceState: deviceState, hoursBetween: hoursBetween, clearPlan: clearPlan,
    dayLabel: dayLabel, dur: dur,
    toggleMember: toggleMember, exportRows: exportRows,
    monthDays: monthDays, monthEnd: monthEnd, monthStart: monthStart,
    monthLabel: monthLabel, weekdayOf: weekdayOf, realDay: realDay, BAD_DAY: BAD_MARK,
    nextDay: nextDay, dayRange: dayRange, groupLeave: groupLeave,
    dayCode: dayCode, monthSheets: monthSheets,
    parseGeo: parseGeo, metresBetween: metresBetween, placeOf: placeOf,
    daysWithRecords: daysWithRecords, holidayOn: holidayOn,
    weekOf: weekOf, rangeLabel: rangeLabel, rangeSheets: rangeSheets,
    rangeTeamRows: rangeTeamRows, rangePersonRows: rangePersonRows, rangeTeamDays: rangeTeamDays, isNight: isNight, nightNote: nightNote,
    monthTeamRows: monthTeamRows, monthPersonRows: monthPersonRows,
    cleanPerson: cleanPerson, sortPeople: sortPeople,
    crewOfPerson: crewOfPerson, crewRank: crewRank,
    byCrewThenName: byCrewThenName, groupByCrew: groupByCrew
  };
}));
