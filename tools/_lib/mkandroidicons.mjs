/* mkandroidicons.mjs - put the site's own icons into the Android shell.
 *
 *     node tools/_lib/mkandroidicons.mjs
 *
 * NO NEW ART IS DRAWN HERE. Every pixel comes from icons/, the same five
 * PNGs the website and the PWA manifest already use. All this does is
 * resize them into the buckets Android asks for, and compose the splash
 * by placing the existing mark on the existing background colour. If the
 * icon ever changes, it changes in icons/ and this is re-run.
 *
 * WHICH SOURCE GOES WHERE, AND WHY:
 *
 *   ic_launcher.png            icon-512.png
 *       The square legacy icon, used on Android 7 and below and as the
 *       fallback everywhere. It is the full design, edge to edge.
 *
 *   ic_launcher_round.png      icon-512.png
 *       The round legacy icon. Same source: the mark is already centred
 *       inside its own circle, so a circular mask takes nothing off it.
 *
 *   ic_launcher_foreground.png icon-maskable-512.png
 *       The adaptive foreground, Android 8 and up. THIS IS WHY THE
 *       MASKABLE FILE EXISTS. An adaptive icon is cropped by whatever
 *       shape the launcher likes - circle, squircle, teardrop - and only
 *       the middle 66% is guaranteed to survive. The maskable export
 *       already keeps the mark inside that safe zone, which the plain
 *       icon does not, so using icon-512 here would clip it on a round
 *       launcher.
 *
 *       The foreground is drawn at 108dp against a 72dp visible area, so
 *       the art is padded to 72/108 of the canvas and centred. That is
 *       the ratio the platform documents, not a guess.
 *
 *   splash.png                 icon-512.png on #170d10
 *       background_color from manifest.json, so the shell's first frame
 *       matches what the site paints. The mark sits at a third of the
 *       shorter side, which is the usual restraint for a splash.
 *
 * The adaptive background stays a flat colour in values/ic_launcher_background.xml,
 * set to the same #170d10. A flat background is what the shape masks are
 * designed around, and it is the manifest's own colour, not a new one.
 */

import fs from 'fs';
import path from 'path';
import url from 'url';
import sharp from 'sharp';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const ICONS = path.join(ROOT, 'icons');
const RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');

if (!fs.existsSync(RES)) {
  console.error('No android/app/src/main/res - run `npm run android:add` first.');
  process.exit(1);
}

/* The background colour is read from the manifest rather than typed here,
   so the splash and the site cannot drift apart. */
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const BG = manifest.background_color || '#170d10';
const rgb = {
  r: parseInt(BG.slice(1, 3), 16),
  g: parseInt(BG.slice(3, 5), 16),
  b: parseInt(BG.slice(5, 7), 16),
  alpha: 1,
};

/* dp sizes per density bucket. mdpi is 1x and the rest follow it. */
const DENSITY = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const LAUNCHER_DP = 48;   // the legacy icon
const ADAPTIVE_DP = 108;  // the adaptive foreground canvas
const SAFE = 72 / 108;    // the part of it a launcher is guaranteed to show

const square = path.join(ICONS, 'icon-512.png');
const maskable = path.join(ICONS, 'icon-maskable-512.png');
for (const f of [square, maskable]) {
  if (!fs.existsSync(f)) { console.error('missing source icon: ' + f); process.exit(1); }
}

let written = 0;
const put = async (dir, name, buf) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf);
  written++;
};

for (const [bucket, scale] of Object.entries(DENSITY)) {
  const dir = path.join(RES, 'mipmap-' + bucket);
  const legacy = Math.round(LAUNCHER_DP * scale);
  const canvas = Math.round(ADAPTIVE_DP * scale);
  const inner = Math.round(canvas * SAFE);

  const sq = await sharp(square).resize(legacy, legacy, { fit: 'cover' }).png().toBuffer();
  await put(dir, 'ic_launcher.png', sq);
  await put(dir, 'ic_launcher_round.png', sq);

  /* the maskable art, shrunk to the safe area and centred on a transparent
     108dp canvas - the launcher supplies the background behind it */
  const art = await sharp(maskable).resize(inner, inner, { fit: 'cover' }).png().toBuffer();
  const fg = await sharp({
    create: { width: canvas, height: canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{ input: art, gravity: 'centre' }]).png().toBuffer();
  await put(dir, 'ic_launcher_foreground.png', fg);
}

/* Splash. Capacitor's template ships portrait and landscape drawables per
   density; each gets the mark centred on the background colour at a third
   of the shorter side. */
const SPLASH = [
  ['drawable', 480, 800], ['drawable-port-mdpi', 320, 480], ['drawable-port-hdpi', 480, 800],
  ['drawable-port-xhdpi', 720, 1280], ['drawable-port-xxhdpi', 960, 1600], ['drawable-port-xxxhdpi', 1280, 1920],
  ['drawable-land-mdpi', 480, 320], ['drawable-land-hdpi', 800, 480], ['drawable-land-xhdpi', 1280, 720],
  ['drawable-land-xxhdpi', 1600, 960], ['drawable-land-xxxhdpi', 1920, 1280],
];
for (const [dir, w, h] of SPLASH) {
  const mark = Math.round(Math.min(w, h) / 3);
  const art = await sharp(square).resize(mark, mark, { fit: 'contain' }).png().toBuffer();
  const img = await sharp({ create: { width: w, height: h, channels: 4, background: rgb } })
    .composite([{ input: art, gravity: 'centre' }]).png().toBuffer();
  await put(path.join(RES, dir), 'splash.png', img);
}

/* the adaptive background colour, and the status bar, from the manifest */
const colours = path.join(RES, 'values', 'ic_launcher_background.xml');
fs.writeFileSync(colours,
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  '<!-- from manifest.json background_color - not a new colour -->\n' +
  '<resources>\n    <color name="ic_launcher_background">' + BG + '</color>\n</resources>\n');
written++;

console.log('wrote ' + written + ' files into android/app/src/main/res');
console.log('  launcher + round:  icons/icon-512.png');
console.log('  adaptive foreground: icons/icon-maskable-512.png, padded to the 72/108 safe area');
console.log('  splash: icons/icon-512.png on ' + BG + ' (manifest.json background_color)');
