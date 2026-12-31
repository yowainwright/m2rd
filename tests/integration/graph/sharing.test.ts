import 'fake-indexeddb/auto';
import { JSDOM } from 'jsdom';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@/app/graph/constants';
import { graphRepository } from '@/app/graph';
import {
  listRemoteSnapshots,
  loadInitialWorkspace,
  restoreWorkspace,
  submitRemoteDraft,
} from '@/app/utils';
import {
  cacheRemoteSnapshot,
  readRemoteSnapshot,
  completeRemoteDraft,
  listWorkspaceSummaries,
  readInitialRecords,
  remoteDrafts,
} from '@/app/graph/repository';
import { decodeSnapshot, encodeSnapshot } from '@/app/graph/snapshot';
import type { CreateGraphRecordsInput } from '@/app/graph';
import { APP_INITIAL_CONTEXT } from '@/app/constants';

const revision = 'a'.repeat(40);
const date = '2026-11-01T00:00:00.000Z';
const signal = new AbortController().signal;
const dom = new JSDOM('', { url: 'https://local.test/m2rd/' });
const { window } = dom;

beforeEach(async () => {
  dom.reconfigure({ url: 'https://local.test/m2rd/' });
  vi.stubGlobal('window', window);
  await clearWorkspaces();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearWorkspaces();
});

it('stops automatic sign-in after a pending save was already authorized', async () => {
  const draft = {
    saveId: 'pending',
    workspaceId: 'workspace',
    snapshot: '{}',
    signInAttempted: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))),
  );
  try {
    await expect(submitRemoteDraft(draft, signal)).rejects.toThrow('Allow cookies for the API');
    expect(await remoteDrafts.get(draft.saveId)).toEqual(draft);
  } finally {
    await remoteDrafts.delete(draft.saveId);
  }
});

it('preserves a source fragment when initialization is interrupted during storage access', async () => {
  const source = 'flowchart LR; A[Interrupted draft] --> B';
  const fragment = new URLSearchParams({ source });
  dom.reconfigure({ url: `https://local.test/m2rd/#${fragment}` });
  const controller = new AbortController();
  vi.spyOn(graphRepository, 'list').mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve([]);
  });
  const loading = Effect.runPromise(loadInitialWorkspace(), { signal: controller.signal });
  await expect(loading).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(window.location.hash).toBe(`#${fragment}`);
  const next = await Effect.runPromise(loadInitialWorkspace());
  expect(next.records?.input.source).toBe(source);
});

it('opens fragment source as a fresh unsaved workspace without replacing local records', async () => {
  const local = await graphRepository.create(localRecords('Local diagram'));
  const source = 'flowchart LR; A[Café + # & %] --> B[Guest]';
  const hash = new URLSearchParams({ source });
  dom.reconfigure({ url: `https://local.test/m2rd/#${hash}` });
  const loaded = await Effect.runPromise(loadInitialWorkspace());
  expect(loaded.records?.input.source).toBe(source);
  expect(loaded.records?.workspace.id).not.toBe(local.workspace.id);
  expect(loaded.records?.input.id).toBe(APP_INITIAL_CONTEXT.input.id);
  expect(restoreWorkspace(APP_INITIAL_CONTEXT, loaded.records!).needsRender).toBe(true);
  expect(loaded.shared).toBeUndefined();
  expect(window.location.hash).toBe('');
  expect(await graphRepository.read(local.workspace.id)).toEqual(local);
  expect(await graphRepository.list()).toHaveLength(1);
});

it.each([
  [0, 20],
  [80, 20],
  [95, 5],
  [100, 0],
  [101, 0],
])('imports within the remaining slots for %i stored diagrams', async (count, imported) => {
  await seedWorkspaces(count);
  const requests = stubSnapshots();
  const result = await listRemoteSnapshots(1, 'owner', signal);
  expect(result.error).toBeNull();
  expect(await graphRepository.list()).toHaveLength(count + imported);
  const urls = requests.mock.calls.map(([url]) => new URL(String(url)).pathname);
  const listing = urls.filter((url) => url === '/api/snapshots');
  expect(listing).toHaveLength(imported ? 1 : 0);
  expect(urls).toHaveLength(imported ? 1 : 0);
});

it('deduplicates by Gist identity while preserving a cached local edit and its versions', async () => {
  const requests = stubSnapshots();
  await listRemoteSnapshots(1, 'owner', signal);
  const workspaces = await graphRepository.list();
  expect(workspaces).toHaveLength(20);
  const original = await graphRepository.read(workspaces[0].id);
  if (!original) throw new Error('Imported diagram is missing.');
  const input = { source: 'flowchart LR; Local --> Edit' };
  const workspace = { id: original.workspace.id, name: original.workspace.name };
  const edited = await graphRepository.update({
    input,
    workspace,
    translation: original.translation,
  });
  requests.mockClear();
  await listRemoteSnapshots(1, 'owner', signal);
  expect(await graphRepository.list()).toHaveLength(20);
  expect(await graphRepository.read(workspace.id)).toEqual(edited);
  expect(requests).toHaveBeenCalledOnce();
});

it('keeps completed imports when one snapshot fails and retains the page for retry', async () => {
  const requests = stubSnapshots('1');
  const result = await listRemoteSnapshots(1, 'owner', signal);
  expect(await graphRepository.list()).toHaveLength(19);
  expect(result).toMatchObject({ nextPage: 1, error: expect.any(String) });
  expect(requests).toHaveBeenCalledOnce();
});

it.each([1, 6])(
  'reopens the published version without replacing %i local edits or duplicating the Gist',
  async (edits) => {
    stubSnapshots();
    await listRemoteSnapshots(1, 'owner', signal);
    const workspace = (await graphRepository.list()).find((item) => item.name === 'Remote 0');
    if (!workspace) throw new Error('Imported diagram is missing.');
    const original = await graphRepository.read(workspace.id);
    const shared = await readRemoteSnapshot(workspace.id);
    const missing = !original || !shared;
    if (missing) throw new Error('Published snapshot is missing.');
    for (const index of Array.from({ length: edits }, (_, value) => value)) {
      const input = { source: `flowchart LR; Local${index} --> Edit` };
      await graphRepository.update({ input, workspace, translation: original.translation });
    }
    await graphRepository.rename(workspace.id, 'Local title');
    const local = await graphRepository.read(workspace.id);
    const snapshot = await Effect.runPromise(decodeSnapshot(JSON.stringify(publishedSnapshot(0))));
    const reopened = await cacheRemoteSnapshot(snapshot, shared, signal);
    expect(reopened?.input.source).toBe(snapshot.records.input.source);
    expect(reopened?.workspace.name).toBe('Remote 0');
    expect((await graphRepository.read(workspace.id))?.input.source).toBe(local?.input.source);
    expect((await graphRepository.read(workspace.id))?.workspace.name).toBe('Local title');
    expect((await graphRepository.read(workspace.id))?.versions).toEqual(local?.versions);
    expect(await graphRepository.list()).toHaveLength(20);
  },
);

it('does not request snapshots after cancellation', async () => {
  const requests = stubSnapshots();
  const controller = new AbortController();
  controller.abort();
  await expect(listRemoteSnapshots(1, 'owner', controller.signal)).rejects.toThrow();
  expect(requests).not.toHaveBeenCalled();
});

it.each([false, true])(
  'keeps each Share and editing history when catalog import wins: %s',
  async (imported) => {
    const original = await graphRepository.create(localRecords('Original'));
    const first = {
      gistId: 'ab',
      revision,
      fileName: 'snapshot.json',
      url: 'https://example.test/first',
    };
    const draft = {
      saveId: crypto.randomUUID(),
      workspaceId: original.workspace.id,
      snapshot: '{}',
    };
    await completeRemoteDraft(draft, first, original);
    const edited = await graphRepository.update({
      ...original,
      input: { source: 'flowchart LR; Edited --> B' },
    });
    const second = { ...first, gistId: 'cd', url: 'https://example.test/second' };
    if (imported) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" />';
      const text = await Effect.runPromise(
        encodeSnapshot({ records: edited, svg, saveId: crypto.randomUUID(), ordinal: 1 }),
      );
      const snapshot = await Effect.runPromise(decodeSnapshot(text));
      await cacheRemoteSnapshot(snapshot, second, signal);
    }
    const shared = await completeRemoteDraft(draft, second, edited);
    await completeRemoteDraft(draft, second, edited);
    const summaries = await listWorkspaceSummaries();
    expect(summaries.map((item) => item.shared?.gistId).toSorted()).toEqual(['ab', 'cd']);
    expect(await graphRepository.read(original.workspace.id)).toEqual(edited);
    expect(await readInitialRecords(shared.id)).toEqual(edited);
    expect((await readRemoteSnapshot(original.workspace.id))?.gistId).toBe('ab');
    await graphRepository.rename(shared.id, 'Independent copy');
    expect((await readInitialRecords(shared.id))?.workspace.name).toBe('Independent copy');
  },
);

it('keeps a local sidebar title and canonical link when opening another published revision', async () => {
  stubSnapshots();
  await listRemoteSnapshots(1, 'owner', signal);
  const workspace = (await listWorkspaceSummaries()).find((item) => item.name === 'Remote 0')!;
  await graphRepository.rename(workspace.id, 'Local title');
  const summary = (await listWorkspaceSummaries()).find((item) => item.id === workspace.id)!;
  const historical = 'b'.repeat(40);
  dom.reconfigure({ url: `https://local.test/m2rd/1-${historical}` });
  const opened = await Effect.runPromise(loadInitialWorkspace());
  expect(opened.records?.workspace.name).toBe('Remote 0');
  expect(opened.shared?.revision).toBe(historical);
  expect(opened.workspaces.find((item) => item.id === workspace.id)).toEqual(summary);
});

it.each([{ status: 404 }, { status: 503 }])(
  'restores a different local diagram after a snapshot responds with $status',
  async ({ status }) => {
    const local = await graphRepository.create(localRecords('Local diagram'));
    const location = { pathname: `/m2rd/ab-${revision}`, search: '' };
    const history = { replaceState: vi.fn() };
    vi.stubGlobal('window', { location, history });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status }))),
    );
    const loaded = await Effect.runPromise(loadInitialWorkspace());
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/m2rd/');
    expect(loaded.records?.workspace.id).toBe(local.workspace.id);
    expect(loaded.sharedError).toBeTruthy();
  },
);

it('keeps a rate-limited snapshot URL so the visitor can retry later', async () => {
  const location = { pathname: `/m2rd/ab-${revision}`, search: '' };
  const history = { replaceState: vi.fn() };
  vi.stubGlobal('window', { location, history });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(null, { status: 429 }))),
  );
  const loaded = await Effect.runPromise(loadInitialWorkspace());
  expect(loaded.sharedError).toBeTruthy();
  expect(history.replaceState).not.toHaveBeenCalled();
});

it('does not rewrite the URL when a canceled initialization later fails', async () => {
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const history = { replaceState: vi.fn() };
  vi.stubGlobal('window', { location: { pathname: `/m2rd/ab-${revision}`, search: '' }, history });
  vi.stubGlobal('fetch', () => {
    requested.resolve();
    return response.promise;
  });
  const controller = new AbortController();
  const loading = Effect.runPromise(loadInitialWorkspace(), { signal: controller.signal });
  await requested.promise;
  controller.abort();
  response.resolve(new Response(null, { status: 503 }));
  await expect(loading).rejects.toThrow();
  expect(history.replaceState).not.toHaveBeenCalled();
});

it('does not persist a snapshot response that arrives after cancellation', async () => {
  const upstream = stubSnapshots();
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const controller = new AbortController();
  const requests = vi.fn(() => {
    requested.resolve();
    return response.promise;
  });
  vi.stubGlobal('fetch', requests);
  const loading = listRemoteSnapshots(1, 'owner', controller.signal);
  await requested.promise;
  controller.abort();
  response.resolve(await upstream('https://example.test/api/snapshots'));
  await expect(loading).rejects.toThrow();
  expect(await graphRepository.list()).toHaveLength(0);
  expect(requests).toHaveBeenCalledOnce();
});

const clearWorkspaces = async () => {
  const workspaces = await graphRepository.list();
  await Promise.allSettled(workspaces.map(({ id }) => graphRepository.delete(id)));
};

const seedWorkspaces = (count: number) => {
  const records = Array.from({ length: count }, (_, index) => localRecords(`Local ${index}`));
  return Promise.allSettled(records.map((record) => graphRepository.create(record)));
};

const stubSnapshots = (failedId?: string) => {
  const snapshots = Array.from({ length: 20 }, (_, index) => {
    const gistId = (index + 1).toString(16);
    const title = `Remote ${index}`;
    const url = `https://jeffry.in/m2rd/${gistId}-${revision}`;
    const snapshot = gistId === failedId ? {} : publishedSnapshot(index);
    return { gistId, revision, title, url, snapshot, fileName: 'snapshot.json' };
  });
  const requests = vi.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const listing = url.pathname === '/api/snapshots';
    if (listing) {
      const headers = { 'M2rd-Account-Id': 'owner', Link: '</api/snapshots?page=2>; rel="next"' };
      return Promise.resolve(Response.json(snapshots, { headers }));
    }
    const gistId = url.pathname.split('/').at(-2);
    if (gistId === failedId)
      return Promise.resolve(Response.json({ error: 'Unavailable' }, { status: 503 }));
    const index = parseInt(gistId ?? '', 16) - 1;
    return Promise.resolve(
      Response.json({ snapshot: publishedSnapshot(index), fileName: 'snapshot.json' }),
    );
  });
  vi.stubGlobal('fetch', requests);
  return requests;
};

const publishedSnapshot = (index: number) => {
  const name = `Remote ${index}`;
  const input = {
    id: 'input',
    workspaceId: 'workspace',
    version: 1,
    updatedAt: date,
    format: 'mermaid',
    source: `flowchart LR; A[${name}] --> B`,
  };
  const workspace = {
    id: 'workspace',
    activeInputId: 'input',
    activeTranslationId: 'translation',
    name,
    updatedAt: date,
  };
  const translation = {
    ...localRecords(name).translation,
    id: 'translation',
    inputId: 'input',
    updatedAt: date,
  };
  const records = { input, workspace, translation };
  const svg = { mimeType: 'image/svg+xml', text: '<svg xmlns="http://www.w3.org/2000/svg" />' };
  return {
    format: 'm2rd.snapshot',
    schemaVersion: 1,
    saveId: crypto.randomUUID(),
    ordinal: 1,
    records,
    svg,
  };
};

const localRecords = (name: string): CreateGraphRecordsInput => ({
  input: { format: 'mermaid', source: 'flowchart LR; A --> B' },
  workspace: { name },
  translation: {
    elements: { nodes: [], edges: [] },
    error: null,
    settings: DEFAULT_SETTINGS,
    view: {},
  },
});
