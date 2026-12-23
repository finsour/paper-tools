// Bundles each main entry as a user would and fails when one grows past its budget (docs/ARCHITECTURE.md).
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

/** Per folder in packages/, in kilobytes of 1000 bytes, the stricter reading of "KB". */
const BUDGETS = { 'jbig2-encoder': 5, scanclean: 8, pdfslim: 70 };

const root = fileURLToPath(new URL('..', import.meta.url));
const rows = [];
for (const [name, budget] of Object.entries(BUDGETS)) {
  const { outputFiles } = await build({
    entryPoints: [`${root}/packages/${name}/dist/index.js`],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    // Dynamic imports stay in one file, so everything is counted.
    logLevel: 'warning',
  });
  const size = gzipSync(outputFiles[0].contents, { level: 9 }).length;
  rows.push({
    package: name,
    'min+gzip KB': (size / 1000).toFixed(1),
    'budget KB': budget,
    ok: size <= budget * 1000,
  });
}
console.table(rows);
if (rows.some((row) => !row.ok)) process.exit(1);
