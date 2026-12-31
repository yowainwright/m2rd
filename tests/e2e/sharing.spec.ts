import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Snapshot } from '@/app/graph/snapshot';

test('opens fragment Mermaid as a guest without saving a diagram', async ({ page }) => {
  const source = 'flowchart LR; A[Guest import] --> B[Ready]';
  const fragment = new URLSearchParams({ source });
  await page.goto(`./#${fragment}`);
  await expect(page.locator('.cm-content')).toHaveText(source);
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Guest import' })).toHaveCount(
    1,
  );
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/#/);
});

test('signs in a guest and finishes sharing', async ({ page }) => {
  await stubGitHub(page, 902);
  await page.goto('./');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
});

[
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
  { name: 'mobile', viewport: { width: 320, height: 640 } },
].forEach(({ name, viewport }) => {
  test.describe(`account ${name}`, () => {
    test.use({ viewport });
    test('keeps account actions separate from sharing with keyboard access', checkAccountControls);
    test('shares the default sequence after an SVG export', checkDefaultShare);
    test('shows a loader until the shared link is copied', checkShareProgress);
  });
});

test('shows the standard Avatar fallback when the GitHub image fails', async ({
  page,
}, testInfo) => {
  await stubGitHub(page, 908);
  await page.route('https://example.com/photo', (route) => route.abort());
  await page.goto('./');
  await signInGitHub(page);
  await expect(page.getByRole('button', { name: 'GitHub account' })).toHaveText('GH');
  await page.screenshot({ path: testInfo.outputPath('account-avatar-fallback.png') });
});

[
  {
    name: 'rejected authentication',
    unavailable: false,
    message: 'The sign-in origin is not allowed.',
  },
  { name: 'an unavailable API', unavailable: true, message: 'Failed to fetch' },
].forEach(({ name, unavailable, message }) => {
  test(`shows ${name} without losing local edits`, async ({ page }) => {
    await page.route(`${getFixtureApi()}/api/auth/sign-in/social`, (route) => {
      if (unavailable) return route.abort('failed');
      return route.fulfill({ status: 403, json: { message } });
    });
    await page.goto('./');
    await replaceMermaid(page, 'Preserved sign-in edit');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('menuitem', { name: 'github signin', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Operation error' });
    const expected = `GitHub sign-in: ${message}`;
    await expect(error).toContainText(expected);
    await expect(error).not.toContainText('An error occurred in Effect.tryPromise');
    await error.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(page.locator('.cm-content')).toContainText('Preserved sign-in edit');
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('.cm-content')).toContainText('Preserved sign-in edit');
  });
});

test('creates a different Gist for each deliberate Share and leaves the original snapshot unchanged', async ({
  page,
}) => {
  await stubGitHub(page, 907);
  await page.goto('./');
  await replaceMermaid(page, 'Original share');
  await signInGitHub(page);
  const first = await (await saveToGitHub(page)).json();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first.url);
  await replaceMermaid(page, 'Later share');
  const second = await (await saveToGitHub(page)).json();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(second.url);
  expect(second.gistId).not.toBe(first.gistId);
  const original = await page.request.get(
    `${getFixtureApi()}/api/snapshots/${first.gistId}/${first.revision}`,
  );
  expect(original.ok()).toBe(true);
  expect((await original.json()).snapshot.records.input.source).toContain('Original share');
  await expect(page.locator('.cm-content')).toContainText('Later share');
  await expect(
    page.getByRole('navigation', { name: 'Saved graphs' }).getByRole('link'),
  ).toHaveCount(2);
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText('Later share');
  await expect(
    page.getByRole('navigation', { name: 'Saved graphs' }).getByRole('link'),
  ).toHaveCount(2);
});

[false, true].forEach((dismissed) => {
  test(`retries copying without another Gist after dismissal: ${dismissed}`, async ({
    page,
  }, testInfo) => {
    if (dismissed) await page.setViewportSize({ width: 320, height: 640 });
    await stubGitHub(page, 909);
    await page.goto('./');
    await replaceMermaid(page, 'Clipboard retry');
    await signInGitHub(page);
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: () =>
          Promise.reject(new DOMException('Clipboard permission denied.', 'NotAllowedError')),
      });
    });
    let saveCount = 0;
    page.on('request', (request) => {
      const isSave =
        request.url() === `${getFixtureApi()}/api/snapshots` && request.method() === 'POST';
      if (isSave) saveCount += 1;
    });
    const saved = await (await saveToGitHub(page)).json();
    const error = page.getByRole('dialog', { name: 'Link not copied', exact: true });
    await expect(error).toContainText('Your graph was shared');
    await expect(page.locator('[data-sonner-toast][data-type="loading"]')).toHaveCount(0);
    if (dismissed) await error.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'));
    await page.route(`${getFixtureApi()}/api/auth/get-session`, (route) => route.abort('failed'));
    const control = dismissed ? page : error;
    const copy = control.getByRole('button', { name: 'Copy saved link', exact: true });
    await expect(copy).toBeInViewport({ ratio: 1 });
    if (dismissed) await page.screenshot({ path: testInfo.outputPath('copy-retry-dismissed.png') });
    await copy.click();
    await expect(error).toBeHidden();
    await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(saved.url);
    expect(saveCount).toBe(1);
  });
});

test('preserves the snapshot URL through viewing and reload until the source is edited', async ({
  page,
}) => {
  await stubGitHub(page, 911);
  await page.goto('./');
  await replaceMermaid(page, 'Published source');
  const original = await saveAndSignIn(page);
  const snapshotUrl = new URL(new URL(original).pathname, page.url()).href;
  await page.goto(snapshotUrl);
  const published = page.locator('.react-flow__node').filter({ hasText: 'Published source' });
  const savedGraphs = page.getByRole('navigation', { name: 'Saved graphs' });
  const rows = savedGraphs.getByRole('link');
  await expect(published).toHaveCount(1);
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(snapshotUrl);
  await published.click();
  await expect(page).toHaveURL(snapshotUrl);
  await page.reload();
  await expect(published).toHaveCount(1);
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(snapshotUrl);
  await page.getByRole('button', { name: 'GitHub account', exact: true }).click();
  await page.getByRole('menuitem', { name: 'signout', exact: true }).click();
  await signInGitHub(page);
  await expect(published).toHaveCount(1);
  await expect(page).toHaveURL(snapshotUrl);
  await replaceMermaid(page, 'Local source edit');
  await expect(page).toHaveURL(new URL('/m2rd/', snapshotUrl).href);
  await saveLocalEditAndReload(page, 'Local source edit');
  await page.goto(snapshotUrl);
  await expect(published).toHaveCount(1);
  await expect(page).toHaveURL(snapshotUrl);
});

test('returns to the local URL for canvas edits and local version selection', async ({ page }) => {
  await stubGitHub(page, 912);
  await page.goto('./');
  await replaceMermaid(page, 'Author fixture');
  const original = await saveAndSignIn(page);
  const snapshotUrl = new URL(new URL(original).pathname, page.url()).href;
  const localUrl = new URL('/m2rd/', snapshotUrl).href;
  const node = page.locator('.react-flow__node').filter({ hasText: 'Author fixture' });
  await page.goto(snapshotUrl);
  await expect(node).toBeVisible();
  const bounds = await node.boundingBox();
  if (!bounds) throw new Error('Published node is unavailable.');
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 25, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(localUrl);
  await page.goto(snapshotUrl);
  await editAuthorNode(page);
  await expect(page).toHaveURL(localUrl);
  await saveLocalEditAndReload(page, 'Author fixture');
  await page.goto(snapshotUrl);
  await expect(node).not.toHaveCSS('background-color', 'rgb(239, 68, 68)');
  await expect(page).toHaveURL(snapshotUrl);
  const history = page.getByRole('region', { name: 'Version history' });
  await history.getByRole('button', { name: /^v1 / }).click();
  await expect(page).toHaveURL(localUrl);
});

test('shares a guest edit after direct sign-in and preserves it when another browser shares edits', async ({
  page,
  browser,
}) => {
  await stubGitHub(page, 901);
  await page.goto('./');
  await replaceMermaid(page, 'Author fixture');
  await editAuthorNode(page);
  const original = await saveAndSignIn(page);
  await expectCapturedColor(page, original);

  const recipient = await browser.newContext({ viewport: { width: 320, height: 640 } });
  try {
    const shared = await recipient.newPage();
    await stubGitHub(shared, 902);
    await shared.goto(new URL(new URL(original).pathname, page.url()).href);
    const originalNode = shared.locator('.react-flow__node').filter({ hasText: 'Author fixture' });
    await expect(originalNode).toHaveCSS('background-color', 'rgb(239, 68, 68)');
    await shared.reload();
    await expect(originalNode).toHaveCount(1);
    await shared.getByRole('button', { name: 'Toggle Sidebar' }).click();
    const savedGraphs = shared.getByRole('navigation', { name: 'Saved graphs' });
    await expect(savedGraphs.getByRole('link')).toHaveCount(1);
    await shared.getByRole('button', { name: 'Close sidebar', exact: true }).click();
    await replaceMermaid(shared, 'Recipient edit');
    await saveLocalEditAndReload(shared, 'Recipient edit');
    const fork = await saveAndSignIn(shared);
    expect(new URL(fork).pathname).not.toBe(new URL(original).pathname);
    const pagePath = new URL(new URL(original).pathname, page.url()).href;
    await page.goto(pagePath);
    await expect(
      page.locator('.react-flow__node').filter({ hasText: 'Author fixture' }),
    ).toHaveCount(1);
  } finally {
    await recipient.close();
  }
});

test('keeps cached diagrams while continuing snapshot pages within the active account', async ({
  page,
}) => {
  await stubGitHub(page, 905);
  await page.goto('./');
  await replaceMermaid(page, 'Paged list');
  await signInGitHub(page);
  await expect(page.locator('.cm-content')).toContainText('Paged list');
  const original = await (await saveToGitHub(page)).json();
  const published = await page.request.get(
    `${getFixtureApi()}/api/snapshots/${original.gistId}/${original.revision}`,
  );
  const { snapshot } = await published.json();
  const list = `${getFixtureApi()}/api/snapshots`;
  await stubAccountSwitch(page, list, snapshot);
  await page.reload();
  const navigation = page.getByRole('navigation', { name: 'Saved graphs' });
  const more = page.getByRole('button', { name: /Load more|Retry loading/ });
  await expect(page.getByRole('link', { name: 'First page graph' })).toBeVisible();
  await expect(more).toHaveCount(0);
  await navigation.locator('[data-sidebar="menu-item"]').last().scrollIntoViewIfNeeded();
  await expect(page.getByRole('link', { name: 'Second page graph' })).toBeVisible();
  await navigation.locator('[data-sidebar="menu-item"]').last().scrollIntoViewIfNeeded();
  await expect(page.getByRole('link', { name: 'New account graph' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'First page graph' })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Second page graph' })).toHaveCount(1);
  await navigation.locator('[data-sidebar="menu-item"]').last().scrollIntoViewIfNeeded();
  await expect(page.getByRole('link', { name: 'New account second page' })).toBeVisible();
  await expect(more).toHaveCount(0);
  await page.route(
    (url) => url.pathname === '/api/snapshots',
    (route) => route.fulfill({ status: 401 }),
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New account graph' })).toHaveCount(1);
  await expect(more).toHaveCount(0);
});

test('keeps newer edits through a delayed unauthorized save and sign-in', async ({ page }) => {
  await stubGitHub(page, 903);
  await page.goto('./');
  await signInGitHub(page);
  await replaceMermaid(page, 'Captured edit');
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    `${getFixtureApi()}/api/snapshots`,
    async (route) => {
      requested.resolve();
      await release.promise;
      await route.fulfill({ status: 401, json: { error: 'Sign in with GitHub again.' } });
    },
    { times: 1 },
  );
  try {
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await requested.promise;
    await replaceMermaid(page, 'Newer edit');
  } finally {
    release.resolve();
  }
  await expect(page).toHaveURL(/\?save=/);
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Newer edit' })).toHaveCount(1);
  await expect(page.locator('.cm-content')).toContainText('Newer edit');
  await page.reload();
  await expect(page.locator('.react-flow__node').filter({ hasText: 'Newer edit' })).toHaveCount(1);
});

test('shows a missing shared-link error to a first-time visitor', async ({ page }) => {
  const revision = 'a'.repeat(40);
  const missing = page.waitForResponse(`${getFixtureApi()}/api/snapshots/ffff/${revision}`);
  await page.goto(`./ffff-${revision}`);
  const response = await missing;
  expect(response.status()).toBe(404);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/m2rd\/$/);
});

test('discards an unconfirmed save after warning and shares the current edits with a new save ID', async ({
  page,
}) => {
  await stubGitHub(page, 904);
  await page.goto('./');
  await replaceMermaid(page, 'Saved baseline');
  await saveAndSignIn(page);
  await replaceMermaid(page, 'Unconfirmed edit');
  const previousSaveId = await failNextGitHubSave(page);
  await page.reload();
  await expect(
    page.locator('.react-flow__node').filter({ hasText: 'Unconfirmed edit' }),
  ).toHaveCount(1);
  await replaceMermaid(page, 'Restarted edit');
  const retry = await saveToGitHub(page);
  expect(retry.status()).toBe(409);
  const pending = JSON.parse(retry.request().postDataJSON().snapshot);
  expect(pending.saveId).toBe(previousSaveId);
  await discardPendingSave(page);
  const saved = await saveToGitHub(page);
  expect(saved.ok()).toBe(true);
  const current = JSON.parse(saved.request().postDataJSON().snapshot);
  expect(current.saveId).not.toBe(previousSaveId);
  const { gistId, revision } = await saved.json();
  const restored = await page.request.get(`${getFixtureApi()}/api/snapshots/${gistId}/${revision}`);
  expect(restored.ok()).toBe(true);
  expect((await restored.json()).snapshot.records.input.source).toContain('Restarted edit');
});

async function checkAccountControls({ page }: { page: Page }, testInfo: TestInfo) {
  await stubGitHub(page, 906);
  const avatar = await readFile(new URL('../../public/github.svg', import.meta.url));
  await page.route('https://example.com/photo', (route) =>
    route.fulfill({ body: avatar, contentType: 'image/svg+xml' }),
  );
  await page.route(`${getFixtureApi()}/api/snapshots`, (route) => {
    expect(route.request().method()).toBe('GET');
    return route.continue();
  });
  await page.goto('./');
  await replaceMermaid(page, 'Account-only edit');
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await expect(page.getByRole('menuitem')).toHaveText(['github signin']);
  await page.getByRole('menuitem', { name: 'github signin', exact: true }).press('Enter');
  const account = page.getByRole('button', { name: 'GitHub account', exact: true });
  await expect(account.locator('img')).toBeVisible();
  await expect(account.locator('img')).toHaveAttribute('src', 'https://example.com/photo');
  await expect(page.locator('.cm-content')).toContainText('Account-only edit');
  const share = page.getByRole('button', { name: 'Share', exact: true });
  await expect(share.locator('svg.lucide-share')).toBeVisible();
  await expect(share).not.toHaveAttribute('aria-haspopup');
  await share.hover();
  await expect(page.getByRole('tooltip')).toHaveText('share');
  await page.screenshot({ path: testInfo.outputPath('account-signed-in.png') });
  await page.mouse.move(0, 0);
  await share.focus();
  await expect(page.getByRole('tooltip')).toHaveText('share');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await account.press('Enter');
  await expect(page.getByRole('menuitem')).toHaveText(['signout']);
  await page.screenshot({ path: testInfo.outputPath('account-dropdown.png') });
  await page.getByRole('menuitem', { name: 'signout', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(share).toBeVisible();
  await expect(page.locator('.cm-content')).toContainText('Account-only edit');
}

async function checkShareProgress({ page }: { page: Page }, testInfo: TestInfo) {
  await stubGitHub(page, 913);
  await page.goto('./');
  await replaceMermaid(page, 'Share progress');
  await signInGitHub(page);
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`${getFixtureApi()}/api/snapshots`, async (route) => {
    requested.resolve();
    await release.promise;
    await route.continue();
  });
  const saved = saveToGitHub(page);
  const loading = page.locator('[data-sonner-toast][data-type="loading"]');
  try {
    await requested.promise;
    await expect(loading).toBeVisible();
    await expect(loading).toContainText('link generating');
    await expect(loading).toBeInViewport({ ratio: 1 });
    await expect(loading).toHaveCSS('opacity', '1');
    await expect(loading.locator('.sonner-loading-wrapper')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('share-loading.png') });
  } finally {
    release.resolve();
    await saved;
  }
  const result = await (await saved).json();
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible();
  await expect(loading).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(result.url);
}

async function checkDefaultShare({ page }: { page: Page }, testInfo: TestInfo) {
  await stubGitHub(page, 910);
  await page.goto('./');
  await expect(page.locator('.react-flow__node-sequenceParticipant')).toHaveCount(5);
  await signInGitHub(page);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await page.getByRole('menuitem', { name: 'SVG', exact: true }).click();
  await downloaded;
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const confirmation = page.getByText('Link copied', { exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('share-link-copied.png') });
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const path = new URL(link).pathname;
  const [gistId, revision] = path.split('/').at(-1)!.split('-');
  const response = await page.request.get(`${getFixtureApi()}/api/snapshots/${gistId}/${revision}`);
  expect(response.ok()).toBe(true);
  const { snapshot } = await response.json();
  expect(Buffer.byteLength(snapshot.svg.text)).toBeLessThanOrEqual(512 * 1024);
  expect(snapshot.records.input.source).toContain('Install command via shell hook');
  await page.goto(new URL(path, page.url()).href);
  await expect(page.locator('.react-flow__node-sequenceParticipant')).toHaveCount(5);
  await expect(page.locator('.cm-content')).toContainText('Install command via shell hook');
}

const failNextGitHubSave = async (page: Page) => {
  const url = `${getFixtureApi()}/api/snapshots`;
  await page.route(url, (route) => route.abort('failed'), { times: 1 });
  const failed = page.waitForEvent('requestfailed', (request) => request.url() === url);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const request = await failed;
  await expect(page.getByRole('dialog', { name: 'GitHub error', exact: true })).toBeVisible();
  await expect(page.locator('[data-sonner-toast][data-type="loading"]')).toHaveCount(0);
  return JSON.parse(request.postDataJSON().snapshot).saveId;
};

const saveAndSignIn = async (page: Page) => {
  await signInGitHub(page);
  const response = await saveToGitHub(page);
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const saved = await response.json();
  return String(saved.url);
};

const saveToGitHub = async (page: Page) => {
  const response = page.waitForResponse((result) => {
    const saves = result.url() === `${getFixtureApi()}/api/snapshots`;
    const posts = result.request().method() === 'POST';
    return saves && posts;
  });
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  return response;
};

const discardPendingSave = async (page: Page) => {
  const error = page.getByRole('dialog', { name: 'GitHub error', exact: true });
  await error.getByRole('button', { name: 'Discard pending save…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Discard pending GitHub save?' });
  await expect(dialog).toContainText('may create a duplicate');
  await dialog.getByRole('button', { name: 'Keep pending save', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(error.getByRole('button', { name: 'Retry GitHub save', exact: true })).toBeEnabled();
  await error.getByRole('button', { name: 'Discard pending save…', exact: true }).click();
  await dialog.getByRole('button', { name: 'Discard pending save', exact: true }).click();
  await expect(dialog).toBeHidden();
};

const editAuthorNode = async (page: Page) => {
  const node = page.locator('.react-flow__node').filter({ hasText: 'Author fixture' });
  await page.getByRole('button', { name: 'fit view', exact: true }).click();
  await node.click();
  await page.getByRole('button', { name: 'adj diagram', exact: true }).click();
  await page.getByLabel('Fill').fill('#ef4444');
  await expect(node).toHaveCSS('background-color', 'rgb(239, 68, 68)');
};

const expectCapturedColor = async (page: Page, link: string) => {
  const file = new URL(link).pathname.split('/').at(-1);
  const [id, revision] = (file ?? '').split('-');
  const api = getFixtureApi();
  const response = await page.request.get(`${api}/api/snapshots/${id}/${revision}`);
  expect(response.ok()).toBe(true);
  const { snapshot } = await response.json();
  expect(snapshot.svg.text).toContain('rgb(239, 68, 68)');
};

const stubAccountSwitch = async (page: Page, list: string, snapshot: Snapshot) => {
  const pages = [
    { url: list, owner: 'first', gistId: 'a001', title: 'First page graph', next: 2 },
    {
      url: list + '?page=2&account=first',
      owner: 'first',
      gistId: 'b002',
      title: 'Second page graph',
      next: 3,
    },
    {
      url: list + '?page=3&account=first',
      owner: 'second',
      gistId: 'c003',
      title: 'New account graph',
      next: 2,
    },
    {
      url: list + '?page=2&account=second',
      owner: 'second',
      gistId: 'd004',
      title: 'New account second page',
    },
  ];
  for (const item of pages) {
    await stubSnapshotPage(page, item.url, item, snapshot);
  }
};

const stubSnapshotPage = async (
  page: Page,
  url: string,
  { owner, gistId, title, next }: { owner: string; gistId: string; title: string; next?: number },
  snapshot: Snapshot,
) => {
  const revision = 'a'.repeat(40);
  const headers = new Headers({
    'M2rd-Account-Id': owner,
    'Access-Control-Expose-Headers': 'Link, M2rd-Account-Id',
  });
  if (next) headers.set('Link', `</api/snapshots?page=${next}&account=${owner}>; rel="next"`);
  const json = snapshotPageItems(gistId, title, snapshot);
  await page.route(`${getFixtureApi()}/api/snapshots/${gistId}/${revision}`, (route) =>
    route.fulfill({ json: { snapshot: json[0].snapshot, fileName: 'snapshot.json' } }),
  );
  return page.route(
    (target) => matchesSnapshotPage(target, new URL(url)),
    (route) => route.fulfill({ json, headers: Object.fromEntries(headers) }),
  );
};

function snapshotPageItems(firstId: string, title: string, snapshot: Snapshot) {
  const revision = 'a'.repeat(40);
  return Array.from({ length: 20 }, (_, offset) => {
    const gistId = (parseInt(firstId, 16) + offset).toString(16);
    const name = offset === 0 ? title : `Snapshot ${gistId}`;
    const workspace = Object.assign({}, snapshot.records.workspace, { name });
    const records = Object.assign({}, snapshot.records, { workspace });
    const published = Object.assign({}, snapshot, { records });
    const url = `/m2rd/${gistId}-${revision}`;
    return { gistId, revision, title: name, url, fileName: 'snapshot.json', snapshot: published };
  });
}

function matchesSnapshotPage(target: URL, expected: URL) {
  const samePath = target.origin === expected.origin && target.pathname === expected.pathname;
  const samePage = target.searchParams.get('page') === expected.searchParams.get('page');
  const sameOwner = target.searchParams.get('account') === expected.searchParams.get('account');
  const sameRoute = samePath && samePage;
  return sameRoute && sameOwner;
}

const replaceMermaid = async (page: Page, label: string) => {
  const source = `flowchart LR\nA[${label}] --> B[End]`;
  await page.locator('.cm-content').fill(source);
  await expect(page.locator('.react-flow__node').filter({ hasText: label })).toHaveCount(1);
};

const saveLocalEditAndReload = async (page: Page, label: string) => {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('.react-flow__node').filter({ hasText: label })).toHaveCount(1);
};

const signInGitHub = async (page: Page) => {
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('menuitem', { name: 'github signin', exact: true }).click();
  await expect(page.getByRole('button', { name: 'GitHub account', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  expect(page.url()).not.toContain('/sign-in/');
};

const stubGitHub = async (page: Page, id: number) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('https://github.com/login/oauth/authorize?**', (route) => {
    const request = new URL(route.request().url());
    const callback = new URL(request.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('code', `fixture-${id}`);
    callback.searchParams.set('state', request.searchParams.get('state') ?? '');
    return route.fulfill({ status: 302, headers: { Location: callback.href } });
  });
};

const getFixtureApi = () => {
  const port = process.env.M2RD_TEST_API_PORT ?? '54785';
  return `http://127.0.0.1:${port}`;
};
