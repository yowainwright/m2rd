import { ChildProcess, spawn } from 'node:child_process';
import type * as ChildProcessModule from 'node:child_process';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { launchBrowser } from '@/packages/cli/src/browser';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcessModule>();
  return { ...original, spawn: vi.fn() };
});

const url = new URL("https://example.com/a'?value=a'&other=$(echo%20test)#source=caf%C3%A9");
let child: ChildProcess;

beforeEach(() => {
  vi.stubEnv('SYSTEMROOT', 'C:\\Windows');
  const stdin = new PassThrough();
  child = Object.assign(new ChildProcess(), { stdin });
  vi.mocked(spawn).mockReturnValue(child);
  vi.spyOn(child, 'unref');
  vi.spyOn(stdin, 'end');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

test.each<[NodeJS.Platform, string]>([
  ['darwin', '/usr/bin/open'],
  ['linux', 'xdg-open'],
])('launches %s with the URL as one argument', async (platform, command) => {
  vi.spyOn(os, 'platform').mockReturnValue(platform);
  const pending = Effect.runPromise(launchBrowser(url));
  child.emit('spawn');
  await pending;
  expect(spawn).toHaveBeenCalledWith(command, [url.href], {
    shell: false,
    stdio: 'ignore',
    detached: true,
    windowsHide: true,
    signal: expect.any(AbortSignal),
  });
  expect(child.unref).toHaveBeenCalledOnce();
});

test('uses system PowerShell and sends the URL through stdin as data', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('win32');
  const completed = vi.fn();
  const pending = Effect.runPromise(launchBrowser(url)).then(completed);
  child.emit('spawn');
  await Promise.resolve();
  expect(completed).not.toHaveBeenCalled();
  const [command, args, options] = vi.mocked(spawn).mock.calls[0];
  expect(command).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  expect(args?.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const script = Buffer.from(args?.[3] ?? '', 'base64').toString('utf16le');
  expect(script).toBe(
    "$ErrorActionPreference = 'Stop'; Start-Process -FilePath ([Console]::In.ReadToEnd())",
  );
  expect(options).toMatchObject({
    shell: false,
    detached: false,
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  expect(child.stdin?.end).toHaveBeenCalledWith(url.href);
  child.emit('close', 0);
  await pending;
  expect(child.unref).not.toHaveBeenCalled();
});

test('keeps a long Windows URL out of the command line', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('win32');
  const large = new URL(`https://example.com/#source=${'A'.repeat(13_000)}`);
  const pending = Effect.runPromise(launchBrowser(large));
  child.emit('close', 0);
  await pending;
  const args = vi.mocked(spawn).mock.calls[0][1];
  expect(args?.join(' ').length).toBeLessThan(1000);
  expect(child.stdin?.end).toHaveBeenCalledWith(large.href);
});

test('rejects a relative Windows system directory', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('win32');
  vi.stubEnv('SYSTEMROOT', '.');
  await expect(Effect.runPromise(launchBrowser(url))).rejects.toThrow('system directory');
  expect(spawn).not.toHaveBeenCalled();
});

test('reports a closed Windows input pipe', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('win32');
  const pending = Effect.runPromise(launchBrowser(url));
  child.stdin?.emit('error', new Error('EPIPE'));
  child.emit('close', 1);
  await expect(pending).rejects.toThrow('EPIPE');
});

test('reports a failed Windows launcher', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('win32');
  const pending = Effect.runPromise(launchBrowser(url));
  child.emit('close', 1);
  await expect(pending).rejects.toThrow('Browser launcher exited with code 1');
});

test('reports a missing launcher', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('linux');
  const pending = Effect.runPromise(launchBrowser(url));
  child.emit('error', new Error('spawn xdg-open ENOENT'));
  await expect(pending).rejects.toThrow('ENOENT');
});

test('passes interruption to the Windows launcher', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('win32');
  const controller = new AbortController();
  const pending = Effect.runPromise(launchBrowser(url), { signal: controller.signal });
  const options = vi.mocked(spawn).mock.calls[0][2];
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(options?.signal?.aborted).toBe(true);
});

test.each(['file:///chart.mmd', 'javascript:alert(1)'])('rejects %s', async (address) => {
  await expect(Effect.runPromise(launchBrowser(new URL(address)))).rejects.toThrow('HTTP');
  expect(spawn).not.toHaveBeenCalled();
});

test('reports an unsupported platform before spawning', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('aix');
  await expect(Effect.runPromise(launchBrowser(url))).rejects.toThrow('Unsupported platform');
  expect(spawn).not.toHaveBeenCalled();
});
