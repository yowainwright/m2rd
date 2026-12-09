import { openSync } from 'node:fs';
import type * as fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { ReadStream } from 'node:tty';
import type * as tty from 'node:tty';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { runCli } from '@/packages/cli/src/utils';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, openSync: vi.fn(actual.openSync) };
});

vi.mock('node:tty', async (importOriginal) => {
  const actual = await importOriginal<typeof tty>();
  return { ...actual, ReadStream: vi.fn() };
});

const source = 'flowchart LR; A[Confirm sharing] --> B[Saved]';
const options = { width: 80, ascii: false, share: true };
const requests = vi.fn<typeof fetch>();
let input: PassThrough & { isTTY: boolean };

beforeEach(() => {
  input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: false });
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
  vi.spyOn(process, 'stderr', 'get').mockReturnValue(output as unknown as typeof process.stderr);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.stubGlobal('fetch', requests);
  requests.mockRejectedValue(new Error('Remote API reached.'));
});

afterEach(() => {
  input.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  requests.mockReset();
  vi.mocked(openSync).mockReset();
  vi.mocked(ReadStream).mockReset();
});

test('requires --yes without a terminal before making any API request', async () => {
  Object.assign(input, { isTTY: false });
  await expect(Effect.runPromise(runCli([source], options))).rejects.toThrow('--yes');
  expect(requests).not.toHaveBeenCalled();
});

test('waits for Enter before accepting the default Yes and contacting the API', async () => {
  const sharing = Effect.runPromise(runCli([source], options)).catch((cause: unknown) => cause);
  await waitForPrompt();
  expect(requests).not.toHaveBeenCalled();
  input.write('\r');
  await sharing;
  expect(requests).toHaveBeenCalled();
});

test.each(['n\r', '\u0003'])('cancels with %j without contacting the API', async (answer) => {
  const sharing = Effect.runPromise(runCli([source], options)).catch((cause: unknown) => cause);
  await waitForPrompt();
  input.write(answer);
  await sharing;
  expect(requests).not.toHaveBeenCalled();
});

test('allows explicit --yes without prompting in a noninteractive invocation', async () => {
  Object.assign(input, { isTTY: false });
  await Effect.runPromise(runCli([source], { ...options, yes: true })).catch(() => {});
  expect(requests).toHaveBeenCalled();
  expect(promptText()).not.toContain('save a secret GitHub Gist?');
});

test.each([
  { answer: '\r', accepted: true },
  { answer: 'n\r', accepted: false },
  { answer: '\u0003', accepted: false },
])(
  'reads piped source and confirms %j through a separate terminal',
  async ({ answer, accepted }) => {
    const terminal = pipeSource();
    const sharing = Effect.runPromise(runCli(undefined, options)).catch((cause: unknown) => cause);
    await waitForPrompt();
    const path = process.platform === 'win32' ? 'CONIN$' : '/dev/tty';
    expect(openSync).toHaveBeenCalledExactlyOnceWith(path, 'r');
    expect(ReadStream).toHaveBeenCalledExactlyOnceWith(42);
    expect(requests).not.toHaveBeenCalled();
    expect(terminal.destroyed).toBe(false);
    terminal.write(answer);
    await sharing;
    expect(requests.mock.calls.length > 0).toBe(accepted);
    expect(terminal.destroyed).toBe(true);
  },
);

function pipeSource() {
  Object.assign(input, { isTTY: false });
  input.end(source);
  Object.assign(process.stderr, { isTTY: true });
  const terminal = Object.assign(new PassThrough(), { isTTY: true });
  vi.mocked(openSync).mockReturnValue(42);
  vi.mocked(ReadStream).mockImplementation(function () {
    return terminal as unknown as ReadStream;
  });
  onTestFinished(() => {
    terminal.destroy();
  });
  return terminal;
}

async function waitForPrompt() {
  await vi.waitFor(() => {
    expect(promptText()).toContain(
      'Send this diagram to m2rd-api.jeffry.in and save a secret GitHub Gist?',
    );
    expect(promptText()).toContain('[Y/n]');
  });
}

function promptText() {
  return vi
    .mocked(process.stderr.write)
    .mock.calls.map(([text]) => String(text))
    .join('');
}
