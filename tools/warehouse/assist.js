/* assist.js - ask the warehouse a question in plain words.

     "do we have RRU5909?"         what is on the shelf, by project and bin
     "where is 2102234567690P2199" one serial number: in or out, where, when, who
     "what's on RSV-2601014"       a reservation: its notes and what was on them
     "OBN-0004"                    a note, line by line
     "what went to COL0121"        a site: everything issued there, and returns
     "Lamp Pole stock"             a project's shelf
     "what did Kasun receive"      a person's notes

   IT READS, AND ONLY READS. It asks db.js for the same rows the page loads
   (whLoad) and answers from those, here in the browser: nothing leaves the
   page, nothing is written, and it can see exactly what the person holding
   the page can see - row level security decides that, not this file.

   It is not a language model. It finds the things a question names - a
   serial number, a code, a reservation, a note, a site, a project, a person -
   by matching them against the warehouse's own records, and works out from a
   few words (where, who, when, how many) what is being asked about them. So
   it never makes an answer up: anything it says, it found. A question that
   names nothing it can find gets told so, with what it can look for.

   "it" carries over: ask about a serial number, then "who took it?". */
(function () {
  if (window.WhAssist) return;

  /* --------------------------------------------------------------- data */
  var DATA = null, LOADED = 0, LOADING = null, LAST = null;
  function load(force) {
    if (!force && DATA && Date.now() - LOADED < 60000) return Promise.resolve(DATA);
    if (LOADING) return LOADING;
    if (!window.DB || !DB.whLoad) return Promise.reject(new Error('The warehouse is not connected.'));
    LOADING = DB.whLoad().then(function (r) {
      LOADING = null;
      if (!r || r.error) throw new Error((r && r.error) || 'Could not read the warehouse.');
      DATA = index(r); LOADED = Date.now(); return DATA;
    }, function (e) { LOADING = null; throw e; });
    return LOADING;
  }

  function low(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
  function squash(v) { return low(v).replace(/[\s\-_/.]/g, ''); }
  function add(map, k, v) { if (!k) return; (map[k] = map[k] || []).push(v); }

  function index(r) {
    var d = { notes: r.notes || [], items: r.items || [], lines: r.lines || [], lookups: r.lookups || [],
      note: {}, sn: {}, code: {}, resv: {}, site: {}, people: {}, projects: [] };
    d.notes.forEach(function (n) {
      d.note[low(n.id)] = n; d.note[squash(n.id)] = n;
      add(d.resv, squash(n.reservation_no), { note: n });
      if (n.site_id) d.site[low(n.site_id)] = n.site_name || d.site[low(n.site_id)] || '';
      ['receiver', 'requested_by', 'issued_by', 'by_name', 'party'].forEach(function (f) {
        if (n[f]) add(d.people, low(n[f]), { note: n, as: f });
      });
      if (n.project && d.projects.indexOf(n.project) < 0) d.projects.push(n.project);
    });
    d.items.forEach(function (it) {
      if (it.sn) add(d.sn, squash(it.sn), it);
      add(d.code, low(it.code), it);
      if (it.reservation_no) add(d.resv, squash(it.reservation_no), { item: it });
      if (it.site_id && !(low(it.site_id) in d.site)) d.site[low(it.site_id)] = it.site_name || '';
      if (it.from_site && !(low(it.from_site) in d.site)) d.site[low(it.from_site)] = it.from_site_name || '';
      if (it.project && d.projects.indexOf(it.project) < 0) d.projects.push(it.project);
    });
    d.lookups.forEach(function (l) { if (l.kind === 'project' && d.projects.indexOf(l.name) < 0) d.projects.push(l.name); });
    d.linesOf = {};
    d.lines.forEach(function (l) { add(d.linesOf, l.note_id, l); });
    d.itemById = {};
    d.items.forEach(function (it) { d.itemById[it.id] = it; });
    return d;
  }

  /* ------------------------------------------------------- understanding */
  var KIND = { GRN: 'inbound', OBN: 'outbound', SRN: 'site return' };
  function tokens(q) {
    var raw = q.replace(/[?!,;:()"']/g, ' ').split(/\s+/).filter(Boolean);
    var out = raw.slice();
    /* "rru 5909", "OBN 0004": a word and a number written apart are tried together too */
    for (var i = 0; i < raw.length - 1; i++) out.push(raw[i] + raw[i + 1]);
    return out;
  }
  var STOP = ' do we have any is the a an of on in at to for what whats what\'s where who when how many much stock left available got there any it its this that show me tell about list all from with by and or our are was were did does item items qty quantity ';

  function find(q, d) {
    var t = tokens(q), hit = { notes: [], sns: [], resv: [], sites: [], codes: [], names: [], projects: [], people: [] };
    var seen = {};
    function once(k) { if (seen[k]) return false; seen[k] = 1; return true; }
    t.forEach(function (w) {
      var l = low(w), s = squash(w);
      if (s.length < 3 || STOP.indexOf(' ' + l + ' ') > -1) return;
      if (d.note[l] || d.note[s]) { var n = d.note[l] || d.note[s]; if (once('n' + n.id)) hit.notes.push(n); return; }
      if (d.sn[s]) { if (once('s' + s)) hit.sns.push(s); return; }
      if (d.resv[s]) { if (once('r' + s)) hit.resv.push(s); return; }
      if (l in d.site) { if (once('t' + l)) hit.sites.push(l); return; }
      if (d.code[l]) { if (once('c' + l)) hit.codes.push(l); return; }
      /* a name or part of one: "rru5909", "umpte", "jumpers" */
      var stem = s.length > 4 && /[a-z]s$/.test(s) ? s.slice(0, -1) : s;
      if (stem.length >= 4 || /\d/.test(stem)) {
        var codes = Object.keys(d.code).filter(function (c) {
          var it = d.code[c][0]; return squash(it.name).indexOf(stem) > -1 || squash(it.cat).indexOf(stem) > -1;
        });
        if (codes.length) { codes.forEach(function (c) { if (once('c' + c)) hit.codes.push(c); }); return; }
      }
      /* a serial number given in part - the last digits off a label - if it narrows to a few */
      if (s.length >= 4 && /\d/.test(s)) {
        var part = Object.keys(d.sn).filter(function (k) { return k.indexOf(s) > -1; });
        if (part.length && part.length <= 5) part.forEach(function (k) { if (once('s' + k)) hit.sns.push(k); });
      }
    });
    var ql = low(q);
    d.projects.forEach(function (p) {
      var pl = low(p), first = pl.split(/[\s/]/)[0];
      if (ql.indexOf(pl) > -1 || (first.length >= 4 && ql.indexOf(first) > -1)) hit.projects.push(p);
    });
    Object.keys(d.people).forEach(function (name) {
      var first = name.split(' ')[0];
      if (first.length >= 4 && new RegExp('\\b' + first.replace(/[^a-z]/g, '') + '\\b').test(ql)) hit.people.push(name);
    });
    return hit;
  }
  function wants(q) {
    var l = ' ' + low(q) + ' ';
    return {
      where: /\bwhere\b|\bbin\b|\blocation\b/.test(l),
      who: /\bwho\b|\breceived by\b|\btook\b|\bgave\b|\bissued to\b/.test(l),
      when: /\bwhen\b|\bdate\b/.test(l),
      history: /\bhistory\b|\bmovements?\b|\btrail\b/.test(l),
      count: /how many|how much|\bstock\b|\bhave\b|\bavailable\b|\bleft\b|\bbalance\b|\bin hand\b/.test(l)
    };
  }

  /* ----------------------------------------------------------- answering */
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function day(s) { if (!s) return ''; var p = String(s).slice(0, 10).split('-'); return p.length < 3 ? s : (+p[2]) + ' ' + MON[+p[1] - 1] + ' ' + p[0]; }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function chip(text, find) { return '<button type="button" class="wa-chip" data-find="' + esc(find || text) + '">' + esc(text) + '</button>'; }
  function num(n) { return Math.round(n * 100) / 100; }
  function qtyOf(list) { return list.reduce(function (a, it) { return a + (Number(it.qty) || 0); }, 0); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  /* the lead of every answer, in the Attendance tool's tile shape: a coloured
     square holding the one number (or word) the question was after, then what it is */
  function hero(big, small, tone, kicker, title) {
    return '<div class="wa-hero t-' + tone + '"><div class="wa-sq"><b>' + esc(big) + '</b>' + (small ? '<small>' + esc(small) + '</small>' : '') + '</div>' +
      '<div class="wa-ht"><div class="wa-k">' + esc(kicker) + '</div><div class="wa-t">' + esc(title) + '</div></div></div>';
  }
  function pills(list) { return '<div class="wa-pills">' + list.join('') + '</div>'; }
  function pill(label, val) { return '<span class="wa-pill">' + esc(label) + (val != null ? ' <b>' + esc(val) + '</b>' : '') + '</span>'; }
  function noteLine(n) {
    return chip(n.id) + ' ' + esc(KIND[n.kind] || n.kind) + ', ' + day(n.note_date) +
      (n.site_id ? ' \u2192 ' + esc(n.site_id + (n.site_name ? ' ' + n.site_name : '')) : '') +
      (n.project ? ' \u00b7 ' + esc(n.project) : '');
  }

  function material(code, d, ctx) {
    var all = d.code[code] || [], it0 = all[0] || {};
    var proj = ctx.projects.length ? ctx.projects : null;
    var pool = proj ? all.filter(function (x) { return proj.indexOf(x.project) > -1; }) : all;
    var inn = pool.filter(function (x) { return x.status === 'in'; }), out = pool.filter(function (x) { return x.status === 'out'; });
    var qIn = num(qtyOf(inn)), qOut = num(qtyOf(out)), uom = it0.uom && it0.uom !== 'pcs' ? ' ' + it0.uom : '';
    var by = {}, bins = {};
    inn.forEach(function (x) { by[x.project || 'No project'] = (by[x.project || 'No project'] || 0) + (Number(x.qty) || 0); if (x.bin) bins[x.bin] = 1; });
    var h = hero(qIn, qIn > 0 ? (uom.trim() || 'in stock') : 'none', qIn > 0 ? 'ok' : 'bad',
      (qIn > 0 ? 'Yes, in stock' : 'None in stock') + (proj ? ' \u00b7 ' + proj.join(', ') : '') + ' \u00b7 ' + code, it0.name || code);
    var parts = Object.keys(by);
    if (qIn > 0 && parts.length) h += pills(parts.map(function (p) { return pill(p, num(by[p]) + uom); }).concat(Object.keys(bins).sort().map(function (b) { return '<span class="wa-pill wa-bin">' + esc(b) + '</span>'; })));
    if (proj && qIn <= 0) {
      var else_ = all.filter(function (x) { return x.status === 'in' && proj.indexOf(x.project) < 0; });
      if (else_.length) h += '<p class="wa-sub">Other projects hold ' + num(qtyOf(else_)) + uom + ' (' + Object.keys(else_.reduce(function (a, x) { a[x.project] = 1; return a; }, {})).map(esc).join(', ') + ').</p>';
    }
    var sns = inn.filter(function (x) { return x.sn; });
    if (sns.length) h += '<p class="wa-sub">On the shelf: ' + sns.slice(0, 8).map(function (x) { return chip(x.sn); }).join(' ') + (sns.length > 8 ? ' and ' + (sns.length - 8) + ' more' : '') + '</p>';
    if (qOut > 0 && (ctx.w.who || ctx.w.history || ctx.w.when)) {
      var bn = {};
      out.forEach(function (x) { var k = x.out_note || '?'; (bn[k] = bn[k] || { q: 0, x: x }); bn[k].q += Number(x.qty) || 0; });
      h += '<p class="wa-sub">Issued:</p><ul class="wa-list">' + Object.keys(bn).sort(function (a, b) { return String(bn[b].x.out_date).localeCompare(String(bn[a].x.out_date)); }).slice(0, 10).map(function (k) {
        var e = bn[k], n = d.note[low(k)] || {};
        return '<li><b>' + num(e.q) + (uom || '\u00d7') + '</b> ' + day(e.x.out_date) + ' to ' + esc(e.x.site_id || '') + ' ' + chip(k) + (n.receiver || e.x.party ? ' \u2014 ' + esc(n.receiver || e.x.party) : '') + '</li>';
      }).join('') + '</ul>';
    } else if (qOut > 0) {
      var last = out.slice().sort(function (a, b) { return String(b.out_date).localeCompare(String(a.out_date)); })[0];
      h += '<p class="wa-sub">' + qOut + uom + ' issued so far. Last: ' + day(last.out_date) + (last.site_id ? ' to ' + esc(last.site_id) : '') + (last.out_note ? ' on ' + chip(last.out_note) : '') + '.</p>';
    }
    return h;
  }

  function serial(key, d, w) {
    var rows = (d.sn[key] || []).slice().sort(function (a, b) { return String(b.in_date || '').localeCompare(String(a.in_date || '')) || (b.id - a.id); });
    var it = rows[0];
    var h = hero(it.status === 'in' ? 'IN' : 'OUT', it.status === 'in' ? (it.bin || 'warehouse') : (it.site_id || 'issued'), it.status === 'in' ? 'tp' : 'warn', 'SN ' + it.sn, it.name);
    if (it.status === 'in') {
      h += '<p><span class="wa-yes">In the warehouse</span>' + (it.bin ? ' \u2014 bin <b>' + esc(it.bin) + '</b>' : '') + (it.project ? ', ' + esc(it.project) : '') + '.</p>';
      h += '<p class="wa-sub">Came in ' + day(it.in_date) + (it.in_note ? ' on ' + chip(it.in_note) : '') +
        (it.from_site ? ', returned from ' + esc(it.from_site + (it.from_site_name ? ' ' + it.from_site_name : '')) : '') + '.' +
        (it.remarks ? '<br>Note: ' + esc(it.remarks) : '') + '</p>';
    } else {
      var n = d.note[low(it.out_note)] || {};
      h += '<p><span class="wa-no">Issued out</span> on ' + day(it.out_date) + (it.out_note ? ' (' + chip(it.out_note) + ')' : '') +
        (it.site_id ? ' to <b>' + esc(it.site_id) + '</b>' + (it.site_name ? ' ' + esc(it.site_name) : '') : '') + '.</p>';
      var who = [n.receiver ? 'received by <b>' + esc(n.receiver) + '</b>' : (it.party ? 'received by <b>' + esc(it.party) + '</b>' : ''),
        n.requested_by ? 'requested by ' + esc(n.requested_by) : '', n.issued_by ? 'issued by ' + esc(n.issued_by) : ''].filter(Boolean).join(', ');
      if (who) h += '<p class="wa-sub">' + who.charAt(0).toUpperCase() + who.slice(1) + '.</p>';
      h += '<p class="wa-sub">Project ' + esc(it.project || '\u2014') + '. Came in ' + day(it.in_date) + (it.in_note ? ' on ' + chip(it.in_note) : '') + '.</p>';
    }
    if (rows.length > 1 || w.history) {
      h += '<p class="wa-sub">History: ' + rows.slice().reverse().map(function (r) {
        return day(r.in_date) + ' in' + (r.in_note ? ' (' + esc(r.in_note) + ')' : '') + (r.out_date ? ' \u00b7 ' + day(r.out_date) + ' out to ' + esc(r.site_id || '') : '');
      }).join(' \u2192 ') + '</p>';
    }
    return h;
  }

  function linesOf(n, d) {
    var ls = (d.linesOf[n.id] || []).map(function (l) { return { l: l, it: d.itemById[l.item_id] }; }).filter(function (x) { return x.it; });
    var g = {};
    ls.forEach(function (x) { var k = x.it.code; (g[k] = g[k] || { it: x.it, qty: 0, sns: [] }); g[k].qty += Number(x.l.qty) || 0; if (x.it.sn) g[k].sns.push(x.it.sn); });
    return Object.keys(g).map(function (k) {
      var e = g[k];
      return '<li><b>' + num(e.qty) + (e.it.uom && e.it.uom !== 'pcs' ? ' ' + esc(e.it.uom) : '\u00d7') + '</b> ' + esc(e.it.name) +
        (e.sns.length ? '<br>' + e.sns.slice(0, 6).map(function (s) { return chip(s); }).join(' ') + (e.sns.length > 6 ? ' +' + (e.sns.length - 6) : '') : '') + '</li>';
    });
  }
  function noteAns(n, d, inner) {
    var ls = linesOf(n, d);
    var h = (inner ? '<div class="wa-h"><b>' + esc(n.id) + '</b> <span class="wa-code">' + esc(KIND[n.kind] || n.kind) + '</span></div>'
      : hero(n.kind, plural(ls.length, 'line'), { GRN: 'ok', OBN: 'warn', SRN: 'new' }[n.kind] || 'tp', (KIND[n.kind] || n.kind) + ' note', n.id)) + '<p>' + day(n.note_date) +
      (n.site_id ? ' \u2014 ' + (n.kind === 'SRN' ? 'from' : 'to') + ' <b>' + esc(n.site_id) + '</b> ' + esc(n.site_name || '') : '') +
      (n.party && n.kind === 'GRN' ? ' \u2014 from ' + esc(n.party) : '') + (n.project ? ' \u00b7 ' + esc(n.project) : '') + '</p>';
    var who = [n.reservation_no ? 'Reservation ' + chip(n.reservation_no) : '', n.receiver ? 'received by ' + esc(n.receiver) : '', n.requested_by ? 'requested by ' + esc(n.requested_by) : '', n.issued_by ? 'issued by ' + esc(n.issued_by) : '', n.vehicle ? 'vehicle ' + esc(n.vehicle) : ''].filter(Boolean).join(' \u00b7 ');
    if (who) h += '<p class="wa-sub">' + who + '</p>';
    h += ls.length ? '<ul class="wa-list">' + ls.join('') + '</ul>' : '<p class="wa-sub">No lines on it.</p>';
    return h;
  }
  function resvAns(key, d) {
    var ent = d.resv[key] || [], notes = [], seen = {}, loose = [];
    ent.forEach(function (e) { if (e.note && !seen[e.note.id]) { seen[e.note.id] = 1; notes.push(e.note); } else if (e.item && !seen[e.item.in_note] && !seen[e.item.out_note]) loose.push(e.item); });
    var label = (ent[0].note && ent[0].note.reservation_no) || (ent[0].item && ent[0].item.reservation_no);
    var h = hero(notes.length, notes.length === 1 ? 'note' : 'notes', 'tp', 'Reservation', label);
    if (notes.length) h += notes.map(function (n) { return '<div class="wa-card">' + noteAns(n, d, true) + '</div>'; }).join('');
    if (loose.length) h += '<p class="wa-sub">Also on ' + plural(loose.length, 'item') + ' without a note here: ' + loose.slice(0, 6).map(function (x) { return esc(x.name); }).join(', ') + '</p>';
    return h;
  }
  function siteAns(id, d) {
    var sent = d.items.filter(function (x) { return low(x.site_id) === id; }), back = d.items.filter(function (x) { return low(x.from_site) === id; });
    var notes = d.notes.filter(function (n) { return low(n.site_id) === id; }).sort(function (a, b) { return String(a.note_date).localeCompare(String(b.note_date)); });
    var name = d.site[id];
    var g = {};
    sent.forEach(function (x) { (g[x.code] = g[x.code] || { it: x, q: 0 }); g[x.code].q += Number(x.qty) || 0; });
    var h = hero(sent.length, 'issued', 'warn', 'Site \u00b7 ' + id.toUpperCase(), name || id.toUpperCase());
    h += sent.length ? '<ul class="wa-list">' + Object.keys(g).map(function (k) { return '<li><b>' + num(g[k].q) + '</b> ' + esc(g[k].it.name) + '</li>'; }).join('') + '</ul>' : '<p>Nothing has been issued to this site.</p>';
    if (back.length) h += '<p class="wa-sub">Returned from it: ' + back.map(function (x) { return esc(x.name) + (x.sn ? ' ' + chip(x.sn) : ''); }).join(', ') + '</p>';
    if (notes.length) h += '<p class="wa-sub">Notes: ' + notes.map(function (n) { return chip(n.id); }).join(' ') + '</p>';
    return h;
  }
  function projectAns(p, d) {
    var inn = d.items.filter(function (x) { return x.project === p && x.status === 'in'; }), g = {};
    inn.forEach(function (x) { (g[x.code] = g[x.code] || { it: x, q: 0 }); g[x.code].q += Number(x.qty) || 0; });
    var keys = Object.keys(g).sort(function (a, b) { return g[b].q - g[a].q; });
    var h = hero(keys.length, 'materials', 'ok', 'On the shelf', p);
    h += keys.length ? '<ul class="wa-list">' + keys.slice(0, 12).map(function (k) { var it = g[k].it; return '<li><b>' + num(g[k].q) + (it.uom && it.uom !== 'pcs' ? ' ' + esc(it.uom) : '\u00d7') + '</b> ' + esc(it.name) + '</li>'; }).join('') + '</ul>' + (keys.length > 12 ? '<p class="wa-sub">and ' + (keys.length - 12) + ' more materials</p>' : '') : '<p>Nothing on the shelf for this project.</p>';
    return h;
  }
  function personAns(name, d) {
    var es = d.people[name] || [], seen = {}, rows = [];
    es.forEach(function (e) { if (!seen[e.note.id]) { seen[e.note.id] = 1; rows.push(e); } });
    rows.sort(function (a, b) { return String(b.note.note_date).localeCompare(String(a.note.note_date)); });
    var AS = { receiver: 'received', requested_by: 'requested', issued_by: 'issued', by_name: 'filed', party: 'party' };
    return hero(rows.length, 'notes', 'new', 'Person', es[0] ? es[0].note[es[0].as] : name) + '<ul class="wa-list">' + rows.slice(0, 10).map(function (e) {
      return '<li>' + esc(AS[e.as] || e.as) + ': ' + noteLine(e.note) + '</li>'; }).join('') + '</ul>';
  }
  function overview(d) {
    var inn = d.items.filter(function (x) { return x.status === 'in'; });
    var codes = {}; inn.forEach(function (x) { codes[x.code] = 1; });
    return hero(Object.keys(codes).length, 'materials', 'ok', 'Everything on the shelf', d.projects.join(' \u00b7 ')) +
      '<ul class="wa-list">' + (function () {
        var g = {}; inn.forEach(function (x) { (g[x.code] = g[x.code] || { it: x, q: 0 }); g[x.code].q += Number(x.qty) || 0; });
        return Object.keys(g).sort(function (a, b) { return g[a].it.name.localeCompare(g[b].it.name); }).map(function (k) {
          var it = g[k].it; return '<li><b>' + num(g[k].q) + (it.uom && it.uom !== 'pcs' ? ' ' + esc(it.uom) : '\u00d7') + '</b> ' + esc(it.name) + '</li>'; }).join('');
      })() + '</ul>' +
      '<p class="wa-sub">' + d.notes.length + ' notes so far: ' + ['GRN', 'OBN', 'SRN'].map(function (k) { return d.notes.filter(function (n) { return n.kind === k; }).length + ' ' + KIND[k]; }).join(', ') + '.</p>';
  }

  function answer(q, d) {
    var hit = find(q, d), w = wants(q), out = [];
    var named = hit.notes.length + hit.sns.length + hit.resv.length + hit.sites.length + hit.codes.length + hit.people.length;
    /* "where is it?" - nothing named, so the last thing talked about */
    if (!named && LAST && /\b(it|that|this|them|those)\b/i.test(q)) { hit = LAST.hit; named = 1; }
    if (named) LAST = { hit: hit };
    hit.sns.slice(0, 5).forEach(function (k) { out.push(serial(k, d, w)); });
    hit.notes.slice(0, 3).forEach(function (n) { out.push(noteAns(n, d)); });
    hit.resv.slice(0, 3).forEach(function (k) { out.push(resvAns(k, d)); });
    hit.sites.slice(0, 2).forEach(function (s) { out.push(siteAns(s, d)); });
    if (hit.codes.length > 4) {
      out.push('<p>' + hit.codes.length + ' materials match. Stock of each:</p><ul class="wa-list">' + hit.codes.slice(0, 15).map(function (c) {
        var all = d.code[c], q = num(qtyOf(all.filter(function (x) { return x.status === 'in' && (!hit.projects.length || hit.projects.indexOf(x.project) > -1); })));
        return '<li><b>' + q + '</b> ' + esc(all[0].name) + ' ' + chip(c) + '</li>'; }).join('') + '</ul>');
    } else hit.w = w; hit.codes.forEach(function (c) { out.push(material(c, d, hit)); });
    if (!out.length && hit.people.length) hit.people.slice(0, 2).forEach(function (p) { out.push(personAns(p, d)); });
    if (!out.length && hit.projects.length) hit.projects.forEach(function (p) { out.push(projectAns(p, d)); });
    if (!out.length && (/\b(everything|overall|total|summary|warehouse)\b/i.test(q) || (w.count && !low(q).replace(/[?!.,]/g, ' ').split(/\s+/).some(function (x) { return x && STOP.indexOf(' ' + x + ' ') < 0 && !/^(we|in|right|now|currently|warehouse)$/.test(x); })))) out.push(overview(d));
    if (!out.length) {
      out.push(hero('?', 'not found', 'bad', 'Nothing in the warehouse for', q) + '<p class="wa-sub">Ask about a material (name or code), a serial number, a reservation, a note such as OBN-0004, a site ID, a project or a person.</p>');
    }
    return out.join('<hr class="wa-hr">');
  }

  /* ------------------------------------------------------------------ UI
     A slim pill floats at the foot of the page. It widens while you type;
     each answer rises above it as its own card, which you close with its
     ✕ or by clicking back on the page. Two answers stay at most, so it
     never climbs over the dashboard, and the page keeps a strip clear at
     the bottom so the pill never sits on a tile. Every answer is led by a
     coloured tile, as in the Attendance tool. */
  var SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>';
  var CSS =
    /* answers */
    '.wa-feed{display:flex;flex-direction:column;gap:14px}' +
    '.wa-a{border-radius:22px;padding:16px 18px;background:var(--card,#0d1a10);border:1px solid var(--line3,rgba(167,248,178,.18));color:var(--text,var(--ink));animation:waIn .35s cubic-bezier(.22,.8,.24,1) both}' +
    '.wa-q{font:700 10.5px "Space Mono",ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--dim);margin:0 0 12px;display:flex;gap:8px;align-items:center}' +
    '.wa-q span{color:var(--soft);letter-spacing:.02em;text-transform:none;font:600 13px "Hanken Grotesk",sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.wa-hero{display:flex;gap:16px;align-items:center;margin:0 0 12px}' +
    '.wa-sq{flex:none;min-width:84px;height:84px;padding:0 10px;border-radius:18px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.25)}' +
    '.wa-sq b{font:800 32px/1 "Bricolage Grotesque","Hanken Grotesk",sans-serif;letter-spacing:-.02em}.wa-sq small{font:600 11.5px "Hanken Grotesk",sans-serif;opacity:.85;margin-top:4px;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.t-ok .wa-sq{background:linear-gradient(160deg,#6fcf8f,#2e8a55)}.t-bad .wa-sq{background:linear-gradient(160deg,#f08aa0,#c2455f)}' +
    '.t-warn .wa-sq{background:linear-gradient(160deg,#f5a86a,#c9632d)}.t-tp .wa-sq{background:linear-gradient(160deg,#6fd0dc,#2a8796)}.t-new .wa-sq{background:linear-gradient(160deg,#c3a1ff,#7c55d8)}' +
    '.wa-ht{min-width:0}.wa-k{font:700 10.5px "Space Mono",ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;margin-bottom:4px}' +
    '.t-ok .wa-k{color:var(--ok)}.t-bad .wa-k{color:var(--bad)}.t-warn .wa-k{color:var(--site,var(--warn))}.t-tp .wa-k{color:var(--tp)}.t-new .wa-k{color:var(--new)}' +
    '.wa-t{font:700 19px/1.25 "Bricolage Grotesque","Hanken Grotesk",sans-serif}' +
    '.wa-a p{margin:0 0 6px;font-size:14px;line-height:1.5}.wa-a p:last-child{margin-bottom:0}.wa-sub{color:var(--soft);font-size:13px !important}' +
    '.wa-h{margin:0 0 4px}.wa-code{font:400 11px "Space Mono",ui-monospace,monospace;color:var(--dim)}' +
    '.wa-yes{color:var(--ok);font-weight:700}.wa-no{color:var(--warn);font-weight:700}' +
    '.wa-pills{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}.wa-pill{padding:5px 11px;border-radius:999px;background:rgba(127,214,123,.1);border:1px solid var(--line3,var(--line));font-size:12.5px;color:var(--soft)}' +
    '.wa-pill b{color:var(--text,var(--ink))}.wa-bin{font-family:"Space Mono",monospace;font-size:11.5px;background:transparent}' +
    '.wa-list{margin:4px 0 8px;padding:0;list-style:none}.wa-list li{padding:7px 0;border-top:1px solid var(--line);font-size:13.5px}.wa-list li:first-child{border-top:0}' +
    '.wa-hr{border:0;margin:6px 0}.wa-card{margin:8px 0;padding:10px 12px;border-radius:14px;background:rgba(127,214,123,.05);border:1px solid var(--line)}' +
    '.wa-chip{display:inline-block;margin:2px 0;padding:2px 8px;border-radius:8px;border:1px solid var(--line3,var(--line));background:transparent;color:var(--acc);font:400 11.5px "Space Mono",ui-monospace,monospace;cursor:pointer}' +
    '.wa-chip:hover{background:rgba(127,214,123,.12)}' +
    '.wa-dots{display:inline-flex;gap:5px;padding:6px 0}.wa-dots i{width:7px;height:7px;border-radius:50%;background:var(--acc);animation:waD 1s ease-in-out infinite}' +
    '.wa-dots i:nth-child(2){animation-delay:.15s}.wa-dots i:nth-child(3){animation-delay:.3s}@keyframes waD{50%{opacity:.25;transform:translateY(-3px)}}' +
    '@keyframes waIn{from{opacity:0;transform:translateY(10px)}}' +
    '.wa-sh{width:100%;font:700 10px "Space Mono",monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--dim);padding:2px 4px 4px}' +
    '.wa-row small{display:block;font:700 9px "Space Mono",monospace;letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}' +
    '.wa-fl{position:fixed;z-index:80;display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:24px;background:var(--card,#0f1e14);border:1px solid var(--line3,var(--line));box-shadow:0 34px 90px -24px rgba(0,0,0,.75);max-height:min(72vh,700px);overflow:auto;animation:waIn .28s cubic-bezier(.22,.8,.24,1) both}' +
    'html[data-theme="light"] .wa-fl{background:#fff}.wa-fl[hidden]{display:none}.wa-fl .wa-stack{display:flex;flex-direction:column;gap:10px}.wa-fl .wa-a{position:relative;padding:14px;background:rgba(127,214,123,.05)}' +
    'html[data-theme="light"] .wa-fl .wa-a{background:#f6fbf6}.wa-fl .wa-a .wa-kill{position:absolute;top:10px;right:10px}' +
    '.wa-list2{display:flex;flex-direction:column;gap:2px}.wa-list2 .wa-row{display:flex;align-items:center;gap:12px;padding:8px 10px;border:0;border-radius:14px;background:transparent;color:var(--text,var(--ink));font:600 13.5px "Hanken Grotesk",sans-serif;cursor:pointer;text-align:left}' +
    '.wa-list2 .wa-row:hover,.wa-list2 .wa-row:focus-visible{background:rgba(127,214,123,.1);outline:0}' +
    '.wa-kill{width:30px;height:30px;border-radius:50%;border:1px solid var(--line3,var(--line));background:transparent;color:var(--soft);cursor:pointer;font:700 13px/1 "Hanken Grotesk",sans-serif}' +
    '.wa-ic6{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;color:#06240c;background:linear-gradient(160deg,#a9ec9f,#4fb35a)}.wa-ic6 svg{width:17px;height:17px}' +
    '.wa-row .wa-sq{min-width:34px;height:34px;border-radius:10px;padding:0}.wa-row .wa-sq b{font-size:11px}' +
    '.wa-ex{padding:8px}.wa-ex .wa-sh{padding:6px 8px 4px}' +
    '.wa-gr{display:flex;align-items:center;gap:10px;width:100%;margin:0 0 6px;padding:10px 12px;border:0;border-radius:14px;cursor:pointer;text-align:left;color:#06240c;background:linear-gradient(180deg,#a9ec9f,#6fcf6a);font:600 13.5px "Hanken Grotesk",sans-serif}' +
    '.wa-gr svg{width:17px;height:17px;flex:none}.wa-gr span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wa-gr kbd{font:700 10px "Space Mono",monospace;padding:2px 6px;border-radius:6px;background:rgba(6,36,12,.15)}' +
        /* the find box as the assistant: a sparkle, an AI badge, and a rim of green and teal that slowly flows round it */
    '.wa-find>svg{display:none !important}.wa-find{position:relative}.wa-spark{position:absolute;left:14px;top:50%;transform:translateY(-50%);width:19px;height:19px;color:var(--acc);z-index:2;pointer-events:none}.wa-spark svg{width:100%;height:100%;position:static !important;transform:none !important;display:block}' +
    '.wa-find input{padding-left:44px !important;padding-right:52px !important;position:relative;z-index:1}' +
    '.wa-aib{position:absolute;right:9px;top:50%;transform:translateY(-50%);z-index:2;padding:3px 8px;border-radius:999px;font:800 10.5px "Space Mono",monospace;letter-spacing:.08em;color:#06240c;background:linear-gradient(135deg,#c9f7c2,#6fcf6a 55%,#5cc8d6);pointer-events:none}' +
    '.wa-find input{background:#0b1c10 !important;border:1.5px solid transparent !important;background-clip:padding-box !important}' +
    '.wa-find::before{content:"";position:absolute;inset:-1.5px;border-radius:15.5px;background:linear-gradient(90deg,#2f8f4a,#a9ec9f,#5cc8d6,#2f8f4a,#a9ec9f);background-size:300% 100%;animation:waSh 4s linear infinite;z-index:0}' +
    '@keyframes waSh{to{background-position:300% 0}}html[data-theme="light"] .wa-find input{background:#fff !important}' +
    '@media (prefers-reduced-motion:reduce){.wa-find::before{animation:none}}' +
    '.wa-drop{padding:0 12px 12px}.wa-band{display:flex;align-items:center;gap:10px;margin:0 -12px;padding:12px 14px;border-radius:24px 24px 0 0;color:#fff;background:linear-gradient(120deg,#2f8f4a,#1f6b4f 55%,#245a6b)}' +
    '.wa-band b{flex:1;font:800 15px "Bricolage Grotesque",sans-serif}.wa-band b small{display:block;font:500 11.5px "Hanken Grotesk",sans-serif;opacity:.8}.wa-band .wa-ic6{background:rgba(255,255,255,.2);color:#fff}.wa-band .wa-kill{border-color:rgba(255,255,255,.35);color:#fff}' +
    '.wa-ex{border-top:3px solid transparent;background:linear-gradient(var(--card,#0f1e14),var(--card,#0f1e14)) padding-box,linear-gradient(90deg,#a9ec9f,#5cc8d6,#c49bff) border-box}html[data-theme="light"] .wa-ex{background:linear-gradient(#fff,#fff) padding-box,linear-gradient(90deg,#a9ec9f,#5cc8d6,#c49bff) border-box}' +
    '@media (prefers-reduced-motion:reduce){.wa-a,.wa-fl{animation:none}}';

  var SUG = [], host = null, fl = null, stack = null, parts = [];
  function mk(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function examples(d) {
    var s = [], word = null;
    d.items.some(function (x) { if (x.status !== 'in') return false; var t = String(x.name).split(/\s+/).filter(function (v) { return /^[a-z]{2,}\d{3,}/i.test(v); })[0]; if (t) word = t; return !!t; });
    if (word) s.push({ q: 'Do we have ' + word + '?', k: 'Stock', b: '#', t: 'ok' });
    var sn = d.items.filter(function (x) { return x.sn; }).slice(-1)[0]; if (sn) s.push({ q: 'Where is ' + sn.sn + '?', k: 'Serial', b: 'SN', t: 'tp' });
    var r = d.notes.filter(function (n) { return n.reservation_no; }).slice(-1)[0]; if (r) s.push({ q: 'What\u2019s on ' + r.reservation_no + '?', k: 'Reservation', b: 'RSV', t: 'tp' });
    var o = d.notes.filter(function (n) { return n.site_id; }).slice(-1)[0]; if (o) s.push({ q: 'What went to ' + o.site_id + '?', k: 'Site', b: 'ST', t: 'warn' });
    return s;
  }
  function rows() {
    return '<div class="wa-list2"><div class="wa-sh">\u2726 Warehouse AI \u00b7 try asking</div>' + SUG.map(function (x) {
      return '<button type="button" class="wa-row t-' + x.t + '" data-q="' + esc(x.q) + '"><span class="wa-sq"><b>' + esc(x.b) + '</b></span><span><small>' + esc(x.k) + '</small>' + esc(x.q) + '</span></button>'; }).join('') + '</div>';
  }
  function keep(el) { parts.push(el); return el; }
  function show() { if (fl && fl.hidden) { fl.hidden = false; fl.place(); } }
  function hide() { if (ex) ex.hidden = true; if (!fl) return; fl.hidden = true; stack.innerHTML = ''; }
  function ask(q) {
    q = String(q || '').trim(); if (!q) return;
    show();
    while (stack.children.length > 1) stack.lastChild.remove();
    var a = mk('div', 'wa-a', '<div class="wa-q">Asked <span>' + esc(q) + '</span></div><span class="wa-dots"><i></i><i></i><i></i></span>'); a.setAttribute('data-q', q);
    stack.insertBefore(a, stack.firstChild); stack.scrollTop = 0; if (fl) fl.scrollTop = 0;
    function done(html) {
      a.innerHTML = '<div class="wa-q">Asked <span>' + esc(q) + '</span></div>' + html;
      var k = mk('button', 'wa-kill', '\u2715'); k.type = 'button'; k.setAttribute('aria-label', 'Close this answer'); a.appendChild(k);
    }
    load().then(function (d) { done(answer(q, d)); }, function (e) { done('<p>' + esc(e.message) + '</p>'); });
  }
  function wire(root) {
    root.addEventListener('click', function (e) {
      if (e.target.closest('.wa-close')) { hide(); return; }
      var k = e.target.closest('.wa-kill'); if (k) { k.closest('.wa-a').remove(); if (!stack.children.length) hide(); else return; }
      var t = e.target.closest('[data-q]'); if (t && !t.classList.contains('wa-a')) { go_(t.getAttribute('data-q')); return; }
      var c = e.target.closest('.wa-chip'); if (c) ask(c.getAttribute('data-find'));
    });
  }
  /* THE FIND BOX IS THE ASSISTANT. Typing still shows the page's own live
     matches (#gr), with an "Ask" row on top; Enter asks. The box wears a
     sparkle, an AI badge and a glowing rim so nobody mistakes it for a plain
     search, and the answer drops down under it in a card headed
     "Warehouse AI". */
  var gq = null, ex = null, ph0 = '';
  function dropPanel() {
    fl = keep(mk('div', 'wa-fl wa-drop', '<div class="wa-band"><span class="wa-ic6">' + SPARK + '</span><b>Warehouse AI<small>answers from your own records</small></b><button type="button" class="wa-kill wa-close" aria-label="Close">\u2715</button></div>' +
      '<div class="wa-stack" aria-live="polite"></div>'));
    fl.hidden = true; document.body.appendChild(fl); stack = fl.querySelector('.wa-stack');
    fl.place = function () { var f = gq.getBoundingClientRect(), w = Math.min(640, innerWidth - 24); fl.style.width = w + 'px'; fl.style.left = Math.max(12, f.right - w) + 'px'; fl.style.top = (f.bottom + 10) + 'px'; };
  }
  function exPanel() {
    ex = keep(mk('div', 'wa-fl wa-ex')); ex.hidden = true; document.body.appendChild(ex);
    ex.place = function () { var f = gq.getBoundingClientRect(), w = Math.min(460, innerWidth - 24); ex.style.width = w + 'px'; ex.style.left = Math.max(12, f.right - w) + 'px'; ex.style.top = (f.bottom + 10) + 'px'; };
  }
  function askRow() {
    var gr = document.getElementById('gr'); if (!gr || gr.hidden) return;
    var q = gq.value.trim(); var old = gr.querySelector('.wa-gr'); if (old) old.remove(); if (!q) return;
    var r = mk('button', 'wa-gr', SPARK + '<span>Ask Warehouse AI: <b>' + esc(q) + '</b></span><kbd>\u21b5</kbd>'); r.type = 'button';
    r.addEventListener('mousedown', function (e) { e.preventDefault(); go_(q); });
    gr.insertBefore(r, gr.firstChild);
  }
  function go_(q) {
    if (!q) return; var gr = document.getElementById('gr'); if (gr) gr.hidden = true; if (ex) ex.hidden = true;
    gq.blur(); ask(q);
  }
  function build() {
    gq = document.getElementById('gq'); ph0 = gq.placeholder;
    gq.placeholder = 'Ask AI or find: \u201cdo we have RRU5909?\u201d, SN, reservation\u2026';
    var f = gq.closest('.find') || gq.parentNode; f.classList.add('wa-find');
    f.insertBefore(mk('span', 'wa-spark', SPARK), f.firstChild);
    f.appendChild(mk('span', 'wa-aib', 'AI'));
    load().then(function (d) { SUG = examples(d); });
    dropPanel(); exPanel();
    host = f;
    wire(fl); wire(ex);
  }
  function hookFind() {
    var g = gq;
    g.addEventListener('keydown', function (e) { if (e.key === 'Enter' && g.value.trim()) { e.preventDefault(); e.stopImmediatePropagation(); var q = g.value.trim(); g.value = ''; go_(q); } }, true);
    g.addEventListener('input', function () { if (ex) ex.hidden = !!g.value.trim() || !SUG.length; setTimeout(askRow, 0); });
    g.addEventListener('focus', function () { setTimeout(function () { if (!g.value.trim() && SUG.length && ex) { ex.innerHTML = rows(); ex.hidden = false; ex.place(); } askRow(); }, 0); });
  }
  function start() {
    if (document.getElementById('wa-css')) return;
    var st = mk('style'); st.id = 'wa-css'; st.textContent = CSS; document.head.appendChild(st);
    build(); hookFind();
    document.addEventListener('mousedown', function (e) {
      if (host && host.contains(e.target)) return; if (fl && fl.contains(e.target)) return; if (ex && ex.contains(e.target)) return; hide();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hide(); });
    addEventListener('resize', function () { if (fl && !fl.hidden) fl.place(); if (ex && !ex.hidden) ex.place(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  /* for the test, and for anything else that wants an answer without the box */
  window.WhAssist = { ask: function (q) { start(); ask(q); }, open: function () { start(); gq.focus(); },
    dock: function (n) { start(); build(n); }, answer: function (q, rows_) { return answer(q, index(rows_)); }, index: index };
})();
