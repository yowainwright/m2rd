import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, expect, test } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');

const temporary = resolve(root, 'tmp');

mkdirSync(temporary, { recursive: true });

const directory = mkdtempSync(resolve(temporary, 'cli-package-test-'));

const installation = resolve(directory, 'install');

const project = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

const installed = resolve(installation, 'node_modules', '@yowainwright/m2rd');

const cli = resolve(installation, 'node_modules/.bin/m2rd');

const distribution = resolve(root, 'packages/cli/dist');

const permissions = [
  '--permission',
  `--allow-fs-read=${directory}`,
  `--allow-fs-write=${directory}`,
];

const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  NODE_ENV: 'production',
  CI: 'true',
  DEV: 'true',
  FORCE_COLOR: '0',
};

let artifact: { path: string; bytes: number; unpackedBytes: number };

beforeAll(() => {
  const script = resolve(root, 'packages/cli/pack.ts');
  const result = execFileSync(process.execPath, [script], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
  });
  artifact = JSON.parse(result);
  install(artifact.path);
}, 180_000);

afterAll(() => rmSync(directory, { recursive: true, force: true }));

test('installs an npm command without runtime dependencies or lifecycle scripts', () => {
  const manifest = JSON.parse(readFileSync(resolve(installed, 'package.json'), 'utf8'));
  expect(manifest.name).toBe('@yowainwright/m2rd');
  expect(manifest.version).toBe(project.version);
  expect(manifest.private).not.toBe(true);
  expect(manifest.dependencies ?? {}).toEqual({});
  expect(manifest.optionalDependencies ?? {}).toEqual({});
  expect(manifest.peerDependencies ?? {}).toEqual({});
  expect(manifest.scripts ?? {}).toEqual({});
  expect(existsSync(cli)).toBe(true);
  expect(artifact.bytes).toBeLessThan(10_000_000);
});

test('leaves a complete public CLI package in dist for release-it', () => {
  expect(existsSync(resolve(distribution, 'package.json'))).toBe(true);
  const manifest = JSON.parse(readFileSync(resolve(distribution, 'package.json'), 'utf8'));
  expect(manifest).toMatchObject({
    name: '@yowainwright/m2rd',
    version: project.version,
    bin: { m2rd: 'm2rd-cli.mjs' },
  });
  expect(manifest.private).not.toBe(true);
  expect(manifest.dependencies ?? {}).toEqual({});
  [
    'm2rd-cli.mjs',
    'xhr-sync-worker.mjs',
    'OpenSans-Regular.ttf',
    'THIRD_PARTY_LICENSES.txt',
  ].forEach((file) => expect(existsSync(resolve(distribution, file))).toBe(true));
});

test('previews npm publication through release-it without changing package versions', () => {
  const entry = resolve(root, 'node_modules/release-it/bin/release-it.js');
  const args = [
    entry,
    '--config',
    '../.release-it.json',
    '--dry-run',
    '--ci',
    '--npm.skipChecks',
    '--verbose',
  ];
  const manifest = readFileSync(resolve(distribution, 'package.json'), 'utf8');
  const environment = {
    ...process.env,
    npm_config_offline: 'true',
    npm_config_cache: resolve(directory, 'release-cache'),
    npm_config_update_notifier: 'false',
  };
  const result = spawnSync(process.execPath, args, {
    cwd: distribution,
    env: environment,
    encoding: 'utf8',
    timeout: 30_000,
  });
  const output = result.stderr + result.stdout;
  expect(result.status, output).toBe(0);
  expect(output).toContain('npm publish');
  expect(output).toContain('--dry-run');
  expect(output).toContain(`currently at ${project.version}`);
  expect(readFileSync(resolve(distribution, 'package.json'), 'utf8')).toBe(manifest);
  const source = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  expect(source.version).toBe(project.version);
});

test('ships the font, worker, and third-party license notices', () => {
  expect(readFileSync(resolve(installed, 'OpenSans-Regular.ttf')).length).toBeGreaterThan(0);
  expect(readFileSync(resolve(installed, 'xhr-sync-worker.mjs')).length).toBeGreaterThan(0);
  expect(readFileSync(resolve(installed, 'FONT_LICENSE.txt'), 'utf8')).toContain('Apache');
  const notices = readFileSync(resolve(installed, 'THIRD_PARTY_LICENSES.txt'), 'utf8');
  ['mermaid', 'ink', 'jsdom', 'svgdom'].forEach((name) => expect(notices).toContain(name));
});

test('prints help through the installed npm command', () => {
  const result = run(['--help']);
  expectSuccess(result);
  expect(result.stdout).toContain('--output');
  expect(result.stdout).toContain('--styleguide');
  expect(result.stdout).toContain('--open');
  expect(result.stdout).toContain('--share');
  expect(result.stdout).toContain('--yes');
});

test('refuses noninteractive sharing before trying to access the network', () => {
  const source = 'flowchart LR; A --> B';
  const result = run(['--share'], source);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Use --yes to share in scripts.');
});

test('rejects --yes outside sharing', () => {
  const result = run(['--yes', '--output', 'unexpected.svg'], 'flowchart LR; A --> B');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('--yes can only be used with --share.');
  expect(existsSync(resolve(directory, 'unexpected.svg'))).toBe(false);
});

test.each([
  ['SVG export', ['--open', '--output', 'conflict.svg']],
  ['styleguide', ['--open', '--styleguide']],
])('rejects opening together with %s', (_name, args) => {
  const result = run(args);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('--open cannot be combined');
  expect(existsSync(resolve(directory, 'conflict.svg'))).toBe(false);
});

test('runs the installed m2rd command directly from PATH', () => {
  const commandPath = [dirname(cli), dirname(process.execPath), process.env.PATH ?? ''].join(
    delimiter,
  );
  const commandEnv = { ...env, PATH: commandPath };
  const result = spawnSync('m2rd', ['--help'], {
    cwd: directory,
    env: commandEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expectSuccess(result);
  expect(result.stdout).toContain('Usage: m2rd');
});

test.each([['--open'], ['--output', 'conflict.svg'], ['--styleguide']])(
  'rejects sharing together with %s',
  (...args) => {
    const result = run(['--share', ...args]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--share cannot be combined');
  },
);

test('preserves the last tarball and publishable dist when npm pack fails', () => {
  const script = resolve(root, 'packages/cli/pack.ts');
  const failureEnv = { ...process.env, PATH: directory };
  const archive = readFileSync(artifact.path);
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    env: failureEnv,
    encoding: 'utf8',
    timeout: 120_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('spawnSync npm ENOENT');
  expect(existsSync(resolve(distribution, 'package.json'))).toBe(true);
  expect(readFileSync(artifact.path).equals(archive)).toBe(true);
}, 120_000);

test.each([
  ['flowchart', 'flowchart LR\n A[Start] --> B[Finish]', 'Start'],
  ['sequence', 'sequenceDiagram\n Alice->>Bob: Request', 'Request'],
  ['state', 'stateDiagram-v2\n [*] --> Ready\n Ready --> Done', 'Ready'],
  ['class', 'classDiagram\n Animal <|-- Duck', 'Animal'],
  ['er', 'erDiagram\n CUSTOMER ||--o{ ORDER : places', 'CUSTOMER'],
  ['gantt', 'gantt\n dateFormat YYYY-MM-DD\n section Work\n Task :2026-09-29, 1d', 'Task'],
])('exports %s SVG without access to project source or dependencies', (name, source, label) => {
  const output = resolve(directory, `${name}.svg`);
  expectSuccess(run(['--output', output], source));
  expectSvg(output, label);
});

test('exports a Mermaid block from a Markdown file', () => {
  const input = resolve(directory, 'example.md');
  const output = resolve(directory, 'markdown.svg');
  writeFileSync(input, '# Example\n\n```mermaid\nflowchart TD\n A[Markdown] --> B\n```');
  expectSuccess(run([input, '-o', output]));
  expectSvg(output, 'Markdown');
});

test('renders the styleguide without a terminal', () => {
  const result = run(['--styleguide', '--ascii']);
  expectSuccess(result);
  expect(result.stdout).toContain('Mermaid');
  expect(result.stdout).toContain('Colors');
  expect(result.stdout).not.toMatch(/[\u2500-\u257f]/u);
});

test('exports the styleguide SVG without a terminal', () => {
  const output = resolve(directory, 'styleguide.svg');
  expectSuccess(run(['--styleguide', '--output', output]));
  expectSvg(output, 'm2rd Mermaid theme');
});

test('reports invalid input and leaves no output file', () => {
  const output = resolve(directory, 'invalid.svg');
  const result = run(['--output', output], 'not mermaid');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('No diagram type');
  expect(existsSync(output)).toBe(false);
});

test('preserves an existing output file', () => {
  const output = resolve(directory, 'existing.svg');
  writeFileSync(output, 'original');
  const result = run(['--output', output], 'flowchart TD\n A --> B');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('EEXIST');
  expect(readFileSync(output, 'utf8')).toBe('original');
});

function install(archive: string) {
  const args = [
    'install',
    '--prefix',
    installation,
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--package-lock=false',
    '--cache',
    resolve(directory, 'cache'),
    archive,
  ];
  execFileSync('npm', args, { cwd: directory, encoding: 'utf8', timeout: 60_000 });
}

function run(args: string[], input = '') {
  const result = spawnSync(process.execPath, [...permissions, cli, ...args], {
    cwd: directory,
    input,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return result;
}

function expectSuccess(result: ReturnType<typeof run>) {
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
}

function expectSvg(path: string, label: string) {
  const image = new JSDOM(readFileSync(path, 'utf8'), { contentType: 'image/svg+xml' });
  try {
    const svg = image.window.document.documentElement;
    expect(svg.localName).toBe('svg');
    expect(svg.textContent).toContain(label);
  } finally {
    image.window.close();
  }
}
