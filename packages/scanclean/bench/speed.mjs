// Times cleanScan on a made-up 12 megapixel page with slanted lines of text and a shadow. Median of 5 runs.
//
//   npx tsc -b packages/scanclean
//   node packages/scanclean/bench/speed.mjs
import { cleanScan, rotate } from '../dist/index.js';

const [width, height] = [3000, 4000];
const page = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
for (let y = 300; y < height - 300; y++) {
  for (let x = 200; x < width - 200; x++) {
    const ink = y % 80 < 30 && (x + Math.floor(y / 80) * 137) % 250 < 200 && x % 30 < 18;
    page.data.fill(ink ? 40 : 235, (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
}
const slanted = rotate(page, 2);
for (let i = 0; i < slanted.data.length; i += 4) {
  const light = 1 - (0.45 * ((i / 4) % slanted.width)) / slanted.width;
  for (let c = 0; c < 3; c++) slanted.data[i + c] *= light;
}

console.log(`${((slanted.width * slanted.height) / 1e6).toFixed(1)} megapixels`);
for (const look of ['color', 'gray', 'bw']) {
  let angle = 0;
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    ({ angle } = cleanScan(slanted, { look }));
    return performance.now() - start;
  }).sort((a, b) => a - b);
  console.log(look.padEnd(6), `${Math.round(times[2])} ms`, `(slant found: ${angle})`);
}
