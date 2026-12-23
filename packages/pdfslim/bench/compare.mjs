// Compresses every PDF of a folder and compares the result with the original: size, time, and (with python3, pypdfium2 and
// numpy) the text and the look of the first 8 pages. Build the package first.
//   node compare.mjs <folder> [--level balanced] [--names a,b,c] [--from 0] [--count 100] [--out <folder>]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compressPdf } from '../dist/index.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    level: { type: 'string', default: 'balanced' },
    names: { type: 'string' },
    from: { type: 'string', default: '0' },
    count: { type: 'string', default: '1000000' },
    out: { type: 'string' },
  },
});
const folder = positionals[0];
if (!folder) throw new Error('Give a folder of PDF files.');
const out = values.out ?? mkdtempSync(join(tmpdir(), 'pdfslim-'));
mkdirSync(out, { recursive: true });

const all = values.names
  ? values.names.split(',').map((n) => `${n}.pdf`)
  : readdirSync(folder)
      .filter((n) => n.toLowerCase().endsWith('.pdf'))
      .sort();
const from = Number(values.from);
const rows = [];
for (const name of all.slice(from, from + Number(values.count))) {
  const input = new Uint8Array(readFileSync(join(folder, name)));
  const row = { name, before: join(folder, name), size: input.length };
  const started = performance.now();
  try {
    let result;
    try {
      result = await compressPdf(input, { level: values.level });
    } catch (e) {
      if (e.code !== 'signed') throw e;
      row.signed = true;
      result = await compressPdf(input, { level: values.level, signed: 'allow' });
    }
    row.ms = Math.round(performance.now() - started);
    row.percent = Math.round((100 * result.size) / input.length);
    row.skipped = result.report.images.skipped.map((s) => `${s.reason}:${s.count}`).join(' ');
    if (result.changed) {
      row.after = join(out, name);
      writeFileSync(row.after, result.data);
    }
  } catch (e) {
    row.ms = Math.round(performance.now() - started);
    row.error = `${e.code ?? e.name}: ${e.message}`;
  }
  rows.push(row);
}

const script = fileURLToPath(new URL('./compare.py', import.meta.url));
const python = spawnSync('python3', ['-I', script], {
  input: JSON.stringify(rows),
  encoding: 'utf8',
  maxBuffer: 1 << 26,
});
if (python.status !== 0) console.error(python.stderr);
else process.stdout.write(python.stdout);
