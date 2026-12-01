import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const targets = ['server.js', 'src', 'scripts', 'test'];

function collect(path) {
  const stats = statSync(path);
  if (stats.isFile()) return path.endsWith('.js') ? [path] : [];
  return readdirSync(path).flatMap((entry) => collect(join(path, entry)));
}

const files = targets.flatMap((target) => collect(join(root, target)));
let failed = 0;

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    process.stderr.write(`FAIL ${relative(root, file)}\n${result.stderr}\n`);
  }
}

// Importing every module catches unresolved imports and missing named exports.
for (const file of files.filter((f) => f.startsWith(join(root, 'src')))) {
  try {
    await import(pathToFileURL(file).href);
  } catch (error) {
    failed += 1;
    process.stderr.write(`IMPORT FAIL ${relative(root, file)}: ${error.message}\n`);
  }
}

process.stdout.write(`Checked ${files.length} files, ${failed} failure(s)\n`);
process.exit(failed ? 1 : 0);
