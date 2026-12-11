import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Effect } from 'effect';
import { buildCli } from './build.ts';

const temporary = resolve(import.meta.dirname, '../../tmp');
const npmArgs = [
  'pack',
  '--json',
  '--ignore-scripts',
  '--offline',
  '--cache',
  resolve(temporary, 'npm-cache'),
  '--pack-destination',
  temporary,
];

const packageCli = buildCli.pipe(Effect.tap((directory) => Effect.sync(() => pack(directory))));

await Effect.runPromise(packageCli);

function pack(directory: string) {
  mkdirSync(temporary, { recursive: true });
  const result = execFileSync('npm', npmArgs, { cwd: directory, encoding: 'utf8' });
  const artifacts = JSON.parse(result);
  const artifact = artifacts[0] ?? artifacts['@yowainwright/m2rd'];
  const path = resolve(temporary, artifact.filename);
  const summary = { path, bytes: artifact.size, unpackedBytes: artifact.unpackedSize };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}
