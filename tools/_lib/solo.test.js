/* solo.test.js - Solo plays the parts you bring. It must play THOSE,
   it must not claim a download it cannot make, and it must keep
   saying no.

     node tools/_lib/solo.test.js

   THREE THINGS ABOUT THIS TOOL ARE EASY TO BREAK BY ACCIDENT, and two
   of them already were.

   1. THE PART THAT PLAYS MUST BE THE FILE THAT WAS LOADED. This
      section used to assert the exact opposite - that nothing in the
      page could read a file at all - because for a long time nothing
      could: SONG carried a name and a size, and the mixer played a
      synthesised loop under whatever you dropped. It said that when
      the real thing landed this section should fail loudly rather
      than be quietly deleted. It did, on 13 Dec 2026, when Solo
      stopped pretending to split and became a stem player. These are
      its replacements, and they run the real playStems with stub
      nodes so that what is checked is which buffer reaches which
      lane, not what the source code looks like.

      THE HALF THAT HAS NOT CHANGED is that nothing is uploaded. A
      file is decoded in the page and never sent anywhere, and the
      assertions below still say so.

   2. THE YOUTUBE AND SPOTIFY REFUSALS STAY. They have been asked about
      and the answer is no: YouTube does not permit its audio to be
      taken out and Spotify's is DRM-protected. There is no downloader,
      no proxy, no yt-dlp, no "paste the audio URL" field, and the
      wording is not softened into something that implies a way round.
      Each refusal names the supported path instead - your own master,
      or your own video out of YouTube Studio. This section exists so
      that a later edit has to be deliberate. */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SOLO = path.join(ROOT, 'tools', 'solo', 'index.html');
const page = fs.readFileSync(SOLO, 'utf8').replace(/\r/g, '');
/* COMMENTS ARE PROSE ABOUT WHAT THE CODE DOES NOT DO, and must not be
   read as code that does it. The block in openMixer explaining the
   demo substitution says the words decodeAudioData and FileReader in
   order to say that there are none, and the first section below looks
   for exactly those words. Run against the raw page it passed its own
   documentation and failed. */
/* JS COMMENTS ARE STRIPPED ONLY INSIDE <script>, which is the second
   half of the same lesson. Run over the whole file this opened a
   comment inside accept="audio/*,video/*" - that attribute contains
   the characters that start one - and closed it again at the first
   comment-end further down, swallowing everything in between. The upload guards below were
   reading a string with a hole in it and passing on the hole. */
const code = page.replace(/<!--[\s\S]*?-->/g, ' ')
                 .replace(/<script[\s\S]*?<\/script>/g,
                          m => m.replace(/\/\*[\s\S]*?\*\//g, ' '));

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log('  ok   ' + name); return; }
  fail++; console.log('FAIL ' + name + '\n  got  ' + a + '\n  want ' + b);
};
const grab = (re, what) => {
  const m = page.match(re);
  if (!m) { console.log('FAIL could not lift ' + what + ' out of the page'); process.exit(1); }
  return m[0];
};

console.log('--- the page reads the parts you bring ---');
{
  for (const [what, re] of [
    ['decodes the audio', /decodeAudioData/],
    ['reads the file off disk', /\.arrayBuffer\(/],
    ['takes more than one at a time', /id="file"[^>]*\bmultiple\b/],
    ['is as long as its longest part', /LEN=Math\.max\(\.\.\.STEMS\.map\(x=>x\.buffer\.duration\)\)/]
  ]) is('the page ' + what, re.test(code), true);

  /* THE PART THAT DID NOT CHANGE. Reading a file in the page is not the
     same as sending it, and the second is still never done. */
  /* THE NO-UPLOAD GUARDS, UNCHANGED. These are the ones that matter and
     not one of them moves. */
  for (const [what, re] of [
    ['send it anywhere', /fetch\(|XMLHttpRequest|FormData|sendBeacon|new WebSocket/],
    ['post a form', /\.submit\(|<form/],
    ['open a worker off a URL', /importScripts|new Worker\(/]
  ]) is('nothing in the page tries to ' + what, re.test(code), false);

  /* createObjectURL USED TO BE ASSERTED ABSENT, and that assertion has
     to go - not because it became inconvenient, but because it was
     never the thing being guarded. It was a proxy for "no upload" back
     when the three download buttons only called toast(). They write
     real files now, which a Blob URL on an <a download> is the only way
     to do, so absence would mean the buttons are fake again.

     Replaced with the narrower thing it was standing in for: the handle
     is made from a Blob built in this page, it is attached to a
     download anchor, and it is released afterwards. The sending guards
     above are what stop an upload, and they are untouched. */
  is('the page makes a local handle for a download', /createObjectURL/.test(code), true);
  is('out of a Blob it built here, not a remote address',
     /URL\.createObjectURL\(\s*(blob|b)\s*\)/.test(code), true);
  is('it is attached to an anchor that downloads', /a\.download\s*=/.test(code), true);
  is('and it is released again', /revokeObjectURL/.test(code), true);

  is('SONG still only ever carries a name, a size or a link',
     [...code.matchAll(/SONG=\{([^}]*)\}/g)].every(m => !/data|buffer|url:|blob/i.test(m[1])), true);
  is('and the demo is still the oscillators, for a mix with no parts',
     /AC\.createOscillator\(\)/.test(code), true);
}

console.log('\n--- and the part that plays is the file that was loaded ---');
{
  /* the real playStems, run with stub nodes: what is asserted is which
     decoded buffer reaches which lane's gain, which is the one thing
     that would be wrong if the lanes were ever built from the wrong
     list or paired by position against a different order */
  const src = grab(/function playStems\(\)\{[\s\S]*?\n\}/, 'playStems');
  const call = (pos, SPEED, KEY) => {
    const AC = { currentTime: 10, createBufferSource() {
      const o = { buffer: null, playbackRate: { value: 1 },
                  connect(d) { o.dest = d; },
                  start(w, off) { o.when = w; o.off = off; o.started = true; } };
      return o; } };
    const STEMS = [
      { id: 'stem0', buffer: { duration: 30, tag: 'vocals.wav' } },
      { id: 'stem1', buffer: { duration: 30, tag: 'drums.wav' } },
      { id: 'stem2', buffer: { duration: 2,  tag: 'shaker.wav' } }
    ];
    const nodes = { stem0: { g: 'gain0' }, stem1: { g: 'gain1' }, stem2: { g: 'gain2' } };
    const out = {};
    new Function('AC', 'STEMS', 'nodes', 'SPEED', 'KEY', 'pos', 'out',
      'let SRCN=[], t0=0, playing=false;' +
      'const RATE=()=>SPEED*Math.pow(2,KEY/12);' +
      'function stopSrc(){ SRCN=[]; }' +
      src +
      'playStems(); out.t0=t0; out.playing=playing; out.srcs=SRCN; out.stems=STEMS;'
    )(AC, STEMS, nodes, SPEED, KEY, pos, out);
    return out;
  };

  const r = call(1, 1, 0);
  is('one source for each part', r.srcs.length, 3);
  is('and each one carries that part\u2019s own decoded buffer',
     r.srcs.map(x => x.buffer && x.buffer.tag), ['vocals.wav', 'drums.wav', 'shaker.wav']);
  is('it is the same object that was decoded, not a copy of the name',
     r.srcs.every((x, i) => x.buffer === r.stems[i].buffer), true);
  is('each part is wired to its own lane, so none is heard on another',
     r.srcs.map(x => x.dest), ['gain0', 'gain1', 'gain2']);
  is('all three are actually started', r.srcs.every(x => x.started), true);
  is('each starts at the position the transport is at',
     r.srcs.map(x => x.off), [1, 1, 1]);
  is('and the page is playing afterwards', r.playing, true);

  /* a part shorter than the playhead has nothing left to play, and
     start(when, offsetPastTheEnd) throws in Chrome rather than being
     ignored, which would take the whole mix down with it */
  const late = call(4, 1, 0);
  is('a part that has already ended is not started past its end',
     late.srcs.map(x => !!x.started), [true, true, false]);

  /* speed and key are one rate on a buffer, and the page says so */
  is('at normal speed in the written key the rate is 1',
     call(0, 1, 0).srcs[0].playbackRate.value, 1);
  is('half speed halves it', call(0, 0.5, 0).srcs[0].playbackRate.value, 0.5);
  is('and twelve semitones doubles it',
     +call(0, 1, 12).srcs[0].playbackRate.value.toFixed(6), 2);
  is('the page admits the two move together rather than implying they do not',
     /SPEED AND KEY MOVE TOGETHER ON REAL STEMS/.test(page), true);
}

console.log('\n--- a lane is named, and typed, from its own filename ---');
{
  const t = new Function('return ' + grab(/const titleOf=n=>\{[\s\S]*?\n  return t \? t\[0\]\.toUpperCase\(\)\+t\.slice\(1\) : 'Part'; \};/, 'titleOf')
    .replace(/^const titleOf=/, '').replace(/;$/, ''))();
  is('vocals.wav becomes Vocals', t('vocals.wav'), 'Vocals');
  is('lead_vox_v3.wav loses the underscores and the take number',
     t('lead_vox_v3.wav'), 'Lead vox');
  is('a file with nothing left in its name still gets a label',
     t('stems.wav'), 'Part');

  const rolesSrc = grab(/const ROLES=\[[\s\S]*?\n\];/, 'the ROLES table');
  /* the real rolesOf, not a copy of it written here - a copy passed
     while the page itself still answered 'other' for gtr_DI_v3.wav */
  const rofSrc = grab(/const rolesOf=n=>\{[\s\S]*?return \['other'\]; \};/, 'rolesOf');
  const ro = new Function(rolesSrc + '\n' + rofSrc + '\nreturn rolesOf;')();
  is('vocals.wav is a vocal', ro('vocals.wav'), ['lead', 'harm']);
  is('backing_vocals.wav is read as harmony, not as a lead',
     ro('backing_vocals.wav'), ['harm']);
  is('drums.wav covers the whole kit, so No drums silences it',
     ro('drums.wav'), ['kick', 'snare', 'hats', 'toms']);
  is('gtr_DI_v3.wav is a guitar, so Practise guitar can remove it',
     ro('gtr_DI_v3.wav'), ['guitar']);
  is('a name nothing recognises is other, which no instrument mix touches',
     ro('track_07.wav'), ['other']);
}

console.log('\n--- so the deck has to say whose audio it is ---');
{
  /* the real labelling block, run with stubbed elements, so these are
     the strings the page actually sets and not a reading of the source */
  const src = grab(/const mine = SONG\.kind !== 'demo';[\s\S]*?\$\('#demoNote'\)\.style\.display='';/,
                   'the labelling block');
  const run = kind => {
    const el = {};
    const $ = sel => el[sel] || (el[sel] = { textContent: '', innerHTML: '', style: {} });
    const SONG = { kind, title: 'Sample Song One', sub: kind === 'demo'
      ? 'Emortia · demo song · 96 BPM · A minor' : '4.1 MB' };
    const esc = s => String(s).replace(/[&<>"]/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    new Function('$', 'SONG', 'esc', 'n', src)($, SONG, esc, 10);
    const tags = [...($('#mTags').innerHTML.matchAll(/<span class="([^"]*)">([^<]*)<\/span>/g))]
      .map(m => (m[1] ? m[1] + '|' : '') + m[2]);
    return { eye: $('#mEye').textContent, title: $('#mTitle').textContent,
             sub: $('#mSub').textContent, tags,
             bar: $('#demoBar').style.display, barText: $('#demoBar').innerHTML,
             note: $('#demoNote').style.display };
  };

  const d = run('demo');
  is('asked for the demo, the deck is the demo and nothing is flagged', d.eye, 'Split into 10 parts');
  is('it is titled as the demo', d.title, 'Sample Song One');
  is('its numbers are offered plainly', d.tags, ['96 BPM', 'A MINOR', '0:40', 'STEREO · 44.1 KHZ']);
  is('and no warning band appears, because the demo IS what was asked for', d.bar, 'none');

  for (const kind of ['audio', 'video', 'link']) {
    const r = run(kind);
    is('a ' + kind + ': the eyebrow says the audio is the demo\'s',
       r.eye, 'Demo audio – your song is not split yet');
    is('a ' + kind + ': your song keeps its own title', r.title, 'Sample Song One');
    is('a ' + kind + ': the line under it says which song you are hearing',
       /^You are hearing Emortia’s demo song, not this file – /.test(r.sub), true);
    is('a ' + kind + ': the numbers are labelled as the demo\'s before they are read',
       r.tags[0], 'warn|DEMO AUDIO');
    is('a ' + kind + ': and 44.1 KHZ is not claimed about a file nobody opened',
       r.tags.join(','), 'warn|DEMO AUDIO,96 BPM,A MINOR,0:40');
    is('a ' + kind + ': the band is shown', r.bar, 'flex');
    is('a ' + kind + ': it names your file and says it was not split',
       /Sample Song One<\/b> has not been split\.|<b>Sample Song One has not been split\.<\/b>/.test(r.barText), true);
    is('a ' + kind + ': and that nothing was uploaded',
       /nothing was uploaded and this file was never read/.test(r.barText), true);
  }

  is('the title is escaped on its way into the band',
     /esc\(SONG\.title\)/.test(src), true);
  is('the footnote is shown either way, demo or not',
     [run('demo').note, run('audio').note], ['', '']);
}

console.log('\n--- and the notice under the mixer stays until a server is wired ---');
{
  const m = page.match(/id="demoNote"[^>]*>([^<]*)</);
  is('it is still there', !!m, true);
  is('it still says the demo is what is played here',
     /demo song is played live in your browser/.test(m && m[1]), true);
  is('and that real songs are split on the server',
     /split on Emortia's server/.test(m && m[1]), true);
}

console.log('\n--- the three save buttons hand over something real, or nothing ---');
{
  /* THE WHOLE REASON THIS SECTION EXISTS. All three buttons used to
     call toast() and write no file: the page said "Downloading this
     mix as WAV" and nothing was ever saved. So the first thing to
     assert is that the toast-only handlers are gone. */
  for (const dead of [
    /dlMix'\)\.onclick=\(\)=>toast/,
    /dlAll'\)\.onclick=\(\)=>toast/,
    /\.dl'\)\.onclick=\(\)=>toast/
  ]) is('no button is wired straight to a toast any more', dead.test(code), false);

  for (const [what, re] of [
    ['renders the mix for real', /OfflineAudioContext/],
    ['writes a RIFF/WAVE header itself', /RIFF[\s\S]{0,200}WAVE/],
    ['zips the parts with a real CRC', /0xEDB88320/],
    ['writes the zip local header', /0x04034b50/],
    ['and the central directory and its end', /0x02014b50/]
  ]) is('the page ' + what, re.test(code), true);

  /* THE MIX IS RENDERED AT THE DESK'S SETTINGS, not at defaults. A
     file that ignores the mute you just pressed is a wrong file, not
     a missing feature. */
  const rm = grab(/async function renderMix\(\)\{[\s\S]*?\n\}/, 'renderMix');
  for (const [what, re] of [
    ['mute', /L\.mute/], ['solo', /L\.solo/], ['volume', /L\.vol/],
    ['pan', /L\.pan/], ['the master fader', /mvol/], ['speed and key', /RATE\(\)/]
  ]) is('the rendered mix honours ' + what, re.test(rm), true);
  is('and it writes nothing when every part is muted', /if\(!heard\) return null/.test(rm), true);

  /* A BUTTON THAT CANNOT DO ITS JOB IS DISABLED AND SAYS WHY. The demo
     is synthesised note by note and has no files behind it, so there
     is nothing to zip and no part to hand back. Lifted and run, not
     read: the page's own function, with the DOM stubbed. */
  const src = grab(/function paintSaves\(\)\{[\s\S]*?\n\}/, 'paintSaves');
  const run = hasStems => {
    const mk = () => ({ disabled: null, title: null });
    const btn = { '#dlMix': mk(), '#dlAll': mk() };
    const lanes = [mk(), mk()];
    const fn = new Function('STEMS', '$', '$$', src + '\nreturn paintSaves;')(
      hasStems ? [{ id: 'stem0' }] : null,
      sel => btn[sel] || null,
      () => lanes);
    fn();
    return { mix: btn['#dlMix'], all: btn['#dlAll'], lanes };
  };

  const demo = run(false);
  is('with no files, the mix button is disabled', demo.mix.disabled, true);
  is('with no files, the zip button is disabled', demo.all.disabled, true);
  is('and every lane button with it', demo.lanes.map(b => b.disabled), [true, true]);
  is('each one saying why, not just going grey',
     [demo.mix, demo.all, ...demo.lanes].every(b => /demo/i.test(b.title) && b.title.length > 20), true);

  const real = run(true);
  is('with files, the mix button is live', real.mix.disabled, false);
  is('with files, the zip button is live', real.all.disabled, false);
  is('and so is every lane button', real.lanes.map(b => b.disabled), [false, false]);
  is('and the reason is replaced, not left behind',
     [real.mix, real.all, ...real.lanes].every(b => !/demo/i.test(b.title)), true);
}

console.log('\n--- YouTube and Spotify: still no, and still no way round ---');
{
  const sites = grab(/const SITES\s*=\s*\[[\s\S]*?\n\];/, 'the SITES table');
  /* only the table's own rows - the paragraph above them is a comment
     INSIDE the array and mentions both services by name. And the
     patterns in those rows are regex source, so 'spotify\\.com' in the
     file is spotify, a backslash, a dot, com: matching it with /\\./
     finds nothing. Match the bare name. */
  const rows = sites.split('\n').filter(l => /^\s*\[\//.test(l));
  const row = re => rows.find(l => re.test(l)) || '';

  const yt = row(/youtu/i);
  const sp = row(/spotify/i);
  is('YouTube is in the table', !!yt, true);
  is('and it is a refusal, not a route', /,'no',/.test(yt), true);
  is('it says YouTube does not permit the audio to be taken out',
     /permit its audio to be taken out/.test(yt), true);
  is('and it names the supported path, YouTube Studio',
     /YouTube Studio/.test(yt), true);

  is('Spotify is in the table', !!sp, true);
  is('and it is a refusal too', /,'no',/.test(sp), true);
  is('it says the audio is DRM-protected', /DRM-protected/.test(sp), true);
  is('and it names the supported path, your own master',
     /drop the master you sent your distributor/.test(sp), true);

  const st = row(/deezer/i);
  is('Apple, Deezer and Tidal are in the table too', !!st, true);
  is('and they are refused as well', /,'no',/.test(st), true);
  is('every row that is not a refusal is one you can actually give it a file from',
     rows.filter(l => !/,'no',/.test(l)).length, rows.length - 3);

  /* the refusal is only worth anything if nothing else in the page
     quietly provides the same result */
  for (const [what, re] of [
    ['a downloader', /yt-?dlp|youtube-?dl|ytdl|pytube/i],
    ['a proxy or a CORS hop', /corsproxy|allorigins|cors-anywhere|\/proxy\?/i],
    ['a pipe to an extractor service', /y2mate|savefrom|ssyoutube|cobalt\.tools/i],
    ['a paste-the-audio-URL escape hatch', /googlevideo\.com|videoplayback/i]
  ]) is('no ' + what + ' anywhere in the page', re.test(code), false);

  is('nor does the copy hedge the refusal into a maybe',
     /for now|at the moment|not yet supported|coming soon/i.test(
       [yt, sp].join('\n')), false);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
