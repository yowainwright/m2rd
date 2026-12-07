import { spawn } from 'node:child_process';
import type { ChildProcess, StdioOptions } from 'node:child_process';
import os from 'node:os';
import { win32 } from 'node:path';
import { Effect } from 'effect';

export const launchBrowser = (url: URL) =>
  Effect.tryPromise({
    try: (signal) => {
      const { command, args, wait } = browserCommand(url);
      const stdio: StdioOptions = wait ? ['pipe', 'ignore', 'ignore'] : 'ignore';
      const child = spawn(command, args, {
        shell: false,
        stdio,
        detached: !wait,
        windowsHide: true,
        signal,
      });
      return launcherStarted(child, wait, url.href);
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  });

const browserCommand = (url: URL) => {
  const webUrl = url.protocol === 'https:' || url.protocol === 'http:';
  if (!webUrl) throw new Error('Browser launching requires an HTTP or HTTPS URL.');
  const platform = os.platform();
  if (platform === 'darwin') return { command: '/usr/bin/open', args: [url.href], wait: false };
  if (platform === 'linux') return { command: 'xdg-open', args: [url.href], wait: false };
  if (platform === 'win32') return windowsCommand();
  throw new Error(`Unsupported platform: ${platform}.`);
};

const windowsCommand = () => {
  const root = process.env.SYSTEMROOT ?? process.env.SystemRoot;
  const absoluteRoot = root && win32.isAbsolute(root);
  if (!absoluteRoot) throw new Error('The Windows system directory is unavailable.');
  const command = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script =
    "$ErrorActionPreference = 'Stop'; Start-Process -FilePath ([Console]::In.ReadToEnd())";
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
  return { command, args, wait: true };
};

const launcherStarted = (child: ChildProcess, wait: boolean, input: string) =>
  new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    const event = wait ? 'close' : 'spawn';
    child.once(event, (code?: number | null) => {
      const failed = wait && code !== 0;
      if (failed) {
        reject(new Error(`Browser launcher exited with code ${code}.`));
        return;
      }
      if (!wait) child.unref();
      resolve();
    });
    if (!wait) return;
    child.stdin?.once('error', reject);
    child.stdin?.end(input);
  });
