/* solo.test.js - Solo plays a demo. It must say so, and it must keep
   saying no.

     node tools/_lib/solo.test.js

   TWO THINGS ABOUT THIS TOOL ARE EASY TO BREAK BY ACCIDENT, and one of
   them already was.

   1. NOTHING IN THE PAGE READS THE SONG YOU BRING. There is no
      decodeAudioData, no FileReader, no upload, no fetch of the file.
      SONG carries a name and a size; the mixer plays a synthesised
      loop built from oscillators. That is correct while the splitting
      server is not live - but it means the audio under your title is
      never yours, and the deck used to print YOUR song name above the
      DEMO's 96 BPM, A minor and 0:40 with the only correction a dim
      footnote below the fold. It was read, reasonably, as "my song
      came back split". So the labelling is asserted here by running
      the real code and reading what it sets, not by looking at it.

      WHEN THE SERVER LANDS this file should fail, loudly, in the first
      section - that is the point of it. Replace those assertions then;
      do not delete them to make room.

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
const code = page.replace(/\/\*[\s\S]*?\*\//g, ' ')
                 .replace(/<!--[\s\S]*?-->/g, ' ');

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

console.log('--- the page still cannot read the song you bring ---');
{
  /* each of these is how a real audio pipeline would have to start, so
     any of them appearing means the demo substitution below is no
     longer the truth and this file is out of date */
  for (const [what, re] of [
    ['decode the audio', /decodeAudioData/],
    ['read the file', /FileReader|\.arrayBuffer\(/],
    ['make a URL for it', /createObjectURL/],
    ['send it anywhere', /fetch\(|XMLHttpRequest|FormData/]
  ]) is('nothing in the page tries to ' + what, re.test(code), false);

  is('SONG only ever carries a name, a size or a link',
     [...code.matchAll(/SONG=\{([^}]*)\}/g)].every(m => !/data|buffer|url:|blob/i.test(m[1])), true);
  is('and the mixer is driven by oscillators, not by a decoded buffer',
     /AC\.createOscillator\(\)/.test(code), true);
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
