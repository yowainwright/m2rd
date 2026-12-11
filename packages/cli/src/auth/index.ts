import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { Effect, Exit, Schema } from 'effect';
import project from '@/package.json' with { type: 'json' };
import metadata from '@/public/cli.json' with { type: 'json' };
import {
  CliOAuthProvider,
  closeAuthorizationListener,
  listenForAuthorization,
  sharingError,
} from './utils';
import type { Authorization } from './utils';

type ShareSession = {
  client: Client;
  transport: StreamableHTTPClientTransport;
  callback: Promise<Authorization>;
  provider: CliOAuthProvider;
  url: URL;
  fetch: typeof fetch;
};

const snapshotPath = /^\/m2rd\/([a-f\d]+)-([a-f\d]{40})$/i;

const shareSession = Effect.gen(function* () {
  const listener = yield* Effect.acquireRelease(
    Effect.tryPromise({ try: listenForAuthorization, catch: sharingError }),
    ({ server }) => Effect.promise(() => closeAuthorizationListener(server)),
  );
  const controller = new AbortController();
  const provider = yield* Effect.acquireRelease(
    Effect.sync(
      () => new CliOAuthProvider(listener.redirectUrl, listener.state, controller.signal),
    ),
    (provider) => Effect.sync(() => provider.close()),
  );
  const client = new Client(
    { name: 'm2rd CLI', version: project.version },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => client.close()));
  const sessionFetch = fetchWithAbort(controller.signal);
  const origin = process.env.M2RD_API_ORIGIN ?? 'https://m2rd-api.jeffry.in';
  const url = new URL('/mcp', origin);
  const transport = new StreamableHTTPClientTransport(url, {
    authProvider: provider,
    fetch: sessionFetch,
  });
  yield* Effect.addFinalizer(() => Effect.promise(() => transport.close()));
  yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
  return { client, transport, callback: listener.callback, provider, url, fetch: sessionFetch };
});

export const shareDiagram = (source: string) =>
  Effect.scoped(
    shareSession.pipe(
      Effect.flatMap((session) => saveDiagram(session, source)),
      Effect.tap((url) => Effect.sync(() => process.stdout.write(`${url}\n`))),
      Effect.asVoid,
      Effect.timeout('5 minutes'),
    ),
  );

const saveDiagram = (session: ShareSession, source: string) =>
  Effect.gen(function* () {
    yield* connectSession(session);
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        session.client.callTool({ name: 'create_graph', arguments: { source } }, { signal }),
      catch: sharingError,
    });
    return yield* Effect.try({ try: () => readSharedUrl(result), catch: sharingError });
  });

const connectSession = (session: ShareSession) =>
  Effect.gen(function* () {
    const connect = Effect.tryPromise({
      try: () => session.client.connect(session.transport),
      catch: sharingError,
    });
    const result = yield* Effect.result(connect);
    if (result._tag === 'Success') return;
    if (!(result.failure instanceof UnauthorizedError)) return yield* Effect.fail(result.failure);
    yield* finishAuthorization(session);
  });

const finishAuthorization = (session: ShareSession) =>
  Effect.gen(function* () {
    const callback = yield* Effect.promise(() => session.callback);
    yield* Effect.tryPromise({
      try: () => session.transport.finishAuth(callback.params),
      catch: () => new Error('Sign-in was cancelled, denied, or could not be completed.'),
    }).pipe(Effect.onExit((exit) => Effect.sync(() => callback.respond(Exit.isSuccess(exit)))));
    const transport = new StreamableHTTPClientTransport(session.url, {
      authProvider: session.provider,
      fetch: session.fetch,
    });
    yield* Effect.addFinalizer(() => Effect.promise(() => transport.close()));
    yield* Effect.tryPromise({ try: () => session.client.connect(transport), catch: sharingError });
  });

const readSharedUrl = (result: CallToolResult) => {
  if (result.isError) {
    const parts = result.content.flatMap((item) => (item.type === 'text' ? [item.text] : []));
    const message = parts.join('\n').trim();
    throw new Error(message || 'Sharing did not return a saved diagram link.');
  }
  const schema = Schema.Struct({ url: Schema.String });
  const { url: value } = Schema.decodeUnknownSync(schema)(result.structuredContent);
  const url = new URL(value);
  const site = new URL(metadata.client_uri);
  const siteLink = url.origin === site.origin;
  const canonical = value === url.href;
  const diagramLink = snapshotPath.test(url.pathname);
  const extraParts = url.search || url.hash || url.username || url.password;
  const validLink = siteLink && canonical && diagramLink && !extraParts;
  if (!validLink) throw new Error('Sharing returned an invalid diagram link.');
  return value;
};

const fetchWithAbort =
  (signal: AbortSignal): typeof fetch =>
  (input, init) => {
    const inputSignal = input instanceof Request ? input.signal : undefined;
    const requestSignal = init?.signal ?? inputSignal;
    const combined = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
    const options = { ...init, signal: combined };
    return fetch(input, options);
  };
