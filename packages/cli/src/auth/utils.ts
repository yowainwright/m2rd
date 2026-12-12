import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createActor, fromTransition } from 'xstate';
import type {
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/client';
import { Effect } from 'effect';
import metadata from '@/public/cli.json' with { type: 'json' };
import { launchBrowser } from '../browser';

type Credentials = {
  nonce: string;
  client?: Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
  tokens?: Awaited<ReturnType<OAuthClientProvider['tokens']>>;
  discovery?: OAuthDiscoveryState;
  verifier?: string;
};
type CredentialUpdate = { type: 'update'; value: Partial<Credentials> };
export type Authorization = {
  params: URLSearchParams;
  respond: (authorized: boolean) => void;
};
type Callback = {
  redirectUrl: string;
  state: string;
  resolve: (authorization: Authorization) => void;
};

export class CliOAuthProvider implements OAuthClientProvider {
  readonly clientMetadataUrl = metadata.client_id;
  readonly clientMetadata: OAuthClientMetadata;
  readonly redirectUrl: string;
  private readonly signal: AbortSignal;
  private readonly actor = createActor(credentials).start();

  constructor(redirectUrl: string, nonce: string, signal: AbortSignal) {
    this.redirectUrl = redirectUrl;
    this.signal = signal;
    const redirect_uris = [redirectUrl];
    this.clientMetadata = { ...metadata, application_type: 'native', redirect_uris };
    this.update({ nonce });
  }

  state() {
    return this.actor.getSnapshot().context.nonce;
  }

  clientInformation() {
    return this.actor.getSnapshot().context.client;
  }

  saveClientInformation(client: Credentials['client']) {
    this.update({ client });
  }

  tokens() {
    return this.actor.getSnapshot().context.tokens;
  }

  saveTokens(tokens: Credentials['tokens']) {
    this.update({ tokens });
  }

  discoveryState() {
    return this.actor.getSnapshot().context.discovery;
  }

  saveDiscoveryState(discovery: OAuthDiscoveryState) {
    this.update({ discovery });
  }

  saveCodeVerifier(verifier: string) {
    this.update({ verifier });
  }

  codeVerifier() {
    const verifier = this.actor.getSnapshot().context.verifier;
    if (!verifier) throw new Error('The authorization verifier is unavailable.');
    return verifier;
  }

  async redirectToAuthorization(url: URL) {
    process.stderr.write(`If the browser does not open, authorize here:\n${url.href}\n`);
    const launch = launchBrowser(url).pipe(Effect.catch(() => Effect.void));
    await Effect.runPromise(launch, { signal: this.signal });
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all') {
      this.update({
        client: undefined,
        tokens: undefined,
        verifier: undefined,
        discovery: undefined,
      });
      return;
    }
    this.update({ [scope]: undefined });
  }

  close() {
    this.invalidateCredentials('all');
    this.actor.stop();
  }

  private update(value: Partial<Credentials>) {
    this.actor.send({ type: 'update', value });
  }
}

const credentials = fromTransition(
  (context: Credentials, event: CredentialUpdate) => Object.assign({}, context, event.value),
  { nonce: '' },
);

export const listenForAuthorization = async () => {
  const state = randomBytes(32).toString('base64url');
  const callback = Promise.withResolvers<Authorization>();
  const server = createServer((request, response) => {
    const redirectUrl = callbackAddress(server);
    const input = { redirectUrl, state, resolve: callback.resolve };
    receiveCallback(request, response, input);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const redirectUrl = callbackAddress(server);
  return { server, state, redirectUrl, callback: callback.promise };
};

export const closeAuthorizationListener = (server: Server) => {
  server.closeAllConnections();
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
};

export const sharingError = (cause: unknown) => {
  if (cause instanceof Error) return cause;
  return new Error('Sharing could not be completed.', { cause });
};

const callbackAddress = (server: Server) => {
  const address = server.address();
  const validAddress = address !== null && typeof address !== 'string';
  if (!validAddress) throw new Error('The sign-in listener is unavailable.');
  return `http://127.0.0.1:${address.port}/callback`;
};

const receiveCallback = (
  request: IncomingMessage,
  response: ServerResponse,
  { redirectUrl, state, resolve }: Callback,
) => {
  const url = URL.parse(request.url ?? '/', redirectUrl);
  if (!url) {
    response.writeHead(400).end('Invalid authorization callback.');
    return;
  }
  const expected = new URL(redirectUrl);
  const correctOrigin = url.origin === expected.origin && request.headers.host === expected.host;
  const correctRoute =
    request.method === 'GET' && url.pathname === expected.pathname && correctOrigin;
  if (!correctRoute) {
    response.writeHead(404).end();
    return;
  }
  if (!matchesState(url.searchParams, state)) {
    response.writeHead(400).end('Invalid authorization callback.');
    return;
  }
  const respond = (authorized: boolean) => respondToAuthorization(response, authorized);
  resolve({ params: url.searchParams, respond });
};

const respondToAuthorization = (response: ServerResponse, authorized: boolean) => {
  if (!authorized) {
    response.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    response.end('Sign-in was cancelled, denied, or could not be completed.');
    return;
  }
  const origin = process.env.M2RD_FRONTEND_ORIGIN ?? metadata.client_uri;
  const location = new URL('/m2rd/consent/?result=success', origin).href;
  response.writeHead(303, {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  response.end();
};

const matchesState = (params: URLSearchParams, state: string) => {
  const values = params.getAll('state');
  if (values.length !== 1) return false;
  const supplied = Buffer.from(values[0]);
  const expected = Buffer.from(state);
  const sameLength = supplied.length === expected.length;
  if (!sameLength) return false;
  return timingSafeEqual(supplied, expected);
};
