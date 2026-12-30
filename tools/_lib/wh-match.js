/* wh-match.js - ONE WAY TO MATCH TYPED WORDS AGAINST A WAREHOUSE ROW.

   Two surfaces read the same box. The list that drops down while you type
   lives in warehouse.js; the answer you get when you press Enter lives in
   assist.js. They used to match words differently, and the difference was
   not subtle:

     typed                 the list said      Enter said
     RRU5909               found it           found it
     Do we have RRU5909?   Nothing matches    found it

   RRU5909 was on the shelf under two codes, 24 and 3, so the list said
   "Nothing matches" about 27 units Sithara owns. (Those two figures are
   the derived Left, confirmed against the live table. Raw item-row sums
   for the same two codes are 44 and 22, and quoting those as stock is a
   separate mistake this project has already made twice.)

   The list was doing ONE substring test with the whole typed string -
   `[sn,code,name,...].join(' ').includes('do we have rru5909')` - so every
   sentence missed, and the box answered "Nothing matches." about material
   that was sitting on the shelf. That is the same failure as a stock figure
   that is confidently wrong: the reader has no reason to doubt it.

   So the rule lives here, once, and both of them call it. They cannot drift
   apart again, not because someone keeps them in step but because there is
   only one of them.

   THE RULE
     - fold the typed text to letters and digits only, lower case, so
       "RRU 5909", "rru-5909" and "RRU_5909" are one word
     - throw away the question words - do, we, have, what, where, how many
     - what is left are TERMS, and EVERY term must appear somewhere in the
       row. Order does not matter, so "red colour tape", "colour tape red"
       and "tape red" all reach the same row
     - a term ending in s also matches without it, so "tapes" finds "Tape"
       and "ties" finds "Tie"
     - a term under three characters is dropped rather than failed: it would
       match most of the warehouse, and a term that matches everything
       narrows nothing

   NEAR MISSES are the other half. Ask for RRU5908 when the warehouse holds
   5909, 5903 and 5910 and the honest answer is not "nothing" - it is "we do
   not have that one; did you mean one of these?" near() is what finds them,
   by edit distance against the words the row names are built from.

   No network, no model, no page: plain strings in, plain answers out.

   ---------------------------------------------------------------
   WHAT IS TESTED HERE, AND WHAT IS NOT. READ BEFORE TRUSTING IT.
   ---------------------------------------------------------------

   THE LOGIC IS TESTED. wh-match.test.js holds 42 assertions against
   invented fixtures, and they cover the rule above: word order, plurals,
   punctuation, every-term-must-be-there, the three-character floor, near
   misses, and the chip labels.

   WHETHER IT MATCHES THE REAL WAREHOUSE IS UNTESTED. It shipped on
   30 Dec 2026 with the warehouse at zero rows - every item, line and note
   had been deleted that day before re-entry - so there was no real
   material to point it at. Not one of its claims about actual stock has
   been checked against actual stock.

   That gap is specific, and it is the one that matters: the fixtures were
   written by the same hand that wrote the rule, so of course they agree.
   What nobody has checked is whether the words Sithara's crews type
   resemble the names in wh_items. "red tape" only reaches "Colour Tape -
   Red" if the row is really called that. These are different claims, and
   only the first has evidence.

   FOUR CHECKS, THE FIRST THING TO RUN ONCE THERE IS DATA AGAIN.
   Type each into "Ask the warehouse" on the warehouse page:

     1. Do we have RRU7709      must FIND it
     2. rru 7709                must FIND it
     3. red tape                must reach "Colour Tape - Red"
     4. anything not stocked    must offer near misses, not a dead end

   Record what the box actually shows, word for word. "Seemed to work" is
   not a result. If one fails, this file is wrong and the box is once again
   saying something false about the shelf - which is the whole reason it
   was written.

   Until those four have been run, describe this as tested logic and
   untested behaviour, and do not call it verified. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WhMatch = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* The words a question is made of rather than the words it is about.
     Every one of these is here because it appears in how people actually
     ask - "do we have", "how much is left", "where is it" - and none of
     them narrows anything. This is a list of QUESTION words; it is not an
     exemption list, and no material name belongs in it. */
  var STOP = {};
  ('do does did we i you have has had is are was were be been the a an of on in at to for from with by and or ' +
   'what whats where who whom when why how many much any some all our their its it this that these those them ' +
   'show tell list find give get got need want please about left stock available balance hand qty quantity ' +
   'item items thing things there here now today currently still yet also just only more less than ' +
   'can could would should do_we warehouse'
  ).split(/\s+/).forEach(function (w) { if (w) STOP[w] = 1; });

  /* Letters and digits, nothing else. A warehouse name is full of
     separators that nobody types the same way twice - HUA_RRU5909_2100MHz,
     Jumper_1/2"_4.3-10M, Colour Tape - Red - and the separator is never the
     thing being asked about. */
  function squash(v) { return String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9]+/g, ''); }

  /* The words of a name, kept whole: HUA_RRU5909_2100MHz_60W*2 gives
     hua, rru5909, 2100mhz, 60w, 2. Letters and digits stay together,
     because rru5909 is one thing and splitting it would lose the only
     word anybody searches by. */
  function words(v) {
    return String(v == null ? '' : v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  }

  var FLOOR = 3;

  /* The terms a question is actually about. Each carries the word as typed
     (t) and, where it ends in s, the singular (alt) - either may match. */
  function terms(q) {
    var out = [], seen = {};
    words(q).forEach(function (w) {
      if (STOP[w]) return;
      var t = squash(w);
      if (t.length < FLOOR || seen[t]) return;
      seen[t] = 1;
      out.push({ t: t, alt: t.length > FLOOR && /s$/.test(t) ? t.slice(0, -1) : null });
    });
    /* TWO WORDS WRITTEN APART ARE TRIED TOGETHER. "RRU 5909" and "OBN 0004"
       are one identifier typed with a space in it, and neither half alone is
       what was meant. The pair is an extra term to try, never a required
       one, so it can only find things - it cannot make a question fail. */
    var w = words(q).filter(function (x) { return !STOP[x]; });
    for (var i = 0; i < w.length - 1; i++) {
      var j = squash(w[i] + w[i + 1]);
      if (j.length >= FLOOR && !seen[j]) { seen[j] = 1; out.push({ t: j, alt: null, pair: true }); }
    }
    return out;
  }

  function has(term, hay) {
    return hay.indexOf(term.t) > -1 || (term.alt != null && hay.indexOf(term.alt) > -1);
  }

  /* EVERY required term, in any order. The pair terms are the ones that may
     miss: they are a guess at what two typed words meant together. */
  function hit(ts, text) {
    var hay = squash(text), need = ts.filter(function (t) { return !t.pair; });
    if (!need.length) return false;
    for (var i = 0; i < need.length; i++) if (!has(need[i], hay)) return false;
    return true;
  }

  /* How well, for putting the likeliest first. A term that is the whole of
     a word in the name beats one buried inside a longer word, and a term
     that starts the name beats one in the middle. Nothing here decides
     WHETHER a row matches - hit() does that - so a change of ranking can
     never make a row that is there disappear. */
  function score(ts, text) {
    var hay = squash(text), ws = words(text), s = 0;
    ts.forEach(function (term) {
      var t = term.t;
      if (!has(term, hay)) return;
      s += t.length;
      if (ws.indexOf(t) > -1 || (term.alt && ws.indexOf(term.alt) > -1)) s += 12;
      if (hay.indexOf(t) === 0) s += 6;
      if (term.pair) s += 4;
    });
    return s;
  }

  /* Edit distance, capped: anything past the cap is not a near miss and the
     exact number stops mattering. */
  function dist(a, b, cap) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > cap) return cap + 1;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      var best = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < best) best = cur[j];
      }
      if (best > cap) return cap + 1;
      prev = cur.slice();
    }
    return prev[b.length];
  }

  /* WHAT YOU MIGHT HAVE MEANT. Given a word the warehouse does not hold and
     the words it does, the ones close enough to be the same thing typed
     wrong. Tight on purpose: the first two characters must agree and the
     words must be a similar length, so RRU5908 reaches RRU5909 and RRU5903
     without also reaching every five-character word in the building.

     It returns them nearest first and says how far each is, because the
     caller has to be able to say "did you mean" rather than "here is your
     answer" - a near miss is a question, not a result. */
  function near(word, vocabulary, limit) {
    var w = squash(word);
    if (w.length < 4) return [];
    var cap = w.length <= 5 ? 1 : 2, out = [], seen = {};
    (vocabulary || []).forEach(function (v) {
      var c = squash(v);
      if (!c || c === w || seen[c]) return;
      if (c.slice(0, 2) !== w.slice(0, 2)) return;
      if (Math.abs(c.length - w.length) > 1) return;
      var d = dist(w, c, cap);
      if (d > cap) return;
      seen[c] = 1;
      out.push({ word: v, d: d });
    });
    out.sort(function (a, b) { return a.d - b.d || String(a.word).localeCompare(String(b.word)); });
    return limit ? out.slice(0, limit) : out;
  }

  /* WHAT TELLS THEM APART. When several rows answer a question equally well
     the box asks back rather than printing a card each - and a question is
     only useful if the options differ on screen. Three chips reading

       HUA_RRU5909_2100MHz_60W*2_4.3-10F*2
       HUA_RRU5909_Multi-Mode_900MHz(2*60W)
       HUA_RRU5903_850MHz_60W*2_4.3-10F*2

     ask the reader to diff three strings by eye, which is the work the box
     was supposed to do. So the words every name shares are taken out and
     only what differs is offered:  2100MHz · Multi-Mode 900MHz · RRU5903 850MHz.

     The shared part is not thrown away - common() hands it back so it can
     head the question. Nothing is hard-coded: the labels come from the names
     in front of it, so a set this has never seen still reduces correctly. */
  function split(names) {
    var lists = names.map(words);
    var shared = (lists[0] || []).filter(function (w) {
      return lists.every(function (l) { return l.indexOf(w) > -1; });
    });
    /* with one name there is nothing to tell apart, and names that are all
       the same word have nothing left once the shared part is removed */
    var labels = names.map(function (n, i) {
      if (lists.length < 2) return String(n);
      var kept = String(n).split(/([^a-z0-9]+)/i).filter(function (p, k) {
        return k % 2 === 0 ? shared.indexOf(p.toLowerCase()) < 0 : false;
      }).filter(Boolean);
      return kept.length ? kept.join(' ') : String(n);
    });
    return { labels: labels, shared: shared };
  }
  function distinguish(names) { return split(names).labels; }
  function common(names) {
    var s = split(names).shared;
    /* in the order the first name says them, so it reads like a name */
    return s.join(' ');
  }

  return { squash: squash, words: words, terms: terms, hit: hit, score: score,
           near: near, dist: dist, distinguish: distinguish, common: common,
           STOP: STOP, FLOOR: FLOOR };
}));
