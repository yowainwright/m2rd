import { execFileSync } from 'node:child_process';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Client } from '@modelcontextprotocol/client';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { Effect } from 'effect';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import metadata from '@/public/cli.json' with { type: 'json' };
import type * as AuthUtils from '@/packages/server/src/auth/utils';
import { githubFixtureFetch, signInFixture, startAuthFixture } from '../auth/utils';
import { githubGistsFixture } from '../github/utils';

vi.mock('@/packages/server/src/auth/utils', async (importOriginal) => {
  const original = await importOriginal<typeof AuthUtils>();
  return {
    ...original,
    fetchClientMetadataResource: (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== metadata.client_id) throw new Error('Unexpected metadata URL.');
      return Promise.resolve(Response.json(metadata));
    },
  };
});

const open = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>());

vi.mock('@/packages/cli/src/browser', () => ({
  launchBrowser: (url: URL) =>
    Effect.tryPromise({
      try: () => open(url.href),
      catch: (cause) => new Error(String(cause)),
    }),
}));

const { runCli } = await import('@/packages/cli/src/utils');
const { listenForAuthorization, closeAuthorizationListener } =
  await import('@/packages/cli/src/auth/utils');
const source = 'flowchart LR; A[CLI share] --> B[Guest opened]';
const options = { width: 80, ascii: false, share: true, yes: true };
const networkFetch = fetch;
const fixtureFetch = githubGistsFixture(githubFixtureFetch(networkFetch));
const requests = vi.fn(fixtureFetch);
const requestCallback = vi.fn((callback: URL) =>
  fetch(callback, { redirect: 'manual' }).catch(
    (cause: unknown) => new Error('The authorization callback failed.', { cause }),
  ),
);
let fixture: Awaited<ReturnType<typeof startAuthFixture>>;
let cookie: string;

beforeAll(async () => {
  const env = { ...process.env, npm_config_manage_package_manager_versions: 'false' };
  execFileSync('pnpm', ['run', 'server:build'], { env, stdio: 'pipe' });
  fixture = await startAuthFixture();
  vi.stubGlobal('fetch', requests);
  vi.stubEnv('M2RD_API_ORIGIN', fixture.origin);
  cookie = await signInFixture(fixture);
});

beforeEach(() => vi.spyOn(process.stderr, 'write').mockReturnValue(true));

afterEach(async () => {
  const callbacks = requestCallback.mock.results.map((result) => result.value);
  await Promise.allSettled(callbacks);
  requestCallback.mockClear();
  vi.restoreAllMocks();
  open.mockReset();
  requests.mockClear();
  requests.mockImplementation(fixtureFetch);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fixture?.close();
});

test('authorizes through native CIMD and prints a guest-openable saved link', async () => {
  open.mockImplementation((url) => authorize(url, true));
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  await Effect.runPromise(runCli([source], options));
  const callback = await requestCallback.mock.results[0].value;
  if (callback instanceof Error) throw callback;
  expect(callback.status).toBe(303);
  expect(callback.headers.get('location')).toBe('https://jeffry.in/m2rd/consent/?result=success');
  const printed = output.mock.calls
    .map(([text]) => String(text))
    .join('')
    .trim();
  const url = new URL(printed);
  expect(url.origin).toBe('https://jeffry.in');
  expect(url.pathname).toMatch(/^\/m2rd\/[a-f0-9]+-[a-f0-9]{40}$/);
  const [gistId, revision] = url.pathname.slice('/m2rd/'.length).split('-');
  const response = await fetch(`${fixture.origin}/api/snapshots/${gistId}/${revision}`);
  expect(response.status).toBe(200);
  expect((await response.json()).snapshot.records.input.source).toBe(source);
}, 30_000);

test('does not save or print a link when authorization is denied', async () => {
  open.mockImplementation((url) => authorize(url, false));
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  await expect(Effect.runPromise(runCli([source], options))).rejects.toThrow(/cancelled|denied/);
  expect(output).not.toHaveBeenCalled();
  expect(requests.mock.calls.filter(isGistCreation)).toHaveLength(0);
}, 30_000);

test('does not report success when the token exchange fails', async () => {
  requests.mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === '/api/auth/oauth2/token') {
      return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    }
    return fixtureFetch(input, init);
  });
  open.mockImplementation((url) => authorize(url, true));
  await expect(Effect.runPromise(runCli([source], options))).rejects.toThrow(
    'could not be completed',
  );
  expect(await requestCallback.mock.results[0].value).toMatchObject({ status: 400 });
}, 30_000);

test.each([
  ['Sign in with GitHub again.', 'Sign in with GitHub again.'],
  [
    '\u001b[31mThe GitHub account must grant Gist permissions.\u001b[0m\u0000',
    'The GitHub account must grant Gist permissions.',
  ],
  ['A render is already in progress.', 'A render is already in progress.'],
])(
  'preserves a cleaned server error: %s',
  async (text, expected) => {
    open.mockImplementation((url) => authorize(url, true));
    vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text }],
    });
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await expect(Effect.runPromise(runCli([source], options))).rejects.toBe(expected);
    expect(output).not.toHaveBeenCalled();
    expect(requests.mock.calls.filter(isGistCreation)).toHaveLength(0);
  },
  30_000,
);

test.each<{ content: CallToolResult['content'] }>([
  { content: [] },
  { content: [{ type: 'text', text: ' \n ' }] },
  { content: [{ type: 'image', data: 'AA==', mimeType: 'image/png' }] },
])(
  'keeps the fallback for a server error without text: %j',
  async ({ content }) => {
    open.mockImplementation((url) => authorize(url, true));
    vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ isError: true, content });
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await expect(Effect.runPromise(runCli([source], options))).rejects.toBe(
      'Sharing did not return a saved diagram link.',
    );
    expect(output).not.toHaveBeenCalled();
  },
  30_000,
);

test('starts authorization again on a separate CLI invocation', async () => {
  open.mockImplementation((url) => authorize(url, true));
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  await Effect.runPromise(runCli([source], options));
  await Effect.runPromise(runCli([source], options));
  expect(open).toHaveBeenCalledTimes(2);
}, 30_000);

test.each(['wrong', 'duplicate'])(
  'ignores a callback with %s state',
  async (kind) => {
    open.mockImplementation(async (address) => {
      const callback = await authorizationCallback(address, true);
      const invalid = new URL(callback);
      if (kind === 'wrong') invalid.searchParams.set('state', 'wrong');
      else invalid.searchParams.append('state', 'duplicate');
      expect((await fetch(invalid)).status).toBe(400);
      requestCallback(callback);
    });
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await Effect.runPromise(runCli([source], options));
    expect(output).toHaveBeenCalledOnce();
    expect(requests.mock.calls.filter(isGistCreation)).toHaveLength(1);
  },
  30_000,
);

test('rejects an issuer mismatch without displaying callback error text', async () => {
  open.mockImplementation(async (address) => {
    const callback = await authorizationCallback(address, true);
    callback.searchParams.set('iss', 'https://wrong-issuer.test');
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('error_description', 'untrusted callback text');
    requestCallback(callback);
  });
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const result = Effect.runPromise(runCli([source], options));
  await expect(result).rejects.toThrow('could not be completed');
  await expect(result).rejects.not.toThrow('untrusted callback text');
  expect(output).not.toHaveBeenCalled();
  expect(requests.mock.calls.filter(isGistCreation)).toHaveLength(0);
}, 30_000);

test('closes the loopback listener when sharing is interrupted', async () => {
  let callback = '';
  open.mockImplementation((address) => {
    callback = new URL(address).searchParams.get('redirect_uri') ?? '';
    return Promise.resolve();
  });
  const controller = new AbortController();
  const result = Effect.runPromise(runCli([source], options), { signal: controller.signal });
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  controller.abort();
  await expect(result).rejects.toThrow();
  await expect(networkFetch(callback)).rejects.toThrow();
}, 30_000);

test.each(['discovery', 'token'])(
  'aborts a stalled OAuth %s fetch',
  async (phase) => {
    const started = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    requests.mockImplementation((input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const discovery = path.includes('/.well-known/oauth-protected-resource');
      const token = path === '/api/auth/oauth2/token';
      const target = phase === 'discovery' ? discovery : token;
      if (!target) return fixtureFetch(input, init);
      return stalledRequest(request, started.resolve, stopped.resolve);
    });
    open.mockImplementation((address) => authorize(address, true));
    const controller = new AbortController();
    const result = Effect.runPromise(runCli([source], options), { signal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(result).rejects.toThrow();
    const stoppedFetch = Effect.promise(() => stopped.promise).pipe(Effect.timeout('200 millis'));
    await expect(Effect.runPromise(stoppedFetch)).resolves.toBeUndefined();
  },
  30_000,
);

test('rejects a malformed callback request and still accepts a valid redirect', async () => {
  const listener = await listenForAuthorization();
  const request = new IncomingMessage(new Socket());
  try {
    request.method = 'GET';
    request.url = 'http://[';
    const host = new URL(listener.redirectUrl).host;
    request.headers.host = host;
    const response = new ServerResponse(request);
    expect(() => listener.server.emit('request', request, response)).not.toThrow();
    expect(response.statusCode).toBe(400);
    const callback = new URL(listener.redirectUrl);
    callback.searchParams.set('state', listener.state);
    callback.searchParams.set('error', 'access_denied');
    const callbackResponse = fetch(callback);
    const authorization = await listener.callback;
    authorization.respond(false);
    await callbackResponse;
    expect(authorization.params.get('error')).toBe('access_denied');
  } finally {
    request.destroy();
    await closeAuthorizationListener(listener.server);
  }
});

test.each([
  'https://jeffry.in/m2rd/cli.json',
  'https://jeffry.in:443/m2rd/ab-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
])(
  'rejects a noncanonical returned link %s',
  async (address) => {
    corruptSavedLink(address);
    open.mockImplementation((url) => authorize(url, true));
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await expect(Effect.runPromise(runCli([source], options))).rejects.toThrow(
      'invalid diagram link',
    );
    expect(output).not.toHaveBeenCalled();
  },
  30_000,
);

test('provides a sign-in URL fallback on stderr', async () => {
  open.mockImplementation((url) => authorize(url, true));
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const fallback = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  await Effect.runPromise(runCli([source], options));
  const printed = fallback.mock.calls.map(([text]) => String(text)).join('');
  expect(printed).toContain(fixture.origin + '/api/auth/oauth2/authorize?');
}, 30_000);

test('accepts manual authorization after a browser launcher fails', async () => {
  open.mockRejectedValue(new Error('Browser unavailable'));
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const fallback = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const result = Effect.runPromise(runCli([source], options)).catch((cause: unknown) => cause);
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  const [address] = open.mock.calls[0];
  const printed = fallback.mock.calls.map(([text]) => String(text)).join('');
  expect(printed).toContain(address);
  await authorize(address, true);
  await expect(result).resolves.toBeUndefined();
  expect(output).toHaveBeenCalledOnce();
  expect(requests.mock.calls.filter(isGistCreation)).toHaveLength(1);
}, 30_000);

const authorize = async (address: string, accept: boolean) => {
  const callback = await authorizationCallback(address, accept);
  requestCallback(callback);
};

const authorizationCallback = async (address: string, accept: boolean) => {
  const authorization = new URL(address);
  expect(authorization.searchParams.get('client_id')).toBe(metadata.client_id);
  authorization.searchParams.set('prompt', 'consent');
  const response = await fetch(authorization, {
    headers: { cookie, Accept: 'text/html' },
    redirect: 'manual',
  });
  expect(response.status, await response.clone().text()).toBeLessThan(400);
  const target = response.headers.get('location') ?? (await response.json()).url;
  const location = new URL(target);
  if (location.pathname === '/callback') return location;
  return consent(response, accept, location.search.slice(1));
};

const consent = async (authorization: Response, accept: boolean, oauth_query: string) => {
  const cookies = authorization.headers.getSetCookie().map((value) => value.split(';', 1)[0]);
  const session = [cookie, ...cookies].join('; ');
  const response = await fetch(fixture.origin + '/api/auth/oauth2/consent', {
    method: 'POST',
    headers: {
      cookie: session,
      Origin: fixture.frontendOrigin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ accept, oauth_query }),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(200);
  return new URL(result.url);
};

const isGistCreation = ([input, init]: Parameters<typeof fetch>) => {
  const request = new Request(input, init);
  const creation = request.url === 'https://api.github.com/gists' && request.method === 'POST';
  return creation;
};

const stalledRequest = (request: Request, started: () => void, stopped: () => void) => {
  if (request.signal.aborted) return Promise.reject(request.signal.reason);
  const response = Promise.withResolvers<Response>();
  request.signal.addEventListener(
    'abort',
    () => {
      stopped();
      response.reject(request.signal.reason);
    },
    { once: true },
  );
  started();
  return response.promise;
};

const corruptSavedLink = (address: string) => {
  requests.mockImplementation(async (input, init) => {
    const response = await fixtureFetch(input, init);
    const request = new Request(input, init);
    const toolResponse = request.url === fixture.origin + '/mcp' && request.method === 'POST';
    if (!toolResponse) return response;
    const body = await response.text();
    const text = body.replace(/https:\/\/jeffry\.in\/m2rd\/[a-f\d]+-[a-f\d]{40}/gi, address);
    return new Response(text, { status: response.status, headers: response.headers });
  });
};
