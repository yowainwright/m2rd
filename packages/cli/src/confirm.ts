import { openSync } from 'node:fs';
import { ReadStream } from 'node:tty';
import confirm from '@inquirer/confirm';
import { Effect } from 'effect';

const interactiveError =
  '--share requires a terminal for confirmation. Use --yes to share in scripts.';

export const confirmShare = (yes = false) => {
  if (yes) return Effect.succeed(true);
  const input = Effect.try({ try: openTerminal, catch: () => new Error(interactiveError) });
  return Effect.acquireUseRelease(input, askToShare, (stream) =>
    Effect.sync(() => {
      if (stream !== process.stdin) stream.destroy();
    }),
  );
};

const askToShare = (input: NodeJS.ReadStream) =>
  Effect.tryPromise({
    try: (signal) => {
      const origin = process.env.M2RD_API_ORIGIN ?? 'https://m2rd-api.jeffry.in';
      const host = new URL(origin).host;
      const message = `Send this diagram to ${host} and save a secret GitHub Gist?`;
      const theme = { style: { defaultAnswer: (hint: string) => `[${hint}]` } };
      return confirm({ message, default: true, theme }, { input, output: process.stderr, signal });
    },
    catch: (cause) => new Error('Sharing cancelled.', { cause }),
  });

function openTerminal() {
  if (process.stdin.isTTY) return process.stdin;
  if (!process.stderr.isTTY) throw new Error(interactiveError);
  const path = process.platform === 'win32' ? 'CONIN$' : '/dev/tty';
  return new ReadStream(openSync(path, 'r'));
}
