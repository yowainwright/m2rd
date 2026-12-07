import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { Effect } from 'effect';
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';

const open = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined));

vi.mock('@/packages/cli/src/browser', () => ({
  launchBrowser: (url: URL) =>
    Effect.tryPromise({
      try: () => open(url.href),
      catch: (cause) => new Error(String(cause)),
    }),
}));

const { runCli } = await import('@/packages/cli/src/utils');

const directory = mkdtempSync(resolve('tmp', 'cli-web-'));
const path = resolve(directory, 'chart.mmd');
const source = 'flowchart LR; A[Unicode café + # & %] --> B[Web display]';
const options = { width: 80, ascii: false, open: true };

beforeEach(() => vi.spyOn(process.stderr, 'write').mockReturnValue(true));
afterEach(() => vi.restoreAllMocks());
afterEach(() => vi.clearAllMocks());
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test.each<[string, string[]]>([
  ['file', [path]],
  ['inline', [source]],
  ['stdin', []],
])('opens %s Mermaid without login or a save', async (_input, paths) => {
  writeFileSync(path, source);
  const stream = Object.assign(Readable.from([source]), { isTTY: false });
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stream as typeof process.stdin);
  await Effect.runPromise(runCli(paths, options));
  expect(open).toHaveBeenCalledOnce();
  const [address] = vi.mocked(open).mock.calls[0];
  const url = new URL(address);
  expect(url.origin + url.pathname).toBe('https://jeffry.in/m2rd/');
  expect(url.search).toBe('');
  expect(new URLSearchParams(url.hash.slice(1)).get('source')).toBe(source);
});

test('rejects multiple diagrams before launching a browser', async () => {
  writeFileSync(path, source);
  await expect(Effect.runPromise(runCli([path, path], options))).rejects.toThrow('exactly one');
  expect(open).not.toHaveBeenCalled();
});

test('rejects malformed source before launching a browser', async () => {
  writeFileSync(path, 'flowchart LR; A[unterminated');
  await expect(Effect.runPromise(runCli([path], options))).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
});

test.each(['missing.mmd', 'graph.mmd', 'flowchart.mmd'])(
  'reports missing %s as a file',
  async (input) => {
    await expect(Effect.runPromise(runCli([input], options))).rejects.toThrow('ENOENT');
    expect(open).not.toHaveBeenCalled();
  },
);

test('reads an existing path beginning with a Mermaid keyword', async () => {
  const fixture = mkdtempSync('flowchart-input-');
  const input = join(fixture, 'chart.mmd');
  try {
    writeFileSync(input, source);
    await Effect.runPromise(runCli([input], options));
    const [address] = open.mock.calls[0];
    expect(new URLSearchParams(new URL(address).hash.slice(1)).get('source')).toBe(source);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('opens diagram families beyond the terminal preview', async () => {
  await Effect.runPromise(runCli(['classDiagram\n Animal <|-- Duck'], options));
  const [address] = vi.mocked(open).mock.calls[0];
  const url = new URL(address);
  expect(new URLSearchParams(url.hash.slice(1)).get('source')).toBe(
    'classDiagram\n Animal <|-- Duck',
  );
});

test('reports browser-launch failures', async () => {
  open.mockRejectedValueOnce(new Error('Browser unavailable'));
  await expect(Effect.runPromise(runCli([source], options))).rejects.toThrow('Browser unavailable');
});

test('provides a usable fallback when the launcher only confirms a spawn', async () => {
  const fallback = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  await Effect.runPromise(runCli([source], options));
  const printed = fallback.mock.calls.map(([text]) => String(text)).join('');
  const address = printed.match(/https:\/\/\S+/)?.[0] ?? '';
  expect(address).not.toBe('');
  expect(new URLSearchParams(new URL(address).hash.slice(1)).get('source')).toBe(source);
});
