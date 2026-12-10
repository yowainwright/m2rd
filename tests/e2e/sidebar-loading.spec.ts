import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { DEFAULT_SETTINGS } from '@/app/graph/constants';

type CatalogOptions = {
  emptyFirst?: boolean;
  delaySecond?: boolean;
  failFirst?: boolean;
  duplicateSecond?: boolean;
  firstCount?: number;
};

const revision = 'a'.repeat(40);
const api = `http://127.0.0.1:${process.env.M2RD_TEST_API_PORT ?? '54785'}`;
const accountHeaders = {
  'M2rd-Account-Id': 'owner',
  'Access-Control-Expose-Headers': 'Link, M2rd-Account-Id',
};

[
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
  { name: 'mobile', viewport: { width: 320, height: 640 } },
].forEach(({ name, viewport }) => {
  test.describe(`combined sidebar ${name}`, () => {
    test.use({ viewport });
    test(
      'loads local first, imports one page per scroll, and preserves the editor',
      checkPagination,
    );
  });
});

test('shows no pagination action after an empty page and does not scan ahead', async ({ page }) => {
  const fixture = await stubCatalog(page, { emptyFirst: true });
  await openSignedInWorkspace(page);
  const navigation = await openSidebar(page);
  await expect(
    navigation.getByRole('button', { name: 'Load more diagrams', exact: true }),
  ).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expect(fixture.pages).toEqual([1]);
});

test('shows no pagination action or automatic retry after a failed page', async ({ page }) => {
  const fixture = await stubCatalog(page, { failFirst: true });
  await openSignedInWorkspace(page);
  const navigation = await openSidebar(page);
  await expect(navigation.getByRole('alert')).toContainText('Saved graphs are unavailable');
  await page.waitForLoadState('networkidle');
  expect(fixture.pages).toEqual([1]);
  await expect(
    navigation.getByRole('button', { name: 'Retry loading diagrams', exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(navigation.getByRole('link')).toHaveCount(20);
  expect(fixture.pages).toEqual([1, 1]);
});

test('does not scan ahead after a page containing only cached Gists', async ({ page }) => {
  const fixture = await stubCatalog(page, { duplicateSecond: true });
  await openSignedInWorkspace(page);
  const navigation = await openSidebar(page);
  await expect(navigation.getByRole('link')).toHaveCount(20);
  await page.waitForLoadState('networkidle');
  await scrollToEnd(navigation);
  await expect.poll(() => fixture.pages).toEqual([1, 2]);
  await page.waitForLoadState('networkidle');
  expect(fixture.pages).toEqual([1, 2]);
  await expect(navigation.getByRole('link')).toHaveCount(20);
  await scrollToEnd(navigation);
  await expect(navigation.getByRole('link')).toHaveCount(40);
  expect(fixture.pages).toEqual([1, 2, 3]);
});

test('does not request another page before 20 diagrams are displayed', async ({ page }) => {
  const fixture = await stubCatalog(page, { firstCount: 18 });
  await openSignedInWorkspace(page);
  const navigation = await openSidebar(page);
  await expect(navigation.getByRole('link')).toHaveCount(18);
  await scrollToEnd(navigation);
  await page.waitForLoadState('networkidle');
  expect(fixture.pages).toEqual([1]);
  await expect(navigation.getByRole('button', { name: /Load more|Retry loading/ })).toHaveCount(0);
});

[100, 101].forEach((count) => {
  test(`does not automatically list or fetch snapshots with ${count} stored diagrams`, async ({
    page,
  }) => {
    const fixture = await stubCatalog(page);
    await page.goto('./');
    await seedSavedGraphs(page, count);
    await signIn(page);
    const navigation = await openSidebar(page);
    await expect(navigation.locator('[data-sidebar="menu-button"]')).toHaveCount(count);
    await navigation.evaluate((element) => {
      element.parentElement!.scrollTop = element.parentElement!.scrollHeight;
    });
    await page.waitForLoadState('networkidle');
    await page.reload();
    await expect(page.getByRole('button', { name: 'GitHub account', exact: true })).toBeVisible();
    expect(fixture.pages).toEqual([]);
    expect(fixture.reads).toEqual([]);
    const path = `/m2rd/c8-${revision}`;
    await page.goto(new URL(path, page.url()).href);
    await expect(page.locator('.cm-content')).toContainText('Remote 199');
    await expect(page).toHaveURL(new URL(path, page.url()).href);
    expect(fixture.pages).toEqual([]);
    expect(fixture.reads).toEqual(['c8']);
  });
});

async function checkPagination({ page }: { page: Page }, testInfo: TestInfo) {
  const fixture = await stubCatalog(page, { delaySecond: true });
  await openSignedInWorkspace(page);
  const navigation = await openSidebar(page);
  await expect(navigation.getByRole('link')).toHaveCount(20);
  await expect(navigation.getByRole('button', { name: /Load more|Retry loading/ })).toHaveCount(0);
  await navigation.evaluate((element) => {
    const root = element.parentElement!;
    root.scrollTop = (root.scrollHeight - root.clientHeight) / 2;
  });
  await page.waitForLoadState('networkidle');
  expect(fixture.pages).toEqual([1]);
  await expect(navigation.locator('[data-sidebar="menu-button"]').first()).toHaveJSProperty(
    'tagName',
    'BUTTON',
  );
  await expect(navigation.getByRole('link', { name: 'Remote 0', exact: true })).toHaveAttribute(
    'href',
    `https://jeffry.in/m2rd/1-${revision}`,
  );
  try {
    await checkPendingPage(page, fixture, testInfo);
  } finally {
    fixture.release.resolve();
  }
  await openSidebar(page);
  await expect(navigation.getByRole('link')).toHaveCount(40);
  await closeMobileSidebar(page);
  await expect(page.locator('.cm-content')).toContainText('Draft during import');
  expect(fixture.pages).toEqual([1, 2]);
  await page.getByRole('button', { name: 'GitHub account', exact: true }).click();
  await page.getByRole('menuitem', { name: 'signout', exact: true }).click();
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText('Draft during import');
  await openSidebar(page);
  await expect(navigation.getByRole('link')).toHaveCount(40);
  expect(fixture.pages).toEqual([1, 2]);
}

async function checkPendingPage(
  page: Page,
  fixture: Awaited<ReturnType<typeof stubCatalog>>,
  testInfo: TestInfo,
) {
  const navigation = page.getByRole('navigation', { name: 'Saved graphs' });
  await scrollToEnd(navigation);
  await fixture.requested.promise;
  const loading = navigation.getByRole('status', { name: 'Loading saved diagrams' });
  await expect(loading).toBeVisible();
  await expect(loading).toBeInViewport({ ratio: 1 });
  await expect(loading.locator('[data-sidebar="menu-skeleton"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('sidebar-loading.png') });
  expect(fixture.pages).toEqual([1, 2]);
  await closeMobileSidebar(page);
  await replaceSource(page, 'Draft during import');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
}

async function stubCatalog(page: Page, options: CatalogOptions = {}) {
  const requests: { pages: number[]; reads: string[] } = { pages: [], reads: [] };
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) => url.origin === api && url.pathname === '/api/snapshots',
    async (route) => {
      const url = new URL(route.request().url());
      const number = Number(url.searchParams.get('page') ?? '1');
      requests.pages = requests.pages.concat(number);
      const failed = options.failFirst && requests.pages.length === 1;
      if (failed) return route.fulfill({ status: 503 });
      const delayed = number === 2 && options.delaySecond;
      if (delayed) {
        requested.resolve();
        await release.promise;
      }
      const headers = catalogHeaders(number, options.duplicateSecond);
      const snapshots = catalogSnapshots(number, options);
      const empty = options.emptyFirst && number === 1;
      const json = empty ? [] : snapshots;
      await route.fulfill({ json, headers });
    },
  );
  await page.route(`${api}/api/snapshots/*/*`, async (route) => {
    const gistId = new URL(route.request().url()).pathname.split('/').at(-2)!;
    requests.reads = requests.reads.concat(gistId);
    const index = parseInt(gistId, 16) - 1;
    await route.fulfill({
      json: { snapshot: publishedSnapshot(index), fileName: 'snapshot.json' },
    });
  });
  await stubSignIn(page);
  return Object.assign(requests, { requested, release });
}

function catalogHeaders(page: number, duplicateSecond?: boolean) {
  const headers: Record<string, string> = Object.assign({}, accountHeaders);
  const hasNext = page === 1 || Boolean(duplicateSecond && page === 2);
  if (hasNext) headers.Link = `</api/snapshots?page=${page + 1}&account=owner>; rel="next"`;
  return headers;
}

function catalogSnapshots(page: number, options: CatalogOptions) {
  const duplicate = options.duplicateSecond && page === 2;
  const start = duplicate ? 0 : (page - 1) * 20;
  const firstCount = options.firstCount ?? 20;
  const length = page === 1 ? firstCount : 20;
  return Array.from({ length }, (_, offset) => snapshotLink(start + offset));
}

async function scrollToEnd(navigation: Locator) {
  await navigation.locator('[data-sidebar="menu-item"]').first().scrollIntoViewIfNeeded();
  await navigation.locator('[data-sidebar="menu-item"]').last().scrollIntoViewIfNeeded();
}

function snapshotLink(index: number) {
  const gistId = (index + 1).toString(16);
  const title = `Remote ${index}`;
  const url = `https://jeffry.in/m2rd/${gistId}-${revision}`;
  return {
    gistId,
    revision,
    title,
    url,
    fileName: 'snapshot.json',
    snapshot: publishedSnapshot(index),
  };
}

function publishedSnapshot(index: number) {
  const name = `Remote ${index}`;
  const updatedAt = '2026-11-01T00:00:00.000Z';
  const source = `flowchart LR; A[${name}] --> B[End]`;
  const input = {
    id: 'input',
    workspaceId: 'workspace',
    version: 1,
    updatedAt,
    format: 'mermaid',
    source,
  };
  const workspace = {
    id: 'workspace',
    activeInputId: 'input',
    activeTranslationId: 'translation',
    name,
    updatedAt,
  };
  const translation = publishedTranslation(name, updatedAt);
  const records = { input, workspace, translation };
  const svg = {
    mimeType: 'image/svg+xml',
    text: '<svg xmlns="http://www.w3.org/2000/svg"><text>Fixture</text></svg>',
  };
  return {
    format: 'm2rd.snapshot',
    schemaVersion: 1,
    saveId: crypto.randomUUID(),
    ordinal: 1,
    records,
    svg,
  };
}

function publishedTranslation(name: string, updatedAt: string) {
  const nodes = [
    { id: 'A', data: { label: name }, position: { x: 0, y: 0 } },
    { id: 'B', data: { label: 'End' }, position: { x: 200, y: 0 } },
  ];
  const elements = { nodes, edges: [] };
  return {
    id: 'translation',
    inputId: 'input',
    updatedAt,
    elements,
    error: null,
    settings: DEFAULT_SETTINGS,
    view: {},
    diagramType: 'flowchart',
  };
}

async function openSignedInWorkspace(page: Page) {
  await page.goto('./');
  await replaceSource(page, 'Local draft');
  await signIn(page);
}

async function signIn(page: Page) {
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('menuitem', { name: 'github signin', exact: true }).click();
  await expect(page.getByRole('button', { name: 'GitHub account', exact: true })).toBeVisible();
}

async function stubSignIn(page: Page) {
  await page.route('https://github.com/login/oauth/authorize?**', (route) => {
    const request = new URL(route.request().url());
    const callback = new URL(request.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('code', 'fixture-914');
    callback.searchParams.set('state', request.searchParams.get('state') ?? '');
    return route.fulfill({ status: 302, headers: { Location: callback.href } });
  });
}

async function openSidebar(page: Page) {
  const navigation = page.getByRole('navigation', { name: 'Saved graphs' });
  if (!(await navigation.isVisible()))
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
  return navigation;
}

async function closeMobileSidebar(page: Page) {
  const mobile = (page.viewportSize()?.width ?? 0) < 1024;
  if (!mobile) return;
  await page.getByRole('button', { name: 'Close sidebar', exact: true }).click();
}

async function replaceSource(page: Page, label: string) {
  const editor = page.locator('.cm-content');
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(`flowchart LR; A[${label}] --> B[End]`);
  await expect(page.locator('.react-flow__node').filter({ hasText: label })).toHaveCount(1);
}

async function seedSavedGraphs(page: Page, count: number) {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  await page.evaluate(populateSavedGraphs, count);
  await page.reload();
}

async function populateSavedGraphs(amount: number) {
  const database = await new Promise<IDBDatabase>((resolve) => {
    const request = indexedDB.open('m2rd');
    request.onsuccess = () => resolve(request.result);
  });
  const read = (name: string) =>
    new Promise<Record<string, unknown>[]>((resolve) => {
      const request = database.transaction(name).objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result);
    });
  const [workspace] = await read('workspaces');
  const [input] = await read('inputs');
  const [translation] = await read('translations');
  const transaction = database.transaction(['workspaces', 'inputs', 'translations'], 'readwrite');
  Array.from({ length: amount - 1 }, (_, index) => index).forEach((index) => {
    const id = crypto.randomUUID();
    const inputId = crypto.randomUUID();
    const translationId = crypto.randomUUID();
    transaction.objectStore('workspaces').put({
      ...workspace,
      id,
      name: `Saved ${index}`,
      activeInputId: inputId,
      activeTranslationId: translationId,
    });
    transaction.objectStore('inputs').put({ ...input, id: inputId, workspaceId: id });
    transaction.objectStore('translations').put({ ...translation, id: translationId, inputId });
  });
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error);
    };
  });
}
