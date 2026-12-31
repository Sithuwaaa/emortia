/* attendance.test.js - what the day adds up to.

     node tools/attendance/attendance.test.js

   Invented names and invented coordinates. The real roster and the real
   photographs live in Supabase; this repository is public.
*/

const A = require('./attendance.js');

let pass = 0, fail = 0;
const show = v => typeof v === 'object' ? JSON.stringify(v) : String(v);
function is(label, got, want){
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + label.padEnd(52) + show(got) + (ok ? '' : '   want ' + show(want)));
}

/* A fixed day, built from local times so the test reads the way the sheet
   does. Month is zero-based in the Date constructor; 4 is May. */
const at = (h, m) => new Date(2026, 4, 12, h, m, 0).getTime();
const DAY = '2026-05-12';

const PEOPLE = [
  { id:'p1', name:'Nimal', role:'Rigger',  sort:1 },
  { id:'p2', name:'Kasun', role:'Driver',  sort:2 },
  { id:'p3', name:'Ajith', role:'Rigger',  sort:3 },
  { id:'p4', name:'Sunil', role:'Helper',  sort:4 }
];

const RECS = [
  { id:'u1', date:DAY, kind:'in',  ts:at(8,25), geo:'6.9271, 79.8612', members:['p1','p2'] },
  { id:'u2', date:DAY, kind:'in',  ts:at(9,10), geo:'6.9271, 79.8612', members:['p3'] },
  { id:'u3', date:DAY, kind:'out', ts:at(17,5), geo:'6.9280, 79.8600', members:['p1','p3'] }
];

/* Chosen to sit either side of the invented clock-ins below, not to mirror the
   tool's own setting - the page passes its real shift (09:00, 15 minutes'
   grace) into the same function. */
const LATE = A.lateAfter('08:30', 15);            // 08:45

console.log('\nthe clock');
{
  is('minutes into the day',        A.minsOf(at(8,25)), 505);
  is('and back out as a time',      A.hm(505), '08:25');
  is('a timestamp reads as a time', A.fmt(at(17,5)), '17:05');
  is('and nothing reads as a dash', A.fmt(null), '—');
  is('late is the start plus grace', A.hm(LATE), '08:45');
  /* the fallback agrees with the tool's own cutoff, so a caller that
     forgets to pass one does not invent a second rule */
  is('a missing setting still answers', A.hm(A.lateAfter()), '09:15');
  is('and so does a broken one',    A.hm(A.lateAfter('nonsense', 'x')), '09:15');
  is('the real cutoff is 09:15',    A.hm(A.lateAfter('09:00', 15)), '09:15');
}

console.log('\nthe day the sheet is built from');
{
  is('only that date counts',       A.ofDay(RECS.concat([{date:'2026-05-11',kind:'in',ts:1,members:[]}]), DAY).length, 3);
  is('a reference is quotable',     A.refFor(DAY, 1747000001234), 'A20260512-1234');
}

console.log('\nthe sheet');
{
  const sheet = A.buildSheet(PEOPLE, RECS, DAY, LATE);
  is('one row per person on the roster, present or not', sheet.length, 4);

  const nimal = sheet.find(r => r.id === 'p1');
  is('in at the photo he is in',    nimal.in, '08:25');
  is('out at the photo he is in',   nimal.out, '17:05');
  is('before the grace runs out is on time', nimal.status, 'On time');
  is('the hours are the difference', nimal.hours, '8:40');
  is('and the location came off the photo', nimal.inGeo, '6.9271, 79.8612');

  const ajith = sheet.find(r => r.id === 'p3');
  is('after it is late',            [ajith.in, ajith.status, ajith.late], ['09:10','Late',true]);

  /* clocked in, no photo out: the day is not closed and the hours are not a
     number yet - half a day is not a duration */
  const kasun = sheet.find(r => r.id === 'p2');
  is('in but not out says so',      kasun.status, 'On time · in');
  is('and has no hours',            [kasun.out, kasun.hours, kasun.closed], ['—','—',false]);

  /* the useful half of an attendance sheet is who did not come */
  const sunil = sheet.find(r => r.id === 'p4');
  is('a name in no photo is absent', [sunil.status, sunil.present, sunil.in], ['Absent', false, '—']);
}

console.log('\nthe photograph reaches the row, per end of the shift');
{
  /* WHY THIS IS HERE. The crew phone captures a picture, the RPC stores it,
     the Inbox logs it - and until now the row the office reads dropped it,
     so it was shown nowhere. Each end of the shift carries its own: one
     field would have had to choose an end, and the other would have looked
     like a stamp nobody photographed.

     Tiny data URIs, invented here. A real one is about 35,000 characters. */
  const IN_PIC = 'data:image/jpeg;base64,aW4=';
  const OUT_PIC = 'data:image/jpeg;base64,b3V0';
  const shot = [
    { id:'s1', date:DAY, kind:'in',  ts:at(8,2),  geo:'', members:['p1'], photo: IN_PIC },
    { id:'s2', date:DAY, kind:'out', ts:at(17,0), geo:'', members:['p1'], photo: OUT_PIC },
    /* p2 clocked both ends with no picture either time */
    { id:'s3', date:DAY, kind:'in',  ts:at(8,3),  geo:'', members:['p2'] },
    { id:'s4', date:DAY, kind:'out', ts:at(17,1), geo:'', members:['p2'], photo: '' }
  ];
  const sheet = A.buildSheet(PEOPLE, shot, DAY, LATE);
  const p1 = sheet.find(r => r.id === 'p1');
  const p2 = sheet.find(r => r.id === 'p2');

  is('the clock-in picture is flagged on the row', p1.inHasPhoto, true);
  is('the clock-out picture is its own flag',      p1.outHasPhoto, true);
  is('and neither is the image itself',            [p1.inPhoto, p1.outPhoto], [undefined, undefined]);

  /* THE ABSENCE HAS TO BE AN ABSENCE. Most stamps carry no picture, so a
     fallback here would put a face on a row the camera never saw. */
  is('a stamp with no picture says so',            p2.inHasPhoto, false);
  is('an empty string is not a picture',           p2.outHasPhoto, false);
  is('and nothing borrows the profile photo',
     [p2.inHasPhoto, p2.outHasPhoto].some(v => v === true), false);

  /* A person who never clocked in has no end to hang one on. */
  const p3 = sheet.find(r => r.id === 'p3');
  is('an absent person has neither',               [p3.inHasPhoto, p3.outHasPhoto], [false, false]);
}

console.log('\ntwo photos at the start of one shift');
{
  const twice = RECS.concat([
    { id:'u4', date:DAY, kind:'in', ts:at(8,10), geo:'x', members:['p1'] }
  ]);
  const nimal = A.buildSheet(PEOPLE, twice, DAY, LATE).find(r => r.id === 'p1');
  /* being in either photo is being there, and the earliest is when he arrived */
  is('the earliest clock-in wins',  nimal.in, '08:10');

  const twiceOut = RECS.concat([
    { id:'u5', date:DAY, kind:'out', ts:at(18,30), geo:'x', members:['p1'] }
  ]);
  const late = A.buildSheet(PEOPLE, twiceOut, DAY, LATE).find(r => r.id === 'p1');
  is('and the latest clock-out',    late.out, '18:30');
}

console.log('\nwhat the four tiles say');
{
  const sheet = A.buildSheet(PEOPLE, RECS, DAY, LATE);
  const st = A.stats(sheet, A.ofDay(RECS, DAY));
  is('photos, names ticked, present, late',
     [st.photos, st.named, st.present + '/' + st.roster, st.late],
     [3, 5, '3/4', 1]);
}

console.log('\nticking a face on and off');
{
  const rec = RECS[0];
  const on = A.toggleMember(rec, 'p4');
  is('a name goes on',              on.members, ['p1','p2','p4']);
  const off = A.toggleMember(on, 'p2');
  is('and comes off again',         off.members, ['p1','p4']);
  /* the record handed in is not touched, so a save that fails leaves the
     screen showing what is actually stored */
  is('the original is left alone',  rec.members, ['p1','p2']);
}

console.log('\nthe device, and the day it remembers');
{
  const now = at(12,0);
  is('nothing filed yet',           A.deviceState(null, now).next, 'in');
  is('clocked in, out is next',     A.deviceState({in:at(8,0), expires:now+1}, now).next, 'out');
  is('both filed, the day is done', A.deviceState({in:at(8,0), out:at(17,0), expires:now+1}, now).done, true);
  /* a phone left on a shelf is ready for tomorrow, not stuck on yesterday */
  is('an expired day is a fresh one', A.deviceState({in:at(8,0), out:at(17,0), expires:now-1}, now),
     {in:null, out:null, next:'in', done:false});
  is('the hours it shows',          A.hoursBetween(at(8,0), at(17,0)), '9:00');
  is('and none until both ends',    A.hoursBetween(at(8,0), null), '');
}

console.log('\nthe roster');
{
  is('a name is required',          A.cleanPerson({ name:'', role:'Rigger' }), null);
  const p = A.cleanPerson({ name:'  Nimal  ', role:' Rigger ' });
  is('and is trimmed',              [p.name, p.role], ['Nimal','Rigger']);
  is('an id is minted if there is none', p.id.length > 3, true);
  is('a role may be blank',         A.cleanPerson({ name:'Kasun' }).role, '');
  /* THE NAME COMES FIRST NOW, not the sort field.

     sort is written once, when a person is added, as the roster length
     plus one, and nothing in the tool can change it afterwards - so it
     was never an arrangement anybody made, only the order people were
     entered in. On the live roster that runs 18, 19, 401, 402, which is
     no order at all to somebody looking for a name on the clock-in
     sheet. This used to assert sort won; it asserts the name does. */
  is('the name comes first',
     A.sortPeople([{name:'Zoe',sort:2},{name:'Ann',sort:2},{name:'Bob',sort:1}]).map(x=>x.name),
     ['Ann','Bob','Zoe']);
  is('and the entry order no longer shows through',
     A.sortPeople([{name:'Zara',sort:1},{name:'Ama',sort:99}]).map(x=>x.name),
     ['Ama','Zara']);
  is('case does not split the alphabet',
     A.sortPeople([{name:'bravo'},{name:'Alpha'},{name:'Charlie'}]).map(x=>x.name),
     ['Alpha','bravo','Charlie']);

  /* TWO PEOPLE WITH THE SAME NAME MUST NOT SWAP BETWEEN PAINTS. sort
     breaks the tie, and the id breaks that - so the pair holds one
     position instead of trading places every render. */
  is('a repeated name falls back to sort',
     A.sortPeople([{name:'Nimal',sort:7,id:'b'},{name:'Nimal',sort:3,id:'a'}]).map(x=>x.sort),
     [3, 7]);
  is('and to the id when even that matches',
     A.sortPeople([{name:'Nimal',sort:3,id:'b'},{name:'Nimal',sort:3,id:'a'}]).map(x=>x.id),
     ['a', 'b']);
  is('sorting does not disturb the roster it was given', (() => {
     const given = [{name:'Zoe',sort:1},{name:'Ann',sort:2}];
     A.sortPeople(given); return given.map(x => x.name); })(), ['Zoe','Ann']);
}

console.log('\nsomebody on leave');
{
  const LEAVE = [{ day: DAY, person: 'p4', label: 'Leave', note: 'Told me on Friday' }];
  const sheet = A.buildSheet(PEOPLE, RECS, DAY, LATE, LEAVE);
  const sunil = sheet.find(r => r.id === 'p4');
  /* not the same fact as not turning up, and a sheet that calls both Absent is
     wrong about somebody who asked in advance */
  is('a marked day is leave, not absent', [sunil.status, sunil.leave, sunil.present], ['Leave', true, false]);
  is('and the note comes with it',        sunil.note, 'Told me on Friday');
  is('nobody else is touched',            sheet.find(r => r.id === 'p1').status, 'On time');

  /* marked on leave and came in anyway: the photograph is the fact */
  const CAME = [{ day: DAY, person: 'p3', label: 'Leave' }];
  const ajith = A.buildSheet(PEOPLE, RECS, DAY, LATE, CAME).find(r => r.id === 'p3');
  is('a photo outranks the mark',         [ajith.status, ajith.leave], ['Late', false]);

  /* a mark for another day is not this day's business */
  const OTHER = [{ day: '2026-05-11', person: 'p4', label: 'Leave' }];
  is('yesterday\'s leave is not today\'s',
     A.buildSheet(PEOPLE, RECS, DAY, LATE, OTHER).find(r => r.id === 'p4').status, 'Absent');

  const st = A.stats(sheet, A.ofDay(RECS, DAY));
  is('leave is counted apart from absent', [st.present, st.leave, st.absent], [3, 1, 0]);
  const none = A.stats(A.buildSheet(PEOPLE, RECS, DAY, LATE), A.ofDay(RECS, DAY));
  is('and with no marks it is all absent', [none.leave, none.absent], [0, 1]);

  const x = A.exportRows(sheet, DAY, LATE);
  is('the export note says both',         /1 on leave · 0 absent/.test(x.note), true);
}

console.log('\nthe dates on offer');
{
  const opts = A.dateOpts(DAY, 4);
  is('newest first, ten days back',  opts.map(o => o.value),
     ['2026-05-12','2026-05-11','2026-05-10','2026-05-09']);
  is('and today says so',            /^Today · /.test(opts[0].label), true);
}

console.log('\nwhat the export writes');
{
  const sheet = A.buildSheet(PEOPLE, RECS, DAY, LATE);
  const x = A.exportRows(sheet, DAY, LATE);
  is('a heading row',               x.head.length, 8);
  is('and one row per person',      x.rows.length, 4);
  is('the absent one is in it too', x.rows[3][0], 'Sunil');
  is('the note counts the day',     /3 of 4 present · 1 late/.test(x.note), true);
  is('and says where late begins',  /after 08:45/.test(x.note), true);
}

console.log('\na month of it');
{
  is('every day of May',          A.monthDays('2026-05').length, 31);
  is('and February is short',     A.monthDays('2026-02').length, 28);
  is('a month still running stops at today',
     A.monthDays('2026-05', '2026-05-12').slice(-1), ['2026-05-12']);
  is('a month already over does not',
     A.monthDays('2026-04', '2026-05-12').length, 30);
  is('nonsense is no month',      A.monthDays('bad'), []);

  const sheet = A.buildSheet(PEOPLE, RECS, DAY, LATE);
  const by = id => sheet.filter(r => r.id === id)[0];
  is('on time and closed is P',   A.dayCode(by('p1')), 'P');
  is('late and closed is L',      A.dayCode(by('p3')), 'L');
  is('in but not out is dotted',  A.dayCode(by('p2')), 'P·');
  is('nobody is A',               A.dayCode(by('p4')), 'A');
  is('on leave is LV',
     A.dayCode(A.buildSheet(PEOPLE, RECS, DAY, LATE,
       [{ day:DAY, person:'p4', label:'Leave', note:'' }]).filter(r => r.id === 'p4')[0]), 'LV');
}

console.log('\nthe team, a month across');
{
  const leave = [{ day:DAY, person:'p4', label:'Leave', note:'Told me on Friday' }];
  const x = A.monthTeamRows(PEOPLE, RECS, leave, '2026-05', LATE, '2026-05-12');
  is('a column per day so far, plus both ends', x.head.length, 2 + 12 + 5);
  is('the first day column is 1',   x.head[2], '1');
  is('and the last is the 12th',    x.head[13], '12');
  is('a row per person',            x.rows.length, 4);
  /* the 12th is the 12th column of days: 2 name columns + 11 earlier days */
  is('Nimal was there that day',    x.rows[0][13], 'P');
  is('Ajith was late',              x.rows[2][13], 'L');
  is('Sunil was on leave',          x.rows[3][13], 'LV');
  is('Nimal: one day present',      x.rows[0].slice(-5), [1, 0, 0, 11, '8:40']);
  is('Sunil: one on leave, no hours', x.rows[3].slice(-5), [0, 0, 1, 11, '0:00']);
  is('Kasun has no hours, being still in', x.rows[1].slice(-1), ['0:00']);
  is('the legend explains the dot', /a dot means no clock-out/.test(x.note), true);
  is('nothing before the month leaks in',
     A.monthTeamRows(PEOPLE, RECS, [], '2026-04', LATE, '2026-05-12').rows[0][2], 'A');
}

console.log('\none person, a month down');
{
  const leave = [{ day:'2026-05-11', person:'p1', label:'Leave', note:'Wedding' }];
  const x = A.monthPersonRows(PEOPLE[0], RECS, leave, '2026-05', LATE, '2026-05-12');
  is('a row per day, a gap and a total', x.rows.length, 12 + 2);
  is('the day he worked',           x.rows[11].slice(0, 3), ['2026-05-12', A.weekdayOf('2026-05-12'), '08:25']);
  is('the day before he was off',   x.rows[10][7], 'Leave');
  is('and the note came with it',   x.rows[10][8], 'Wedding');
  is('the total is his hours',      x.rows[13][6], '8:40');
  is('and counts the month',        x.rows[13][7], '1 present · 0 late · 1 on leave · 10 absent');
  is('his name is on it',           /Nimal/.test(x.title), true);
  is('and his role',                /^Rigger · /.test(x.note), true);
}

console.log('\nwhat the office typed, and what the camera saw');
{
  /* The crews often do not send a photograph, so the office enters the time
     itself. It counts the same - a day worked is a day worked - but the sheet
     has to be able to say which of the two a row came from. */
  const typed = RECS.concat([
    { id:'m1', date:DAY, kind:'in',  ts:at(8,40), geo:'', members:['p4'], ref:'M:sithuwaaa' },
    { id:'m2', date:DAY, kind:'out', ts:at(16,40), geo:'', members:['p4'], ref:'M:sithuwaaa' }
  ]);
  const sheet = A.buildSheet(PEOPLE, typed, DAY, LATE);
  const sunil = sheet[3], nimal = sheet[0];
  is('a typed stamp counts as present',   [sunil.present, sunil.status], [true, 'On time']);
  is('and its hours add up like any other', sunil.hours, '8:00');
  is('the sheet says it was typed',       [sunil.inTyped, sunil.outTyped], [true, true]);
  is('a photographed one says it was not',[nimal.inTyped, nimal.outTyped], [false, false]);
  is('and each stamp names its record',   [sunil.inId, sunil.outId], ['m1','m2']);
  is('a row with nothing has neither',    [sheet[1].outId, sheet[1].outTyped], ['', false]);
  /* a photograph outranks a typed entry only by being earlier, not by being a
     photograph - the earliest clock-in is when they arrived either way */
  const both = A.buildSheet(PEOPLE, typed.concat([
    { id:'m3', date:DAY, kind:'in', ts:at(7,55), geo:'', members:['p1'], ref:'M:sithuwaaa' }
  ]), DAY, LATE);
  is('the earliest in wins whoever made it', [both[0].in, both[0].inTyped], ['07:55', true]);
}

console.log('\nthe sheet in groups');
{
  const roster = [
    { id:'a1', name:'Nilruk', role:'Office',     sort:101 },
    { id:'a2', name:'Sithara', role:'Office',    sort:102 },
    { id:'b1', name:'SK Suranga', role:'Supervisor', sort:201 },
    { id:'c1', name:'Athula', role:'Field',      sort:401 },
    { id:'c2', name:'Kelum', role:'Field',       sort:402 }
  ];
  const g = A.groupSheet(A.buildSheet(roster, [], DAY, LATE));
  is('one block per role, in roster order', g.map(x => x.role), ['Office','Supervisor','Field']);
  is('and everybody lands in one',          g.map(x => x.rows.length), [2,1,2]);
  is('the names keep their order',          g[0].rows.map(r => r.name), ['Nilruk','Sithara']);
  is('a blank role is not a blank heading',
     A.groupSheet([{ name:'X', role:'' }]).map(x => x.role), ['Everyone else']);
  is('nothing groups into nothing',         A.groupSheet([]), []);
}

console.log('\nwhere a month ends');
{
  /* The bug this replaces: the export asked the database for the 1st to the
     "31st" of whatever month it was, and September has no 31st - Postgres
     threw the whole query out with "date/time field value out of range". Every
     30-day month was broken and February was doubly wrong. */
  is('a 31-day month',            A.monthEnd('2026-01'), '2026-01-31');
  is('a 30-day month',            A.monthEnd('2026-09'), '2026-09-30');
  is('and the other 30s',         ['04','06','11'].map(m => A.monthEnd('2026-'+m).slice(-2)), ['30','30','30']);
  is('February, ordinarily',      A.monthEnd('2026-02'), '2026-02-28');
  is('February in a leap year',   A.monthEnd('2028-02'), '2028-02-29');
  is('and 1900 was not one',      A.monthEnd('1900-02'), '1900-02-28');
  is('nonsense gets nothing',     A.monthEnd('2026-13'), '');
  is('the start is the start',    A.monthStart('2026-09'), '2026-09-01');
  is('no month ends after its last day',
     ['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06','2026-07','2026-08',
      '2026-09','2026-10','2026-11','2026-12'].every(ym => {
        const e = A.monthEnd(ym), d = new Date(e + 'T12:00:00');
        return A.dstr(d) === e && A.monthDays(ym).slice(-1)[0] === e;
      }), true);
}

console.log('\nleave marked in advance');
{
  is('one day is one day',        A.dayRange('2026-09-09'), ['2026-09-09']);
  is('a range spans the month end',
     A.dayRange('2026-09-29', '2026-10-02'),
     ['2026-09-29','2026-09-30','2026-10-01','2026-10-02']);
  is('backwards is the same range', A.dayRange('2026-09-03','2026-09-01').length, 3);
  is('and February does not gain a day',
     A.dayRange('2026-02-27','2026-03-01'), ['2026-02-27','2026-02-28','2026-03-01']);

  const marks = [
    { day:'2026-09-02', person:'p1', note:'Wedding' },
    { day:'2026-09-03', person:'p1', note:'Wedding' },
    { day:'2026-09-04', person:'p1', note:'Wedding' },
    { day:'2026-09-08', person:'p1', note:'Sick' },
    { day:'2026-09-03', person:'p2', note:'' }
  ];
  const g = A.groupLeave(marks);
  is('consecutive days are one run',  g.length, 3);
  is('the run knows both ends',       [g[0].person, g[0].from, g[0].to], ['p1','2026-09-02','2026-09-04']);
  is('and how many days it is',       g[0].days.length, 3);
  is('the note comes with it',        g[0].note, 'Wedding');
  is('a gap starts a new run',        [g[2].from, g[2].to], ['2026-09-08','2026-09-08']);
  is('another person is another run', g[1].person, 'p2');
  is('runs come out in date order',   g.map(r => r.from),
     ['2026-09-02','2026-09-03','2026-09-08']);
  is('nothing is nothing',            A.groupLeave([]), []);
  is('and a mark with no day is skipped', A.groupLeave([{person:'p1'}]), []);
}

/* ------------------------------------------- days nobody said anything about

   The sheet used to answer "was this person absent" for every day of the
   month, including every day before the tool existed. Twenty-five people times
   a month of nothing filed is six hundred absences that never happened, on a
   screen the office reads to decide who is not turning up. A day with nothing
   filed by anybody is a gap in the record, and it has to look like one. */
{
  console.log('\n  days nobody said anything about');
  const PPL = [{ id:'p1', name:'Nilruk', role:'Office' }, { id:'p2', name:'Hashan', role:'Office' }];
  const at = (d, h, m) => new Date(2026, 8, d, h, m, 0).getTime();
  const RECS = [
    { id:'r1', date:'2026-09-08', kind:'in',  ts:at(8, 8, 55), members:['p2'], geo:'', ref:'' },
    { id:'r2', date:'2026-09-08', kind:'out', ts:at(8,17,10), members:['p2'], geo:'', ref:'' }
  ];
  is('the days with anything filed', Object.keys(A.daysWithRecords(RECS)), ['2026-09-08']);
  is('nothing filed, nothing seen',  A.daysWithRecords([]), {});

  const days = A.monthSheets(PPL, RECS, [], '2026-09', 555, '2026-09-27');
  const on = d => days.find(x => x.date === d);
  const row = (d, id) => on(d).sheet.find(r => r.id === id);

  is('a day nobody filed on is flagged',   on('2026-09-07').noData, true);
  is('and the day that was filed is not',  on('2026-09-08').noData, false);
  is('nobody is absent on a blank day',    row('2026-09-07','p1').status, 'No record');
  is('and it is not counted as absence',   row('2026-09-07','p1').noData, true);
  is('nor as leave',                       row('2026-09-07','p1').leave, false);
  is('the person who did clock in is present', row('2026-09-08','p2').present, true);
  is('and the one who did not, on that day, is absent',
     [row('2026-09-08','p1').status, row('2026-09-08','p1').noData], ['Absent', false]);

  /* The whole point: the total the office reads. */
  const rep = A.rangeTeamRows(PPL, RECS, [], '2026-09-01', '2026-09-27', 555, '2026-09-27');
  const nilruk = rep.rows.find(r => r[0] === 'Nilruk');
  const absentCol = rep.head.indexOf('Absent');
  is('one real absence, not twenty-six', nilruk[absentCol], 1);
  is('and the note says how much is blank',
     /1 of 27 days have anything filed/.test(rep.note), true);
}

/* ------------------------------------------------------------- the holidays

   A Poya day is not a day somebody failed to turn up. The dates follow the
   moon and the rest are gazetted, so they are read from a list the office
   keeps rather than worked out here. */
{
  console.log('\n  the holidays');
  const PPL = [{ id:'p1', name:'Nilruk', role:'Office' }];
  const HOL = [{ day:'2026-09-25', name:'Binara Full Moon Poya', kind:'poya' }];
  const at = (d, h, m) => new Date(2026, 8, d, h, m, 0).getTime();
  /* something filed on both days, so neither is a blank day */
  const RECS = [
    { id:'r1', date:'2026-09-24', kind:'in', ts:at(24, 8, 50), members:['p1'], geo:'', ref:'' },
    { id:'r9', date:'2026-09-25', kind:'in', ts:at(25, 9, 0),  members:[],     geo:'', ref:'' }
  ];
  is('a date on the list is found',   A.holidayOn('2026-09-25', HOL).name, 'Binara Full Moon Poya');
  is('a date that is not, is not',    A.holidayOn('2026-09-24', HOL), null);
  is('no list, no holiday',           A.holidayOn('2026-09-25', []), null);

  const days = A.monthSheets(PPL, RECS, [], '2026-09', 555, '2026-09-27', HOL);
  const row = d => days.find(x => x.date === d).sheet[0];
  is('the day carries its name',      days.find(x => x.date === '2026-09-25').holiday,
     'Binara Full Moon Poya');
  is('and nobody is absent on it',    row('2026-09-25').status, 'Binara Full Moon Poya');
  is('the flag is set',               row('2026-09-25').holiday, 'Binara Full Moon Poya');
  is('the day before is normal',      row('2026-09-24').present, true);

  const rep = A.rangeTeamRows(PPL, RECS, [], '2026-09-24', '2026-09-25', 555, '2026-09-27', HOL);
  is('a holiday is its own column, not an absence',
     [rep.rows[0][rep.head.indexOf('Absent')], rep.rows[0][rep.head.indexOf('Holiday')]], [0, 1]);

  /* Somebody who came in anyway was here, whatever the calendar says. */
  const worked = RECS.concat([{ id:'r2', date:'2026-09-25', kind:'in', ts:at(25, 8, 40),
                                members:['p1'], geo:'', ref:'' }]);
  const d2 = A.monthSheets(PPL, worked, [], '2026-09', 555, '2026-09-27', HOL);
  is('a photograph outranks the holiday',
     d2.find(x => x.date === '2026-09-25').sheet[0].present, true);
}

/* --------------------------------------------------------- a week at a time */
{
  console.log('\n  a week at a time');
  is('Monday starts the week',   A.weekOf('2026-09-23'), { from:'2026-09-21', to:'2026-09-27' });
  is('so does a Monday itself',  A.weekOf('2026-09-21'), { from:'2026-09-21', to:'2026-09-27' });
  is('and Sunday ends it',       A.weekOf('2026-09-27'), { from:'2026-09-21', to:'2026-09-27' });
  is('across a month boundary',  A.weekOf('2026-10-01'), { from:'2026-09-28', to:'2026-10-04' });
  is('nonsense in, nothing out',  A.weekOf('not a date'), null);

  is('one day reads as one day',  A.rangeLabel('2026-09-27','2026-09-27'), 'Sun 2026-09-27');
  is('a span reads as a span',    A.rangeLabel('2026-09-21','2026-09-27'), '2026-09-21 to 2026-09-27');

  const PPL = [{ id:'p1', name:'Nilruk', role:'Office' }];
  const at = (d, h, m) => new Date(2026, 8, d, h, m, 0).getTime();
  const RECS = [
    { id:'r1', date:'2026-09-22', kind:'in',  ts:at(22, 8, 50), members:['p1'], geo:'', ref:'' },
    { id:'r2', date:'2026-09-22', kind:'out', ts:at(22,17, 0),  members:['p1'], geo:'', ref:'' }
  ];
  const w = A.rangePersonRows(PPL[0], RECS, [], '2026-09-21', '2026-09-27', 555, '2026-09-27');
  is('a week is seven days plus a blank and a total', w.rows.length, 9);
  is('the columns are the day columns', w.head[0] + '/' + w.head[6], 'Date/Hours');
  is('the hours add up',                w.rows[8][6], '8:10');
  is('and the day worked is counted',   /1 present/.test(w.rows[8][7]), true);
  is('Sunday is not an absence',        /0 absent/.test(w.rows[8][7]), true);

  const t = A.rangeTeamRows(PPL, RECS, [], '2026-09-21', '2026-09-27', 555, '2026-09-27');
  is('the team week has a column a day', t.days, 7);
  is('headed by weekday and date',       t.head.slice(2, 5), ['Mo 21','Tu 22','We 23']);
}

/* ------------------------------------------------------------ where it was

   A photograph carries a pair of coordinates and nothing else. Turning that
   into a place name is a lookup against the sites the office has written
   down, and it has to be willing to say it does not know.

   These exist because the parsing expression once lost every backslash on its
   way into the file and still passed the whole suite: it matched nothing,
   every clock-in on the screen read "not a known site", and no test noticed. */
{
  console.log('\n  where it was');
  const SITES = [
    { id:'s2', name:'Kollupitiya', lat:6.9161, lng:79.8506, radius_m:400 },
    { id:'s3', name:'Moratuwa',    lat:6.7714, lng:79.8835, radius_m:400 }
  ];
  is('a plain pair parses',           A.parseGeo('6.9161,79.8506'), { lat:6.9161, lng:79.8506 });
  is('spaces around the comma',       A.parseGeo('6.9161 , 79.8506'), { lat:6.9161, lng:79.8506 });
  is('south and west are negative',   A.parseGeo('-33.8688,-151.2093'), { lat:-33.8688, lng:-151.2093 });
  is('whole numbers are a pair',      A.parseGeo('7,80'), { lat:7, lng:80 });
  is('an em dash is not a place',     A.parseGeo('—'), null);
  is('nor is nothing at all',         A.parseGeo(''), null);
  is('nor is undefined',              A.parseGeo(undefined), null);
  is('nor is prose',                  A.parseGeo('near the office'), null);

  const near = A.metresBetween({ lat:6.9161, lng:79.8506 }, { lat:6.9163, lng:79.8510 });
  is('a few dozen metres reads so',   near > 5 && near < 60, true);
  is('Moratuwa is about 16 km away',
     Math.round(A.metresBetween({ lat:6.9161, lng:79.8506 }, { lat:6.7714, lng:79.8835 }) / 1000), 16);
  is('a place is no distance from itself',
     Math.round(A.metresBetween({ lat:6.9, lng:79.8 }, { lat:6.9, lng:79.8 })), 0);

  is('inside the radius gets a name', A.placeOf('6.9163,79.8510', SITES), 'Kollupitiya');
  is('the nearer site wins',          A.placeOf('6.7715,79.8836', SITES), 'Moratuwa');
  is('outside every radius is blank', A.placeOf('6.8412,79.9720', SITES), '');
  is('no coordinates, no name',       A.placeOf('—', SITES), '');
  is('no site list, no name',         A.placeOf('6.9163,79.8510', []), '');
  is('a site with no coordinates is skipped',
     A.placeOf('6.9163,79.8510', [{ id:'x', name:'Nowhere' }]), '');
  is('a tight radius can miss',
     A.placeOf('6.9163,79.8510', [{ id:'s2', name:'Kollupitiya', lat:6.9161, lng:79.8506, radius_m:10 }]), '');
}

/* ---- 31 September -----------------------------------------------------

   A date that does not exist used to come back as an empty weekday, which
   on a sheet reads as a gap rather than as a value that cannot be true.
   It is marked now. It is NOT corrected - these assert that the bad day
   survives, because a detector that quietly fixed things would hide the
   one thing worth finding. */
{
  const warned = [];
  const realWarn = console.warn;
  console.warn = (...m) => warned.push(m.join(' '));

  is('a real day still names its weekday', A.weekdayOf('2026-10-20'),
     new Date('2026-10-20T12:00:00').toLocaleDateString(undefined, { weekday: 'short' }));
  is('31 September is marked',             A.weekdayOf('2026-09-31', 'Nimal'), A.BAD_DAY);
  is('31 November is marked',              A.weekdayOf('2026-11-31'), A.BAD_DAY);
  is('29 February in a common year',       A.weekdayOf('2026-02-29'), A.BAD_DAY);
  is('29 February in a leap year is real', A.weekdayOf('2024-02-29'),
     new Date('2024-02-29T12:00:00').toLocaleDateString(undefined, { weekday: 'short' }));
  is('no date is not a wrong date',        A.weekdayOf(''), '');
  is('realDay rejects 31 September',       A.realDay('2026-09-31'), false);
  is('realDay rejects 31 April',           A.realDay('2026-04-31'), false);
  is('realDay rejects month 13',           A.realDay('2026-13-01'), false);
  is('realDay rejects a loose shape',      A.realDay('2026-9-31'), false);
  is('realDay accepts 29 Feb 2024',        A.realDay('2024-02-29'), true);

  /* the warning carries the raw value AND which row it came from */
  const sep = warned.find(w => w.indexOf('2026-09-31') >= 0) || '';
  is('the warning quotes the raw value',   sep.indexOf('"2026-09-31"') >= 0, true);
  is('the warning names the row',          sep.indexOf('Nimal') >= 0, true);
  is('the warning says it did not fix it', /[Nn]ot corrected/.test(sep), true);

  const before = warned.length;
  A.weekdayOf('2026-09-31', 'Nimal');
  is('one warning per distinct value',     warned.length, before);

  console.warn = realWarn;
}

/* ---- clearing one person's day must not clear anybody else's ---------

   The row menu can take both of a person's stamps off in one go. A
   photograph is shared, though: one picture can carry six ticked faces, so
   deleting the record would take the other five people's day with it and
   nobody would find out until a day went missing.

   clearPlan decides, per stamp, between deleting the record and unticking
   the name. These are the cases that decide it. */
{
  const day = '2026-12-21';
  const at = (h, m) => new Date(day + 'T' + String(h).padStart(2,'0') + ':' +
                                String(m).padStart(2,'0') + ':00Z').getTime();
  const rec = (id, kind, h, m, members) =>
    ({ id: id, date: day, kind: kind, ts: at(h, m), members: members, geo: '', ref: '' });

  const RECS = [
    /* zz1 is the only name on both of his */
    rec('S1', 'in',  7, 30, ['zz1']),
    rec('S2', 'out', 18, 15, ['zz1']),
    /* zz2 shares both with zz3 and zz4 */
    rec('M1', 'in',  7, 30, ['zz2','zz3','zz4']),
    rec('M2', 'out', 18, 30, ['zz2','zz3','zz4']),
    /* a stamp on another day, which must never be touched */
    { id: 'X1', date: '2026-12-20', kind: 'in', ts: at(7,30), members: ['zz1'], geo: '', ref: '' }
  ];

  const solo = A.clearPlan('zz1', RECS, day);
  is('the lone name has two stamps to clear', solo.length, 2);
  is('and both of them are deletions', solo.map(x => x.drop), [true, true]);
  is('clock-in comes first', solo.map(x => x.kind), ['in', 'out']);
  is('and no other day is in the plan', solo.map(x => x.id), ['S1', 'S2']);

  const shared = A.clearPlan('zz2', RECS, day);
  is('a shared photograph is never deleted', shared.map(x => x.drop), [false, false]);
  is('the other names are what is kept', shared.map(x => x.others),
     [['zz3','zz4'], ['zz3','zz4']]);
  is('and the person being cleared is not among them',
     shared.some(x => x.others.indexOf('zz2') > -1), false);

  /* THE CASE THAT DECIDES THE RULE. Take the other two off one of the
     shared photographs and it becomes a lone name - the same record now
     deserves deletion, because nothing else is losing anything. */
  const thinned = RECS.map(r => r.id === 'M1' ? Object.assign({}, r, { members: ['zz2'] }) : r);
  const now = A.clearPlan('zz2', thinned, day);
  is('the stamp nobody else is on is deleted', now[0].drop, true);
  is('the one they are still on is not',      now[1].drop, false);

  is('somebody with nothing filed has nothing to clear', A.clearPlan('zz9', RECS, day), []);
  is('and neither does an empty day',         A.clearPlan('zz1', [], day), []);

  /* Without a day it does not quietly reach across the calendar: pass one. */
  is('every day is in play when none is named', A.clearPlan('zz1', RECS, '').length, 3);

  /* A half-filed day - clocked in, never out - still clears. */
  const halfDay = [rec('H1', 'in', 7, 30, ['zz5'])];
  const half = A.clearPlan('zz5', halfDay, day);
  is('one stamp is a plan of one', half.length, 1);
  is('and it is the clock-in', [half[0].kind, half[0].drop], ['in', true]);
}

/* ---- hours are a length of time, not a decimal ------------------------

   09:00 to 20:10 is eleven hours and ten minutes. It used to print 11.17,
   which is the same length written as a fraction - and sitting in a column
   between two clock times it was read as 11:17 and was wrong by seven
   minutes. 08:00 to 18:30 printed 10.50 for ten and a half hours.

   Both of those are below, with the values the sheet actually showed. */
{
  is('a whole hour',            A.dur(60),   '1:00');
  is('half of one',             A.dur(30),   '0:30');
  is('the ten-past case',       A.dur(670),  '11:10');
  is('the half-ten case',       A.dur(630),  '10:30');
  is('three quarters',          A.dur(645),  '10:45');
  is('nothing at all',          A.dur(0),    '0:00');

  /* PAST A DAY IT KEEPS COUNTING. A month total is 139 hours, not 19 -
     this is the one that would break if it went through a clock. */
  is('a month of them does not wrap', A.dur(8365), '139:25');

  /* HOURS ARE NOT PADDED, MINUTES ALWAYS ARE, so a length cannot be read
     as a time of day: 8:30 is eight and a half hours, 08:30 is morning. */
  is('the hour is not padded',  A.dur(510),  '8:30');
  is('the minute is',           A.dur(605),  '10:05');

  is('a missing end has no length', A.hoursBetween(0, 0), '');
  const t = (h, m) => new Date('2026-12-12T' + String(h).padStart(2,'0') + ':' +
                               String(m).padStart(2,'0') + ':00').getTime();
  is('and two real ends do',    A.hoursBetween(t(9,0), t(20,10)), '11:10');
}

{
  /* THE SHEET THE OFFICE WAS LOOKING AT, to the minute. Fifteen days,
     two of them days off, and the two values that were being misread. */
  const person = { id: 'zz1', name: 'Test One', role: 'Field' };
  const spec = [['2026-12-07',7,30,18,30], ['2026-12-08',7,30,18,30], ['2026-12-09',7,30,18,30],
                ['2026-12-10',8,0,18,30],  ['2026-12-11',7,30,18,30], ['2026-12-12',9,0,20,10],
                ['2026-12-14',7,30,18,30], ['2026-12-15',7,30,17,30], ['2026-12-16',7,30,17,30],
                ['2026-12-17',7,30,17,30], ['2026-12-18',7,30,19,30], ['2026-12-19',7,30,17,30],
                ['2026-12-21',7,30,18,15]];
  const recs = [];
  spec.forEach(function (x, i) {
    var day = x[0];
    var at = function (h, m) { return new Date(day + 'T' + String(h).padStart(2,'0') + ':' +
                                               String(m).padStart(2,'0') + ':00').getTime(); };
    recs.push({ id: 'i' + i, date: day, kind: 'in',  ts: at(x[1], x[2]), members: ['zz1'], geo: '', ref: '' });
    recs.push({ id: 'o' + i, date: day, kind: 'out', ts: at(x[3], x[4]), members: ['zz1'], geo: '', ref: '' });
  });
  const out = A.rangePersonRows(person, recs, [], '2026-12-07', '2026-12-21',
                                A.lateAfter('09:00', 15), '2026-12-21', []);
  const body = out.rows.slice(0, -2);
  const hoursOf = d => (body.filter(r => r[0] === d)[0] || [])[6];

  is('fifteen days are listed',      body.length, 15);
  is('9:00 to 20:10 is eleven ten',  hoursOf('2026-12-12'), '11:10');
  is('8:00 to 18:30 is ten thirty',  hoursOf('2026-12-10'), '10:30');
  is('7:30 to 18:15 is ten forty-five', hoursOf('2026-12-21'), '10:45');
  is('7:30 to 18:30 is eleven',      hoursOf('2026-12-07'), '11:00');
  is('a day off has no hours',       hoursOf('2026-12-13'), '—');

  const total = out.rows[out.rows.length - 1];
  /* THE TOTAL USED TO SAY FIFTEEN DAYS beside the hours, which made the
     day look like 9:17 when thirteen days of work make it 10:43. The two
     Sundays are days off, not days with something missing. */
  is('the total counts the days the hours came from', total[1], '13 of 15 days');
  is('and the hours are to the minute',               total[6], '139:25');
  is('the day breakdown is unchanged',                total[7],
     '13 present · 0 late · 0 on leave · 0 absent');

  /* no rounding drift: the minutes add up to what the days hold */
  const mins = body.map(r => r[6]).filter(h => h !== '—')
    .reduce((a, h) => a + (+h.split(':')[0]) * 60 + (+h.split(':')[1]), 0);
  is('the total is the sum of the rows', A.dur(mins), total[6]);

  /* and when nothing is skipped it says one number, not two */
  const solid = A.rangePersonRows(person, recs, [], '2026-12-15', '2026-12-17',
                                  A.lateAfter('09:00', 15), '2026-12-21', []);
  is('three of three reads as three', solid.rows[solid.rows.length - 1][1], '3 days');
}

/* ---- the month grid is read by name, so it is ordered by name ---------

   PEOPLE comes back from sortPeople, which puts the manual sort field
   first. Those values are 18, 19, 401, 402, 403, 406 on the live roster,
   so the Field group came out in an order that is real but invisible -
   you cannot scan twenty-five names for one unless they are alphabetical.

   The day sheet keeps the manual order, because somebody arranged it and
   it is short enough to read. Only the month grid is re-sorted, and these
   assert the page does it rather than the library, because that is where
   the choice is made. */
{
  const fs = require('fs'), path = require('path');
  const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

  is('the dashboard sorts its rows by name',
     /const rows = PEOPLE\.map\(p => dashRow\(p, days\)\)\s*\n\s*\.sort\(\(x, y\) => String\(x\.who\.name\)\.localeCompare/.test(page), true);
  is('case does not split the alphabet',
     /sensitivity: 'base'/.test(page), true);
  /* This pinned a plain alphabetical sort when the headings were roles.
     They are crews now, so it is re-pinned to the order crews are said
     in, with localeCompare still breaking ties between two unexpected
     values. The headings are still sorted; what changed is by what. */
  is('and the crew headings are ordered too',
     /Object\.keys\(byRole\)\.sort\(\(x, y\) => \(A\.crewRank\(x\) - A\.crewRank\(y\)\) \|\| x\.localeCompare\(y\)\)/.test(page), true);
  is('the unsorted form is gone',
     /const rows = PEOPLE\.map\(p => dashRow\(p, days\)\);/.test(page), false);

  /* THE SUFFIX HAD TO GO WITH THE FORMAT. '11:10h' invites exactly the
     decimal reading that h:mm exists to stop. */
  is('the sheet no longer writes an h after the hours',
     /esc\(r\.hours\) \+ 'h'/.test(page), false);

  /* the comparator itself, over the shape the live roster has: a manual
     order that is not the alphabet */
  const byName = (a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
  is('it sorts regardless of case', ['bravo','Alpha','charlie'].sort(byName),
     ['Alpha', 'bravo', 'charlie']);
  is('and leaves an already-sorted list alone', ['Alpha','Bravo','Charlie'].sort(byName),
     ['Alpha', 'Bravo', 'Charlie']);
}

/* ---- Office, Field, Warehouse ----------------------------------------

   The two grids grouped by ROLE, which is the job title - twelve of them
   for twenty-one people, so the month grid had twelve headings of one or
   two and the Team chips wrapped onto a second row. Crew is the other
   column, it is already set on every active person, and it holds exactly
   the three the office asks about.

   Nothing is derived or guessed here: no role is mapped to a crew, and
   no crew is inferred from a role. The field is read as it stands. */
{
  const P = (name, crew, role) => ({ id: 'zz-' + name, name: name, crew: crew, role: role || '' });

  is('the crew is read, not worked out', A.crewOfPerson(P('A', 'Warehouse')), 'Warehouse');

  /* AN EMPTY CREW IS VISIBLE, NOT ABSORBED. Quietly counting a blank as
     Office would hide the one thing somebody has to go and fix. */
  is('a blank crew is its own group',  A.crewOfPerson(P('B', '')), 'Unassigned');
  is('so is a missing one',            A.crewOfPerson({ name: 'C' }), 'Unassigned');
  is('and whitespace is blank',        A.crewOfPerson(P('D', '   ')), 'Unassigned');
  is('a crew is trimmed, not retyped', A.crewOfPerson(P('E', ' Field ')), 'Field');

  /* THE ORDER IS THE ONE IT IS SAID IN, not the alphabet - which would
     put Field first - and anything unexpected sorts between the three and
     Unassigned rather than into the middle of them. */
  is('Office leads',        A.crewRank('Office') < A.crewRank('Field'), true);
  is('then Field',          A.crewRank('Field') < A.crewRank('Warehouse'), true);
  is('a typo sits after the three', A.crewRank('Wharehouse') > A.crewRank('Warehouse'), true);
  is('and Unassigned is last',      A.crewRank('Unassigned') > A.crewRank('Wharehouse'), true);

  const people = [P('Zara', 'Field', 'Driver'), P('Ama', 'Office', 'Accountant'),
                  P('Nil', '', ''),             P('Ben', 'Warehouse', 'Member'),
                  P('Cal', 'Field', 'Rigger'),  P('Dee', 'Office', 'Project Manager')];
  const g = A.groupByCrew(people);

  is('the groups come in crew order',  g.map(x => x.crew),
     ['Office', 'Field', 'Warehouse', 'Unassigned']);
  is('and the counts are the people',  g.map(x => x.people.length), [2, 2, 1, 1]);
  is('names inside a group are A to Z', g[0].people.map(p => p.name), ['Ama', 'Dee']);
  is('in every group',                  g[1].people.map(p => p.name), ['Cal', 'Zara']);
  is('nobody is lost',  g.reduce((n, x) => n + x.people.length, 0), people.length);

  /* the role is untouched - it is still what somebody does */
  is('the role is left alone', g[1].people.map(p => p.role), ['Rigger', 'Driver']);

  is('an empty roster is an empty list', A.groupByCrew([]), []);
  is('and so is nothing at all',         A.groupByCrew(null), []);

  /* the shape the live roster has: three crews, many roles inside each */
  const live = [P('One', 'Office', 'Site Engineer'), P('Two', 'Office', 'Accountant'),
                P('Three', 'Office', 'Warehouse Manager'), P('Four', 'Field', 'Driver'),
                P('Five', 'Field', 'Team Leader'), P('Six', 'Warehouse', 'Member')];
  is('many roles collapse to three headings', A.groupByCrew(live).map(x => x.crew),
     ['Office', 'Field', 'Warehouse']);
  /* Warehouse Manager is Office, because that is where the crew column
     puts them - the word in the job title is not the group. */
  is('a job title is not a crew', A.groupByCrew(live)[0].people.map(p => p.name).length, 3);
}

{
  const fs = require('fs'), path = require('path');
  const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

  is('the month grid groups by crew',
     /rows\.forEach\(r => \{ const k = A\.crewOfPerson\(r\.who\); /.test(page), true);
  is('and not by role any more',
     /const k = r\.who\.role \|\| 'Team';/.test(page), false);
  is('the headings come in crew order',
     /A\.crewRank\(x\) - A\.crewRank\(y\)/.test(page), true);
  is('the team chips are the crews',
     /const groups = A\.groupByCrew\(PEOPLE\);/.test(page), true);
  is('and the filter matches on crew',
     /!ROLEF \|\| A\.crewOfPerson\(p\) === ROLEF/.test(page), true);
  is('the twelve-role chip list is gone',
     /const r = p\.role \|\| 'Team'; roles\[r\]/.test(page), false);

  /* THE ROLE DID NOT JUST DISAPPEAR. The grid row shows a name only, so
     the heading was the one place it was written - it is on the row's
     tooltip now rather than nowhere. */
  is('the row still names the role somewhere',
     page.indexOf("(r.who.role ? ' \\u00b7 ' + esc(r.who.role) : '')") > -1, true);
}


/* ------------------------------------------------------------- a day off

   A day off is written down the way leave is - a mark for a person and a
   day - but it is unpaid and not worked by arrangement, so it must never be
   counted as leave, and never as an absence. (31 Dec) */
console.log('\na day off is its own thing');
{
  const PPL = [{ id:'p1', name:'Nilruk' }, { id:'p2', name:'Ama' }];
  const at = (d, h, m) => new Date(2026, 11, d, h, m, 0).getTime();
  const RECS = [
    { id:'r1', date:'2026-12-15', kind:'in',  ts:at(15, 8, 50), members:['p1','p2'], geo:'', ref:'' },
    { id:'r2', date:'2026-12-15', kind:'out', ts:at(15,17, 0),  members:['p1','p2'], geo:'', ref:'' },
    { id:'r3', date:'2026-12-16', kind:'in',  ts:at(16, 8, 50), members:['p2'], geo:'', ref:'' }
  ];
  const LV = [{ day:'2026-12-16', person:'p1', label:'Day off', note:'' }];
  const sheet = A.buildSheet(PPL, RECS, '2026-12-16', 555, LV);
  is('the row says day off',            sheet[0].status, 'Day off');
  is('it is flagged as a day off',      sheet[0].dayoff, true);
  const w = A.rangePersonRows(PPL[0], RECS, LV, '2026-12-15', '2026-12-16', 555, '2026-12-20');
  is('it is counted as a day off',      w.totals.dayoff, 1);
  is('and not as leave',                w.totals.leave, 0);
  is('and not as an absence',           w.totals.absent, 0);
  is('the total line says so',          /1 day off/.test(w.rows[w.rows.length - 1][8]), true);
  const T = A.rangeTeamDays(PPL, RECS, LV, '2026-12-15', '2026-12-16', 555, '2026-12-20');
  is('the team picture gets OFF',       T.days[1].rows[0].code, 'OFF');
  is('and the times for everybody',     T.days[0].rows[1].in !== '—', true);
  is('the team tally counts it once',   T.tallies.p1.dayoff, 1);
  /* a photograph still outranks it - somebody who came in on a day off was here */
  const LV2 = [{ day:'2026-12-16', person:'p2', label:'Day off', note:'' }];
  is('a photo outranks a day off',      A.buildSheet(PPL, RECS, '2026-12-16', 555, LV2)[1].present, true);
  is('ordinary leave is still leave',
     A.rangePersonRows(PPL[0], RECS, [{ day:'2026-12-16', person:'p1', label:'Annual', note:'' }],
       '2026-12-15', '2026-12-16', 555, '2026-12-20').totals.leave, 1);
}

/* ----------------------------------------------------------- a night shift

   The night is a second clock in and out, typed by the office with an N:
   reference and marked by a night: true entry riding with the leave marks.
   The day's own pair must read exactly as it did. (31 Dec) */
console.log('\na night shift is a second pair');
{
  const PPL = [{ id:'p1', name:'Nilruk' }, { id:'p2', name:'Ama' }];
  const at = (d, h, m) => new Date(2026, 11, d, h, m, 0).getTime();
  const RECS = [
    { id:'d1', date:'2026-12-15', kind:'in',  ts:at(15, 8, 50), members:['p1','p2'], geo:'', ref:'C:d1' },
    { id:'d2', date:'2026-12-15', kind:'out', ts:at(15,17, 0),  members:['p1','p2'], geo:'', ref:'C:d1' },
    { id:'n1', date:'2026-12-15', kind:'in',  ts:at(15,22, 5),  members:['p1'], geo:'', ref:'N:office' },
    { id:'n2', date:'2026-12-15', kind:'out', ts:at(16, 6,10),  members:['p1'], geo:'', ref:'N:office' },
    { id:'n3', date:'2026-12-16', kind:'in',  ts:at(16,21,40),  members:['p2'], geo:'', ref:'N:office' }
  ];
  const NIGHT = [{ day:'2026-12-15', person:'p1', night:true }, { day:'2026-12-17', person:'p2', night:true }];
  const s15 = A.buildSheet(PPL, RECS, '2026-12-15', 555, NIGHT);
  is('the day pair is untouched',        s15[0].in + '-' + s15[0].out, '08:50-17:00');
  is('the day hours are only the day',   s15[0].hours, '8:10');
  is('the night pair is its own',        s15[0].night.in + '-' + s15[0].night.out, '22:05-06:10');
  is('the night runs into the morning',  s15[0].night.hours, '8:05');
  is('it was marked',                    s15[0].night.marked, true);
  is('no night for somebody else',       s15[1].night, null);
  const s16 = A.buildSheet(PPL, RECS, '2026-12-16', 555, NIGHT);
  is('a night only is not an absence',   s16[1].status, 'Night shift');
  is('and is flagged night only',        s16[1].nightOnly, true);
  is('a night mark is not leave',
     A.buildSheet(PPL, RECS, '2026-12-17', 555, NIGHT)[1].leave, false);
  is('a marked night with no times yet shows',
     !!A.buildSheet(PPL, RECS, '2026-12-17', 555, NIGHT)[1].night, true);
  const w = A.rangePersonRows(PPL[0], RECS, NIGHT, '2026-12-15', '2026-12-16', 555, '2026-12-20');
  is('the night is in the note',         /^Night 22:05\u201306:10 \(8:05\)/.test(w.rows[0][8]), true);
  is('the night is counted on its own',  w.totals.nights + '/' + w.totals.nightMins, '1/485');
  is('the day hours are not doubled',    w.rows[w.rows.length - 1][6], '8:10');
  const T = A.rangeTeamDays(PPL, RECS, NIGHT, '2026-12-15', '2026-12-16', 555, '2026-12-20');
  is('the team grid says N for a night only', T.days[1].rows[1].code, 'N');
  is('and carries the night pair',       T.days[0].rows[0].night.in, '22:05');
  is('a night only counts as present',   T.tallies.p2.present, 2);

  /* THE NIGHT'S OWN NOTE (093). The Note column is one cell, so the night's
     words and the day's share it; the colon is what says the words belong
     to the night rather than to the day that follows the separator. */
  const NN = [{ day:'2026-12-15', person:'p1', night:true, note:'Handover to the Jaffna bus' },
              { day:'2026-12-17', person:'p2', night:true }];
  const HPOYA = [{ day:'2026-12-15', name:'Unduvap Full Moon Poya', kind:'poya' }];
  is('the night carries its own note',   A.buildSheet(PPL, RECS, '2026-12-15', 555, NN)[0].night.note,
     'Handover to the Jaffna bus');
  is('a night without one says so',      A.buildSheet(PPL, RECS, '2026-12-17', 555, NN)[1].night.note, '');
  is('a colon ties the words to the night',
     A.rangePersonRows(PPL[0], RECS, NN, '2026-12-15', '2026-12-16', 555, '2026-12-20').rows[0][8],
     'Night 22:05\u201306:10 (8:05): Handover to the Jaffna bus');
  is('without one the times stand alone', w.rows[0][8], 'Night 22:05\u201306:10 (8:05)');
  is('the day\u2019s own note still follows after it',
     A.rangePersonRows(PPL[0], RECS, NN, '2026-12-15', '2026-12-16', 555, '2026-12-20', HPOYA).rows[0][8],
     'Night 22:05\u201306:10 (8:05): Handover to the Jaffna bus \u00b7 Unduvap Full Moon Poya');
  is('and the team days carry it too',
     A.rangeTeamDays(PPL, RECS, NN, '2026-12-15', '2026-12-16', 555, '2026-12-20').days[0].rows[0].night.note,
     'Handover to the Jaffna bus');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
