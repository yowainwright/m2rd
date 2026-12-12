import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test, type Page } from '@playwright/test';
import {
  githubFixtureFetch,
  authorizeParameters,
  exchangeFixtureCode,
  issueFixtureToken,
  signInFixture,
  startAuthFixture,
} from '../integration/auth/utils';
import { githubGistsFixture } from '../integration/github/utils';

test('continues MCP authorization through GitHub sign-in and consent', async ({ page }) => {
  const fixture = await startAuthFixture();
  const networkFetch = globalThis.fetch;
  globalThis.fetch = githubFixtureFetch(networkFetch, 909);
  try {
    const authorization = await createBrowserAuthorization(fixture);
    const handoff = await routeBrowserAuth(page, fixture.origin);
    await page.goto(`${fixture.origin}/api/auth/oauth2/authorize?${authorization.params}`);
    await expect(page.getByRole('heading', { name: 'Allow access to m2rd?' })).toBeVisible();
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Success.', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/m2rd\/consent\/\?result=success$/);
    const callback = await handoff.callback;
    const code = callback.searchParams.get('code') ?? '';
    expect(code).not.toBe('');
    expect(callback.searchParams.get('state')).toBe('fixture-state');
    const tokens = await exchangeFixtureCode(fixture.origin, { ...authorization, code });
    expect(tokens.access_token).toBeTruthy();
  } finally {
    globalThis.fetch = networkFetch;
    await fixture.close();
  }
});

test('opens the exact snapshot created by an SDK tool call in a guest browser', async ({
  page,
}) => {
  const fixture = await startAuthFixture();
  const networkFetch = globalThis.fetch;
  globalThis.fetch = githubGistsFixture(githubFixtureFetch(networkFetch, 903));
  const client = new Client(
    { name: 'm2rd browser fixture', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    const cookie = await signInFixture(fixture);
    const { access_token: token } = await issueFixtureToken(fixture, cookie);
    const url = new URL(fixture.origin + '/mcp');
    const headers = { Authorization: `Bearer ${token}` };
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    const source = 'flowchart TD\nA[SDK snapshot] -->|yes| B[Guest opened]\nA -->|no| C';
    const created = await client.callTool({ name: 'create_graph', arguments: { source } });
    expect(created.isError).not.toBe(true);
    const link = Reflect.get(created.structuredContent ?? {}, 'url');
    const address = new URL(link);
    await page.route('**/api/snapshots/*/*', async (route) => {
      const request = new URL(route.request().url());
      const proxied = new URL(request.pathname, fixture.origin);
      const response = await route.fetch({ url: proxied.href });
      await route.fulfill({ response });
    });
    await page.goto(address.pathname);
    await expect(page.locator('.react-flow__node').filter({ hasText: 'SDK snapshot' })).toHaveCount(
      1,
    );
    await expect(page.getByLabel('Edge from A to B', { exact: true })).toContainText('yes');
    await expect(page.getByLabel('Edge from A to C', { exact: true })).toContainText('no');
  } finally {
    await client.close();
    globalThis.fetch = networkFetch;
    await fixture.close();
  }
});

const createBrowserAuthorization = async (
  fixture: Awaited<ReturnType<typeof startAuthFixture>>,
) => {
  const cookie = await signInFixture(fixture);
  const redirect = fixture.frontendOrigin + '/callback';
  const resource = fixture.origin + '/mcp';
  const client = await fixture.auth.api.adminCreateOAuthClient({
    headers: new Headers({ cookie }),
    body: {
      redirect_uris: [redirect],
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      scope: 'mcp:tools offline_access',
      resources: [resource],
      require_pkce: true,
    },
  });
  const { codeVerifier, params } = authorizeParameters(client.client_id, redirect, resource);
  return { clientId: client.client_id, codeVerifier, params, redirect, resource };
};

const routeBrowserAuth = async (page: Page, origin: string) => {
  const callback = Promise.withResolvers<URL>();
  await page.route('**/api/auth/**', async (route) => {
    const request = new URL(route.request().url());
    const url = new URL(request.pathname + request.search, origin).href;
    const response = await route.fetch({ url, maxRedirects: 0 });
    await route.fulfill({ response });
  });
  await page.route('https://github.com/login/oauth/authorize?**', (route) => {
    const request = new URL(route.request().url());
    const callback = new URL(request.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('code', 'fixture-909');
    callback.searchParams.set('state', request.searchParams.get('state') ?? '');
    return route.fulfill({ status: 302, headers: { Location: callback.href } });
  });
  await page.route('**/callback?**', (route) => {
    callback.resolve(new URL(route.request().url()));
    return route.fulfill({ status: 303, headers: { Location: '/m2rd/consent/?result=success' } });
  });
  return { callback: callback.promise };
};
