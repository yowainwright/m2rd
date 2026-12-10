import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const root = resolve(import.meta.dirname, '../../..');
const source = readFileSync(resolve(root, '.github/workflows/release.yml'), 'utf8');
const workflow = parse(source);
const jobs = workflow.jobs;
const steps: { name: string; if?: string; run?: string }[] = jobs.revision.steps;
const publicationNeeds = {
  revision: { outputs: { bump: 'true', tag: 'v1' } },
  checks: { result: 'success' },
  release: { result: 'success', outputs: { tag: 'v1' } },
};

test('deploys main pushes through the existing release workflow', () => {
  expect(workflow.on.push.branches).toEqual(['main']);
  expect(jobs.deploy.needs).toEqual(['checks', 'release']);
  expect(jobs.checks.with['pages-artifact']).toBe(true);
});

test.each([
  ['refs/heads/main', 'true'],
  ['refs/heads/feature', 'false'],
  ['refs/tags/v1', 'false'],
])('allows revision selection on %s: %s', (ref, expected) => {
  expect(evaluate(jobs.revision.if, { github: { ref } })).toBe(expected);
});

test.each(['Verify npm deployment is restricted to main', 'Resolve release revision'])(
  '%s only runs for manual releases',
  (name) => {
    const step = steps.find((candidate) => candidate.name === name);
    expect(step?.if).toBeTypeOf('string');
    expect(evaluate(step?.if, { github: { event_name: 'push' } })).toBe('false');
    expect(evaluate(step?.if, { github: { event_name: 'workflow_dispatch' } })).toBe('true');
  },
);

test('checks the pushed revision without requesting a version bump', () => {
  const github = { event_name: 'push', sha: 'requested-main' };
  const context = {
    github,
    steps: { revision: { outputs: {} } },
    needs: { revision: { outputs: {} } },
    inputs: {},
  };
  expect(evaluate(jobs.revision.outputs.sha, context)).toBe('requested-main');
  expect(evaluate(jobs.checks.with.increment, context)).toBe('');
  expect(evaluate(jobs.release.if, context)).toBe('false');
});

test.each([
  ['requested-main', 0],
  ['newer-main', 1],
] as const)('verifies a push against current main %s', (head, expected) => {
  const step = steps.find((candidate) => candidate.name === 'Verify deployment revision');
  expect(evaluate(step?.if, { github: { event_name: 'push' } })).toBe('true');
  expect(evaluate(step?.if, { github: { event_name: 'workflow_dispatch' } })).toBe('false');
  const git =
    'git() { case "$*" in "rev-parse HEAD") printf "%s" "$MOCK_HEAD" ;; *) return 1 ;; esac; }';
  const command = `${git}\n${step?.run}`;
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    SOURCE_SHA: 'requested-main',
    MOCK_HEAD: head,
  };
  const result = spawnSync('bash', ['-euo', 'pipefail', '-c', command], { env });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(expected);
});

test.each(['release', 'publish'])('only permits %s from a manual release', (job) => {
  const push = { github: { event_name: 'push' }, needs: publicationNeeds };
  const dispatch = { github: { event_name: 'workflow_dispatch' }, needs: publicationNeeds };
  expect(evaluate(jobs[job].if, push)).toBe('false');
  expect(evaluate(jobs[job].if, dispatch)).toBe('true');
});

test.each([
  ['success', 'skipped', false, 'true'],
  ['success', 'success', false, 'true'],
  ['failure', 'skipped', false, 'false'],
  ['cancelled', 'skipped', false, 'false'],
  ['skipped', 'skipped', false, 'false'],
  ['success', 'failure', false, 'false'],
  ['success', 'cancelled', false, 'false'],
  ['success', 'skipped', true, 'false'],
] as const)(
  'deployment with checks=%s, release=%s, cancelled=%s returns %s',
  (checks, release, cancelled, expected) => {
    const needs = { checks: { result: checks }, release: { result: release } };
    expect(evaluate(jobs.deploy.if, { needs }, cancelled)).toBe(expected);
  },
);

function evaluate(expression: unknown, context: Record<string, unknown>, cancelled = false) {
  if (typeof expression !== 'string') throw new Error('Workflow expression is missing.');
  const condition = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const { tokens } = new Lexer(condition).lex();
  const cancellation = {
    name: 'cancelled',
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(cancelled),
  };
  const functions = new Map([['cancelled', cancellation]]);
  const tree = new Parser(tokens, Object.keys(context), [cancellation]).parse();
  const dictionary: data.Dictionary = JSON.parse(JSON.stringify(context), data.reviver);
  const result = new Evaluator(tree, dictionary, functions).evaluate();
  return result.coerceString();
}
