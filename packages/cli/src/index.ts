#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Effect } from 'effect';
import { CLI_HELP, DEFAULT_WIDTH, MAX_WIDTH, MIN_WIDTH } from './constants';

const CLI_OPTIONS = {
  ascii: { type: 'boolean' },
  width: { type: 'string' },
  output: { type: 'string', short: 'o' },
  open: { type: 'boolean' },
  share: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  styleguide: { type: 'boolean' },
  color: { type: 'boolean' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

main().catch(async (cause: unknown) => {
  process.exitCode = 1;
  const message = cause instanceof Error ? cause.message : String(cause);
  try {
    const { formatError } = await import('./utils');
    process.stderr.write(`${formatError(message)}\n`);
  } catch {
    process.stderr.write(`m2rd: ${message}\n`);
  }
});

async function main() {
  const options = parseOptions();
  if (options.help) {
    process.stdout.write(`${CLI_HELP}\n`);
    return;
  }
  const { runCli, formatError } = await import('./utils');
  let operation;
  if (options.styleguide) {
    const { runStyleguide } = await import('./styleguide');
    operation = runStyleguide(options);
  } else {
    operation = runCli(options.paths, options);
  }
  const result = await Effect.runPromise(Effect.result(operation));
  if (result._tag === 'Failure') {
    process.stderr.write(`${formatError(result.failure)}\n`);
    process.exitCode = 1;
  }
}

function parseOptions() {
  const { values, positionals } = parseArgs({ options: CLI_OPTIONS, allowPositionals: true });
  const open = values.open ?? false;
  const styleguide = values.styleguide ?? false;
  const share = values.share ?? false;
  const yes = values.yes ?? false;
  const unrelatedYes = yes && !share;
  if (unrelatedYes) throw new Error('--yes can only be used with --share.');
  const conflictingShare = share && (open || styleguide || values.output);
  if (conflictingShare)
    throw new Error('--share cannot be combined with --open, --output or --styleguide.');
  validateInputs(positionals, styleguide, open, values.output);
  configureColor(values.color, values['no-color']);
  const { width, output } = parseRenderOptions(values.width, values.output);
  const paths = positionals.filter((path) => path !== '-');
  const ascii = values.ascii ?? false;
  return { paths, help: values.help, width, ascii, output, styleguide, open, share, yes };
}

function validateInputs(
  positionals: string[],
  styleguide: boolean,
  open: boolean,
  output?: string,
) {
  const conflictingOpen = open && (output || styleguide);
  if (conflictingOpen) throw new Error('--open cannot be combined with --output or --styleguide.');
  const mixedStdin = positionals.includes('-') && positionals.length > 1;
  if (mixedStdin) throw new Error('Use stdin alone, or provide one or more input files.');
  const hasStyleguideInput = styleguide && positionals.length > 0;
  if (hasStyleguideInput)
    throw new Error('--styleguide uses built-in examples; omit the input file.');
}

function configureColor(color?: boolean, plain?: boolean) {
  const conflict = color && plain;
  if (conflict) throw new Error('Choose either --color or --no-color.');
  if (color) {
    process.env.FORCE_COLOR = '1';
    delete process.env.NO_COLOR;
  }
  if (plain) process.env.FORCE_COLOR = '0';
}

function parseRenderOptions(requestedWidth?: string, output?: string) {
  const width = Number(requestedWidth ?? process.stdout.columns ?? DEFAULT_WIDTH);
  const validWidth = Number.isInteger(width) && width >= MIN_WIDTH && width <= MAX_WIDTH;
  if (!validWidth) throw new Error(`--width must be an integer from ${MIN_WIDTH} to ${MAX_WIDTH}.`);
  const invalidOutput = output !== undefined && !output.toLowerCase().endsWith('.svg');
  if (invalidOutput)
    throw new Error('--output must be a .svg file. CLI image export supports SVG.');
  return { width, output };
}
