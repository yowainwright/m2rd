import 'fake-indexeddb/auto';
import { createActor, fromPromise, type ActorRefFrom } from 'xstate';
import { afterEach, expect, it, vi } from 'vitest';
import { appMachine } from '@/app';
import { APP_INITIAL_CONTEXT, GRAPH_SAMPLES } from '@/app/constants';
import type { GraphRecords, GraphRenderResult, GraphWorkspace } from '@/app/graph';
import type { GraphExportResult } from '@/app/export';
import type {
  AccountSnapshotPage,
  AppContext,
  LoadedWorkspace,
  RemoteAccount,
  RemoteSaveResult,
} from '@/app/types';
import type { SavedWorkspace } from '@/app/state/types';
import { graphRepository } from '@/app/graph';
import { remoteDrafts, rememberRemoteSnapshot } from '@/app/graph/repository';

const rendered: GraphRenderResult = {
  diagramType: 'flowchart',
  elements: { nodes: [{ id: 'A', data: { label: 'A' }, position: { x: 0, y: 0 } }], edges: [] },
};
const records: GraphRecords = {
  input: Object.assign({}, APP_INITIAL_CONTEXT.input, {
    id: 'saved-input',
    workspaceId: 'saved',
    version: 1,
  }),
  translation: Object.assign({}, APP_INITIAL_CONTEXT.translation, rendered, {
    id: 'saved-translation',
    inputId: 'saved-input',
  }),
  workspace: Object.assign({}, APP_INITIAL_CONTEXT.workspace, {
    id: 'saved',
    name: 'Saved',
    activeInputId: 'saved-input',
    activeTranslationId: 'saved-translation',
  }),
  versions: [],
};
const actors = new Set<ActorRefFrom<typeof appMachine>>();

afterEach(() => {
  actors.forEach((actor) => actor.stop());
  actors.clear();
});

const startActor = (overrides: Parameters<typeof appMachine.provide>[0]['actors'] = {}) => {
  const defaults = {
    initialize: fromPromise<LoadedWorkspace>(() =>
      Promise.resolve({ records: null, workspaces: [] }),
    ),
    render: fromPromise<GraphRenderResult, AppContext>(() => Promise.resolve(rendered)),
  };
  const provided = Object.assign({}, defaults, overrides);
  const actor = createActor(appMachine.provide({ actors: provided }));
  actors.add(actor);
  actor.start();
  return actor;
};

const waitUntilReady = (actor: ActorRefFrom<typeof appMachine>) =>
  vi.waitFor(() =>
    expect(actor.getSnapshot().matches({ document: { active: 'ready' } })).toBe(true),
  );

it('renders an unsaved source draft during initialization', async () => {
  const input = Object.assign({}, APP_INITIAL_CONTEXT.input, { source: 'flowchart LR; A' });
  const translation = Object.assign({}, records.translation, {
    elements: { nodes: [], edges: [] },
  });
  const draft = Object.assign({}, records, { input, translation });
  const actor = startActor({
    initialize: fromPromise<LoadedWorkspace>(() =>
      Promise.resolve({ records: draft, workspaces: [] }),
    ),
  });
  await waitUntilReady(actor);
  expect(actor.getSnapshot().context.input.source).toBe('flowchart LR; A');
  expect(actor.getSnapshot().context.translation.elements.nodes[0]?.data.label).toBe('A');
});

it.each([0, 80, 95, 100, 101])(
  'automatically lists only below 100 cached diagrams (%i)',
  async (count) => {
    const workspaces = Array.from({ length: count }, (_, index) => ({
      ...records.workspace,
      id: `local-${index}`,
    }));
    const list = vi.fn(() => Promise.resolve(snapshotPage()));
    const actor = startActor({
      initialize: fromPromise<LoadedWorkspace>(() =>
        Promise.resolve({ records: null, workspaces }),
      ),
      account: fromPromise<RemoteAccount | null>(() =>
        Promise.resolve({ id: 'owner', image: null }),
      ),
      listRemote: fromPromise(list),
    });
    actor.send({ type: 'remote.account' });
    await waitUntilReady(actor);
    await vi.waitFor(() => expect(actor.getSnapshot().context.remoteAccount?.id).toBe('owner'));
    if (count >= 100) {
      expect(list).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
    actor.send({ type: 'remote.list' });
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  },
);

it('allows edits and sign-out to cancel one pending page without accepting its stale result', async () => {
  const pending = Promise.withResolvers<AccountSnapshotPage>();
  let requestSignal: AbortSignal | undefined;
  const list = vi.fn(({ signal }: { signal: AbortSignal }) => {
    requestSignal = signal;
    return pending.promise;
  });
  const actor = startActor({
    account: fromPromise<RemoteAccount | null>(() => Promise.resolve({ id: 'owner', image: null })),
    signOut: fromPromise(() => Promise.resolve()),
    listRemote: fromPromise(list),
  });
  actor.send({ type: 'remote.account' });
  await waitUntilReady(actor);
  await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
  actor.send({ type: 'remote.list' });
  actor.send({ type: 'remote.list' });
  actor.send({ type: 'input.update', source: 'flowchart LR; Preserved --> Edit' });
  actor.send({ type: 'remote.signOut' });
  await vi.waitFor(() => expect(actor.getSnapshot().context.remoteAccount).toBeNull());
  expect(requestSignal?.aborted).toBe(true);
  pending.resolve(snapshotPage());
  await waitUntilReady(actor);
  expect(list).toHaveBeenCalledOnce();
  expect(actor.getSnapshot().context.input.source).toContain('Preserved --> Edit');
  expect(actor.getSnapshot().context.workspaces).toEqual([]);
});

it('cancels the prior account page before loading the newly checked account', async () => {
  const pending = Promise.withResolvers<AccountSnapshotPage>();
  let account: RemoteAccount = { id: 'first', image: null };
  let firstSignal: AbortSignal | undefined;
  const list = vi.fn(({ input, signal }: { input: AppContext; signal: AbortSignal }) => {
    if (input.remoteAccount?.id === 'first') {
      firstSignal = signal;
      return pending.promise;
    }
    return Promise.resolve({ ...snapshotPage(), accountId: 'second', nextPage: null });
  });
  const actor = startActor({
    account: fromPromise<RemoteAccount | null>(() => Promise.resolve(account)),
    listRemote: fromPromise(list),
  });
  actor.send({ type: 'remote.account' });
  await waitUntilReady(actor);
  await vi.waitFor(() => expect(list).toHaveBeenCalledOnce());
  account = { id: 'second', image: null };
  actor.send({ type: 'remote.account' });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(firstSignal?.aborted).toBe(true);
  pending.resolve({ ...snapshotPage(), accountId: 'first', workspaces: [records.workspace] });
  await waitUntilReady(actor);
  expect(actor.getSnapshot().context.remoteAccount?.id).toBe('second');
  expect(actor.getSnapshot().context.nextSnapshotPage).toBeNull();
  expect(actor.getSnapshot().context.workspaces).toEqual([]);
});

it('reconciles committed cache rows when sign-out cancels a page, preserving the editor', async () => {
  const pending = Promise.withResolvers<AccountSnapshotPage>();
  let cached: GraphWorkspace[] = [];
  const actor = startActor({
    account: fromPromise<RemoteAccount | null>(() => Promise.resolve({ id: 'owner', image: null })),
    signOut: fromPromise(() => Promise.resolve()),
    refreshCatalog: fromPromise(() => Promise.resolve(cached)),
    listRemote: fromPromise(() => pending.promise),
  });
  actor.send({ type: 'remote.account' });
  await vi.waitFor(() => expect(actor.getSnapshot().hasTag('listingSnapshots')).toBe(true));
  cached = [records.workspace];
  actor.send({ type: 'input.update', source: 'flowchart LR; Still --> Editing' });
  actor.send({ type: 'remote.signOut' });
  await vi.waitFor(() => expect(actor.getSnapshot().context.workspaces).toEqual(cached));
  expect(actor.getSnapshot().context.input.source).toContain('Still --> Editing');
  expect(actor.getSnapshot().context.remoteAccount).toBeNull();
});

it('preserves the published link when a cached diagram is renamed locally', async () => {
  const shared = { gistId: 'ab', revision: 'a'.repeat(40) };
  const workspace = Object.assign({}, records.workspace, { shared });
  const renamed = Object.assign({}, records.workspace, { name: 'Local title' });
  const actor = startActor({
    initialize: fromPromise<LoadedWorkspace>(() =>
      Promise.resolve({ records, workspaces: [workspace] }),
    ),
    rename: fromPromise(() => Promise.resolve(renamed)),
  });
  await waitUntilReady(actor);
  actor.send({ type: 'title.edit' });
  actor.send({ type: 'workspace.rename', name: 'Local title' });
  actor.send({ type: 'title.confirm' });
  await vi.waitFor(() =>
    expect(actor.getSnapshot().context.workspaces[0]).toMatchObject({
      name: 'Local title',
      shared,
    }),
  );
});

it.each([false, true])(
  'waits for the catalog before submitting Share (catalog failure: %s)',
  async (failed) => {
    const pending = Promise.withResolvers<AccountSnapshotPage>();
    const submission = Promise.withResolvers<RemoteSaveResult | null>();
    const draft = { saveId: 'pending', workspaceId: records.workspace.id, snapshot: '{}' };
    const capture = vi.fn(({ input }: { input: AppContext }) =>
      Promise.resolve({ records, draft, captured: input }),
    );
    const save = vi.fn(() => submission.promise);
    const list = vi.fn(() => pending.promise);
    const actor = startActor({
      account: fromPromise<RemoteAccount | null>(() =>
        Promise.resolve({ id: 'owner', image: null }),
      ),
      listRemote: fromPromise(list),
      captureRemote: fromPromise(capture),
      saveRemote: fromPromise<RemoteSaveResult | null, AppContext>(save),
      authorizeRemote: fromPromise(() => Promise.resolve(undefined)),
    });
    actor.send({ type: 'remote.account' });
    await vi.waitFor(() => expect(actor.getSnapshot().hasTag('listingSnapshots')).toBe(true));
    await waitUntilReady(actor);
    actor.send({ type: 'remote.save' });
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    expect(save).not.toHaveBeenCalled();
    actor.send({ type: 'remote.list' });
    if (failed) pending.reject(new Error('Catalog unavailable.'));
    else pending.resolve(snapshotPage());
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    actor.send({ type: 'remote.list' });
    expect(list).toHaveBeenCalledOnce();
    submission.resolve(null);
    await vi.waitFor(() =>
      expect(actor.getSnapshot().matches({ document: 'signingIn' })).toBe(true),
    );
    expect(save).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(actor.getSnapshot().matches({ catalog: 'idle' })).toBe(true));
    expect(actor.getSnapshot().context.remoteAccount).toBeNull();
  },
);

it.each(Object.values(GRAPH_SAMPLES))(
  'creates a fresh $label sample without changing saved workspaces',
  async (sample) => {
    const render = fromPromise<GraphRenderResult, AppContext>(({ input }) =>
      Promise.resolve({
        diagramType: input.translation.diagramType || 'sequence',
        elements: rendered.elements,
      }),
    );
    const actor = startActor({ render });
    await waitUntilReady(actor);
    const previous = actor.getSnapshot().context.workspace.id;
    actor.send({ type: 'workspace.create', sample: sample.diagramType });
    await waitUntilReady(actor);
    const context = actor.getSnapshot().context;
    expect(context.input.source).toBe(sample.source);
    expect(context.translation.diagramType).toBe(sample.diagramType);
    expect(context.workspace.id).not.toBe(previous);
    expect(context.versions).toEqual([]);
    expect(context.workspaces).toEqual([]);
  },
);

it('defaults omitted sample selection to sequence', async () => {
  const actor = startActor();
  await waitUntilReady(actor);
  actor.send({ type: 'workspace.create' });
  expect(actor.getSnapshot().context.input.source).toBe(GRAPH_SAMPLES.sequence.source);
});

it('preserves sample selection queued during a saved title rename', async () => {
  const pending = Promise.withResolvers<GraphWorkspace>();
  const actor = startActor({
    initialize: fromPromise<LoadedWorkspace>(() =>
      Promise.resolve({ records, workspaces: [records.workspace] }),
    ),
    rename: fromPromise(() => pending.promise),
  });
  await waitUntilReady(actor);
  actor.send({ type: 'title.edit' });
  actor.send({ type: 'workspace.rename', name: 'Renamed' });
  actor.send({ type: 'title.confirm' });
  expect(actor.getSnapshot().matches({ title: 'saving' })).toBe(true);
  actor.send({ type: 'workspace.create', sample: 'stateDiagram' });
  pending.resolve(Object.assign({}, records.workspace, { name: 'Renamed' }));
  await vi.waitFor(() =>
    expect(actor.getSnapshot().context.input.source).toBe(GRAPH_SAMPLES.stateDiagram.source),
  );
  expect(actor.getSnapshot().context.workspace.id).not.toBe('saved');
  expect(actor.getSnapshot().context.workspaces[0].name).toBe('Renamed');
});

it('keeps edits made during saving and renders the newer draft after saving completes', async () => {
  const pending = Promise.withResolvers<SavedWorkspace>();
  const save = vi.fn<(args: { input: AppContext }) => Promise<SavedWorkspace>>();
  save.mockReturnValue(pending.promise);
  const actor = startActor({ save: fromPromise<SavedWorkspace, AppContext>(save) });
  await waitUntilReady(actor);
  actor.send({ type: 'workspace.save' });
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  actor.send({ type: 'input.update', source: 'flowchart LR; New --> Draft' });
  const { input: draft } = save.mock.calls[0][0];
  pending.resolve({ records, draft });
  await waitUntilReady(actor);
  const { context } = actor.getSnapshot();
  expect(context.input.source).toBe('flowchart LR; New --> Draft');
  expect(context.input.id).toBe('saved-input');
  expect(context.input.version).toBe(1);
  expect(context.needsRender).toBe(false);
  expect(actor.getSnapshot().hasTag('saved')).toBe(false);
});

it('recovers a changed draft after a save failure', async () => {
  const pending = Promise.withResolvers<SavedWorkspace>();
  const actor = startActor({
    save: fromPromise<SavedWorkspace, AppContext>(() => pending.promise),
  });
  await waitUntilReady(actor);
  actor.send({ type: 'workspace.save' });
  actor.send({ type: 'input.update', source: 'flowchart TB; Retry --> Draft' });
  pending.reject(new Error('save failed'));
  await waitUntilReady(actor);
  expect(actor.getSnapshot().context.input.source).toBe('flowchart TB; Retry --> Draft');
  expect(actor.getSnapshot().context.operationError).toBe('save failed');
  expect(actor.getSnapshot().context.needsRender).toBe(false);
});

it('renders the initial draft and reports initialization failures', async () => {
  const initialize = fromPromise<LoadedWorkspace>(() => Promise.reject(new Error('read failed')));
  const actor = startActor({ initialize });
  await waitUntilReady(actor);
  expect(actor.getSnapshot().context.operationError).toBe('read failed');
  expect(actor.getSnapshot().context.translation.elements.nodes).toHaveLength(1);
});

it('keeps render errors inline until their details are requested', async () => {
  const render = fromPromise<GraphRenderResult, AppContext>(() =>
    Promise.reject(new Error('bad source')),
  );
  const actor = startActor({ render });
  await waitUntilReady(actor);
  const { context } = actor.getSnapshot();
  expect(context.translation.error).toBe('bad source');
  expect(context.needsRender).toBe(false);
  expect(context.resetLayout).toBe(false);
  expect(context.errorDialogDismissed).toBe(true);
  actor.send({ type: 'error.view' });
  expect(actor.getSnapshot().context.errorDialogDismissed).toBe(false);
  actor.send({ type: 'error.dismiss' });
  expect(actor.getSnapshot().context.errorDialogDismissed).toBe(true);
  expect(actor.getSnapshot().context.translation.error).toBe('bad source');
});

it('reports export failures and returns the export branch to idle', async () => {
  const exportActor = fromPromise<GraphExportResult, AppContext>(() =>
    Promise.reject(new Error('export failed')),
  );
  const actor = startActor({ export: exportActor });
  await waitUntilReady(actor);
  actor.send({ type: 'export.start', request: { format: 'svg', repeat: 'forever' } });
  await vi.waitFor(() => expect(actor.getSnapshot().context.exportError).toBe('export failed'));
  expect(actor.getSnapshot().matches({ exporting: 'idle' })).toBe(true);
});

it('restores a shared startup layout while retaining its pending save and load error', async () => {
  const shared = {
    gistId: 'ab',
    revision: 'a'.repeat(40),
    fileName: 'snapshot',
    url: 'https://example.com',
  };
  const pending = { saveId: 'pending', workspaceId: 'saved', snapshot: '{}', reconcileOnly: true };
  const node = { id: 'saved-node', data: { label: 'Saved' }, position: { x: 93, y: 42 } };
  const translation = { ...records.translation, elements: { nodes: [node], edges: [] } };
  const loaded = {
    records: { ...records, translation },
    workspaces: [records.workspace],
    shared,
    pending,
    sharedError: 'A shared graph could not be loaded.',
  };
  const actor = startActor({
    initialize: fromPromise<LoadedWorkspace>(() => Promise.resolve(loaded)),
  });
  await waitUntilReady(actor);
  const { context } = actor.getSnapshot();
  expect(context.input).toEqual(records.input);
  expect(context.translation.elements.nodes[0].position).toEqual({ x: 93, y: 42 });
  expect(context.workspaces).toEqual([records.workspace]);
  expect(context.remote).toEqual(shared);
  expect(context.remoteDraft).toEqual(pending);
  expect(context.remoteError).toBe(loaded.sharedError);
  expect(context.operationError).toBe(loaded.sharedError);
  expect(context.errorDialogDismissed).toBe(false);
});

it('restores persisted sharing metadata and the same pending save after switching workspaces', async () => {
  const saved = await graphRepository.create(records);
  const saveId = crypto.randomUUID();
  const draft = { saveId, workspaceId: saved.workspace.id, snapshot: '{}', reconcileOnly: true };
  const shared = {
    gistId: 'ab',
    revision: 'a'.repeat(40),
    fileName: 'snapshot',
    url: 'https://example.com',
  };
  await remoteDrafts.put(draft);
  await rememberRemoteSnapshot(saved.workspace.id, shared);
  try {
    const actor = startActor();
    await waitUntilReady(actor);
    actor.send({ type: 'viewport.update', viewport: { x: 10, y: 20, zoom: 1 } });
    actor.send({ type: 'viewport.update', viewport: { x: 30, y: 40, zoom: 2 } });
    actor.send({ type: 'viewport.back' });
    expect(actor.getSnapshot().context.viewportForwardHistory).toHaveLength(1);
    actor.send({ type: 'workspace.load', request: { workspaceId: saved.workspace.id } });
    await waitUntilReady(actor);
    expect(actor.getSnapshot().context.remoteDraft).toEqual(draft);
    expect(actor.getSnapshot().context.remote).toEqual(shared);
    expect(actor.getSnapshot().context.viewportHistory).toEqual([]);
    expect(actor.getSnapshot().context.viewportForwardHistory).toEqual([]);
    actor.send({ type: 'workspace.create' });
    await waitUntilReady(actor);
    expect(actor.getSnapshot().context.remoteDraft).toBeNull();
    actor.send({ type: 'workspace.load', request: { workspaceId: saved.workspace.id } });
    await waitUntilReady(actor);
    expect(actor.getSnapshot().context.remoteDraft?.saveId).toBe(saveId);
  } finally {
    await graphRepository.delete(saved.workspace.id);
    await remoteDrafts.delete(saveId);
  }
});

it('reports a broken shared link when the visitor has no local workspace', async () => {
  const initialize = fromPromise<LoadedWorkspace>(() =>
    Promise.resolve({
      records: null,
      workspaces: [],
      sharedError: 'This saved graph is unavailable.',
    }),
  );
  const actor = startActor({ initialize });
  await waitUntilReady(actor);
  expect(actor.getSnapshot().context.remoteError).toBe('This saved graph is unavailable.');
  expect(actor.getSnapshot().context.operationError).toBe('This saved graph is unavailable.');
  expect(actor.getSnapshot().context.errorDialogDismissed).toBe(false);
});

it('keeps the pending save on cancel and discards only that save after confirmation', async () => {
  const saveId = crypto.randomUUID();
  const pending = {
    saveId,
    workspaceId: records.workspace.id,
    snapshot: '{}',
    reconcileOnly: true,
  };
  await remoteDrafts.put(pending);
  try {
    const initialize = fromPromise<LoadedWorkspace>(() =>
      Promise.resolve({ records, workspaces: [records.workspace], pending }),
    );
    const actor = startActor({ initialize });
    await waitUntilReady(actor);
    actor.send({ type: 'input.update', source: 'flowchart LR; Keep --> Edits' });
    await waitUntilReady(actor);
    actor.send({ type: 'remote.discard' });
    expect(actor.getSnapshot().matches({ remote: 'confirmingDiscard' })).toBe(true);
    expect(actor.getSnapshot().can({ type: 'workspace.create' })).toBe(false);
    actor.send({ type: 'remote.discard.cancel' });
    expect(actor.getSnapshot().context.remoteDraft).toEqual(pending);
    expect(await remoteDrafts.get(saveId)).toEqual(pending);
    actor.send({ type: 'remote.discard' });
    actor.send({ type: 'remote.discard.confirm' });
    await vi.waitFor(() => expect(actor.getSnapshot().context.remoteDraft).toBeNull());
    expect(await remoteDrafts.get(saveId)).toBeUndefined();
    expect(actor.getSnapshot().context.input.source).toBe('flowchart LR; Keep --> Edits');
    expect(actor.getSnapshot().can({ type: 'remote.save' })).toBe(true);
  } finally {
    await remoteDrafts.delete(saveId);
  }
});

function snapshotPage(): AccountSnapshotPage {
  return { accountId: 'owner', page: 1, nextPage: 2, snapshots: [], workspaces: [], error: null };
}
