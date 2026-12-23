// Darkens scans the way phone photos are dark, cleans them with scanclean and reads them with the tesseract command
// line tool: character error rate before and after, and the time cleanScan takes.
//
//   npx tsc -b packages/scanclean
//   node packages/scanclean/bench/ocr.mjs <folder> [--png <folder for the pictures>]
//
// <folder> holds manifest.json ({ files: [{ file, lang, text }] }) and one-page PDFs that each contain one JPEG.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { cleanScan } from '../dist/index.js';

const [folder, flag, pngFolder] = process.argv.slice(2);
if (!folder || (flag && (flag !== '--png' || !pngFolder))) {
  console.error('Usage: node ocr.mjs <folder> [--png <folder for the pictures>]');
  process.exit(1);
}

/** The light at (x, y), both 0..1, as a share of full light, per colour channel. */
const LIGHTS = {
  even: () => [1, 1, 1],
  side: (x) => Array(3).fill(1 - 0.45 * x),
  corner: (x, y) => Array(3).fill(1 - 0.6 * Math.max(0, 1 - Math.hypot(1 - x, 1 - y) / 1.1)),
  band: (x, y) => Array(3).fill(1 - 0.5 / (1 + Math.exp((-6 * (x + y * 0.6 - 0.7)) / 0.12))),
  dim: (x, y) => Array(3).fill(0.55 - 0.2 * y),
  lamp: (x) => [1 - 0.15 * x, 0.92 - 0.3 * x, 0.75 - 0.35 * x],
};

let seed = 7;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

function darken({ width, height, data }, light) {
  const out = new Uint8ClampedArray(data.length).fill(255);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const share = light(x / width, y / height);
      const noise = (random() - 0.5) * 10;
      for (let c = 0; c < 3; c++) out[i + c] = data[i + c] * share[c] * 0.96 + noise;
    }
  }
  return { width, height, data: out };
}

function toPng({ width, height, data }) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const pixels = context.createImageData(width, height);
  pixels.data.set(data);
  context.putImageData(pixels, 0, 0);
  return canvas.toBuffer('image/png');
}

const plain = (text) => text.normalize('NFKC').replace(/\s+/g, '').replace(/[’‘]/g, "'");

function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    previous = current;
  }
  return previous[b.length];
}

const work = mkdtempSync(join(tmpdir(), 'scanclean-'));
if (pngFolder) mkdirSync(pngFolder, { recursive: true });

function errorRate(png, { lang, text }) {
  const file = join(work, 'page.png');
  writeFileSync(file, png);
  const read = execFileSync('tesseract', [file, 'stdout', '-l', lang], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return (100 * distance(plain(text), plain(read))) / plain(text).length;
}

const installed = execFileSync('tesseract', ['--list-langs'], { encoding: 'utf8' }).split('\n');
const { files } = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
const totals = {};
for (const entry of files.filter((f) => installed.includes(f.lang))) {
  const pdf = readFileSync(join(folder, entry.file));
  const jpeg = await loadImage(pdf.subarray(pdf.indexOf(Buffer.from([0xff, 0xd8]))));
  const context = createCanvas(jpeg.width, jpeg.height).getContext('2d');
  context.drawImage(jpeg, 0, 0);
  const page = context.getImageData(0, 0, jpeg.width, jpeg.height);
  for (const [name, light] of Object.entries(LIGHTS)) {
    const photo = darken(page, light);
    const results = { photo };
    const times = [];
    for (const look of ['gray', 'bw', 'color']) {
      const start = performance.now();
      results[look] = cleanScan(photo, { look }).image;
      times.push(`${look} ${Math.round(performance.now() - start)} ms`);
    }
    const rates = [];
    for (const [kind, image] of Object.entries(results)) {
      const png = toPng(image);
      if (pngFolder) writeFileSync(join(pngFolder, `${entry.file.replace('.pdf', '')}-${name}-${kind}.png`), png);
      const rate = errorRate(png, entry);
      (totals[name] ??= {})[kind] = [...(totals[name]?.[kind] ?? []), rate];
      rates.push(`${kind} ${rate.toFixed(1)}`);
    }
    console.log(entry.file.padEnd(20), name.padEnd(7), rates.join('  '), '|', times.join(', '));
  }
}
console.log('\nMean character error rate in percent');
for (const [name, kinds] of Object.entries(totals)) {
  const means = Object.entries(kinds).map(
    ([kind, r]) => `${kind} ${(r.reduce((a, b) => a + b) / r.length).toFixed(1)}`,
  );
  console.log(name.padEnd(7), means.join('  '));
}
rmSync(work, { recursive: true });
