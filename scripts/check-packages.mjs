// Checks the three packages as they would be published: what is in them, whether their exports and types resolve,
// and whether an empty application can install, type-check, run and bundle them.
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const bin = (name) => join(root, 'node_modules', '.bin', name);
/** Folders in packages/. */
const PACKAGES = ['jbig2-encoder', 'scanclean', 'pdfslim'];
const EXPECTED = /^(dist\/|src\/|(README|CHANGELOG)\.md$|LICENSE$|package\.json$)/;

const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: 'inherit' });

const temp = await mkdtemp(join(tmpdir(), 'paper-tools-check-'));
try {
  run('npm', ['run', 'build']);

  const tarballs = [];
  for (const name of PACKAGES) {
    const json = execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', temp], {
      cwd: join(root, 'packages', name),
      encoding: 'utf8',
    });
    const [{ filename, files }] = JSON.parse(json);
    console.log(`\n${filename}: ${files.length} files`);
    for (const { path, size } of files) console.log(`  ${path} (${size})`);
    const unexpected = files
      .map((file) => file.path)
      .filter((path) => !EXPECTED.test(path) || /tsbuildinfo/.test(path));
    if (unexpected.length) throw new Error(`Unexpected files in ${name}: ${unexpected.join(', ')}`);
    const tarball = join(temp, filename);
    tarballs.push(tarball);
    run(bin('publint'), ['run', tarball, '--strict']);
    run(bin('attw'), [tarball, '--profile', 'esm-only']);
  }

  const app = join(temp, 'app');
  await cp(join(root, 'scripts', 'consumer'), app, { recursive: true });
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
  await writeFile(
    join(app, 'index.html'),
    '<!doctype html><input type="file" /><script type="module" src="./app.ts"></script>\n',
  );
  run('npm', ['install', '--no-audit', '--no-fund', ...tarballs], app);

  const options = { target: 'ES2022', strict: true, lib: ['ES2022', 'DOM'], types: [], skipLibCheck: false };
  const resolutions = {
    nodenext: { module: 'NodeNext', moduleResolution: 'NodeNext', outDir: 'out' },
    bundler: { module: 'ESNext', moduleResolution: 'Bundler', noEmit: true },
  };
  for (const [name, resolution] of Object.entries(resolutions)) {
    const config = `tsconfig.${name}.json`;
    await writeFile(
      join(app, config),
      JSON.stringify({ compilerOptions: { ...options, ...resolution }, files: ['use.ts', 'app.ts'] }),
    );
    console.log(`\nType check with moduleResolution ${name}`);
    run(bin('tsc'), ['-p', config], app);
  }

  console.log('\nRun in Node');
  run('node', ['out/use.js'], app);

  console.log('\nBundle with vite');
  run(bin('vite'), ['build'], app);
  const assets = await readdir(join(app, 'dist', 'assets'));
  const workers = assets.filter((file) => /^worker-.*\.js$/.test(file));
  // One for scanclean and one for pdfslim, each with its own code in it.
  const sizes = await Promise.all(workers.map(async (f) => (await readFile(join(app, 'dist/assets', f))).length));
  if (workers.length !== 2 || sizes.some((size) => size < 1000)) {
    throw new Error(`Expected two worker files, found: ${assets.join(', ')}`);
  }
  console.log(`Worker files found: ${workers.join(', ')}`);
  console.log('\nThe packages are fine.');
} finally {
  await rm(temp, { recursive: true, force: true });
}
