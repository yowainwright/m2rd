import {
  and,
  assign,
  assertEvent,
  enqueueActions,
  fromPromise,
  not,
  raise,
  setup,
  stateIn,
} from 'xstate';
import { Effect } from 'effect';
import { toast } from 'sonner';
import type { Viewport } from 'reactflow';
import { APP_INITIAL_CONTEXT, SAVE_FEEDBACK_MS } from '@/app/constants';
import {
  EMPTY_GRAPH_NAME_ERROR,
  LEGACY_UNTITLED_GRAPH_NAME,
  GRAPH_WORKSPACE_LIMIT,
} from '@/app/graph/constants';
import type {
  AccountSnapshotPage,
  AppContext as AppMachineContext,
  AppEvent,
  LoadedWorkspace,
  RemoteAccount,
  SharedSnapshot,
  RemoteSaveResult,
  WorkspaceSummary,
} from '@/app/types';
import type { GraphRecords, GraphRenderResult, GraphWorkspace } from '@/app/graph';
import type { SavedWorkspace } from './types';
import { runOperation } from '@/app/lib/effect';
import { listWorkspaceSummaries } from '@/app/graph/repository';
import { parseSnapshotLink } from '@/app/graph/snapshot';
import {
  authClient,
  openWorkspaceSignIn,
  startGitHubSignIn,
  discardRemoteDraft,
  copyRemoteLink,
  listRemoteSnapshots,
  loadRemoteDraft,
  prepareRemoteDraft,
  readRemoteAccount,
  submitRemoteDraft,
  acceptRenderedElements,
  acceptSavedWorkspace,
  deleteWorkspace,
  exportWorkspace,
  isCurrentDraft,
  loadInitialWorkspace,
  loadWorkspace,
  logAppEvent,
  renderWorkspace,
  renameWorkspace,
  rememberWorkspace,
  resetWorkspace,
  restoreWorkspace,
  saveWorkspace,
  toErrorMessage,
  shouldRerenderWorkspace,
  updateCanvas,
  updateEdgeChanges,
  updateNodeChanges,
  updateStyles,
  updateTranslation,
} from '@/app/utils';

type CaptureOutput = {
  records: GraphRecords;
  draft: NonNullable<AppMachineContext['remoteDraft']>;
  captured: AppMachineContext;
};

const MAX_VIEWPORT_HISTORY = 5;

const actorSetup = setup({
  types: {} as { context: AppMachineContext; events: AppEvent },
  actors: {
    captureRemote: fromPromise(
      ({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
        runOperation(prepareRemoteDraft(input), signal),
    ),
    saveRemote: fromPromise(
      async ({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) => {
        if (!input.remoteDraft) throw new Error('There is no remote save to continue.');
        const draft = await loadRemoteDraft(input.remoteDraft);
        return submitRemoteDraft(draft, signal);
      },
    ),
    authorizeRemote: fromPromise(
      ({
        input,
        signal,
      }: {
        input: { context: AppMachineContext; resumeSave: boolean };
        signal: AbortSignal;
      }) => runOperation(openWorkspaceSignIn(input.context, input.resumeSave), signal),
    ),
    discardRemote: fromPromise(
      ({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
        runOperation(discardRemoteDraft(input.remoteDraft), signal),
    ),
    account: fromPromise(readRemoteAccount),
    refreshCatalog: fromPromise(listWorkspaceSummaries),
    signOut: fromPromise(async () => {
      const result = await authClient.signOut();
      if (result.error) throw new Error('Sign-out could not be completed.');
    }),
    copyRemote: fromPromise<SharedSnapshot | null, AppMachineContext>(({ input }) => {
      if (!input.remote) return Promise.resolve(null);
      return copyRemoteLink(input.remote);
    }),
    listRemote: fromPromise(
      ({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
        runOperation(
          Effect.tryPromise({
            try: () =>
              listRemoteSnapshots(
                input.nextSnapshotPage ?? 1,
                input.remoteAccount?.id ?? null,
                signal,
              ),
            catch: (cause) => new Error(toErrorMessage(cause), { cause }),
          }),
          signal,
        ),
    ),
    initialize: fromPromise<LoadedWorkspace>(({ signal }) =>
      runOperation(loadInitialWorkspace(), signal),
    ),
    load: fromPromise(({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
      runOperation(loadWorkspace(input.loadRequest), signal),
    ),
    save: fromPromise(({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
      runOperation(saveWorkspace(input), signal).then((records) => ({
        records,
        draft: input,
      })),
    ),
    rename: fromPromise(({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
      runOperation(renameWorkspace(input), signal),
    ),
    delete: fromPromise(({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
      runOperation(deleteWorkspace(input.workspace.id), signal),
    ),
    render: fromPromise(({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
      runOperation(renderWorkspace(input), signal),
    ),
    export: fromPromise(({ input, signal }: { input: AppMachineContext; signal: AbortSignal }) =>
      runOperation(exportWorkspace(input), signal),
    ),
  },
  guards: {
    needsRender: ({ context }) => context.needsRender,
    hasValidGraph: ({ context }) => context.translation.error === null,
    isSavedWorkspace: ({ context }) => context.input.id !== APP_INITIAL_CONTEXT.input.id,
    isNotExporting: not(stateIn({ exporting: 'running' })),
    isNotRenaming: not(stateIn({ title: 'saving' })),
  },
  actions: {
    pauseCatalog: raise({ type: 'catalog.pause' }),
    resumeRemoteDraft: ({ self }, output: LoadedWorkspace) => {
      if (output.resumePending) self.send({ type: 'remote.resume' });
    },
    leaveSnapshot: ({ context, event }) => {
      if (typeof window === 'undefined') return;
      const snapshot = parseSnapshotLink(window.location.pathname);
      if (!snapshot) return;
      const edited = isSnapshotEdit(context, event);
      if (!edited) return;
      window.history.replaceState(null, '', '/m2rd/');
    },
    notifyRemoteCopied: () => {
      toast.success('Link copied', { id: 'remote-copy' });
    },
    notifyRemoteSaving: () => {
      toast.loading('link generating', { id: 'remote-copy' });
    },
    dismissRemoteToast: () => {
      toast.dismiss('remote-copy');
    },
  },
});

const layoutSetup = actorSetup.extend({
  actions: {
    updateLayout: assign(({ event }) => {
      assertEvent(event, 'layout.update');
      return { isDesktop: event.isDesktop };
    }),
    updatePanelCollapse: assign(({ event }) => {
      assertEvent(event, 'layout.panel.update');
      if (event.panel === 'mermaid') return { mermaidPanelCollapsed: event.collapsed };
      return { reactFlowPanelCollapsed: event.collapsed };
    }),
    updateSidebar: assign(({ event }) => {
      assertEvent(event, 'sidebar.update');
      return { sidebarOpen: event.open };
    }),
    updateVersionHistory: assign(({ event }) => {
      assertEvent(event, 'version-history.update');
      return { versionHistoryOpen: event.open };
    }),
    updateToolkit: assign(({ event }) => {
      assertEvent(event, 'toolkit.update');
      return { toolkitOpen: event.open };
    }),
    clearErrors: assign({
      errorDialogDismissed: true,
      operationError: null,
      exportError: null,
      remoteError: null,
    }),
    showError: assign({ errorDialogDismissed: false }),
  },
});

const documentSetup = layoutSetup.extend({
  delays: { savedFeedback: SAVE_FEEDBACK_MS },
  guards: {
    hasRemoteAccount: ({ context }) => context.remoteAccount !== null,
    belowWorkspaceLimit: ({ context }) => context.workspaces.length < GRAPH_WORKSPACE_LIMIT,
    hasNextSnapshotPage: ({ context }) => context.nextSnapshotPage !== null,
    isInitialSnapshotPage: ({ context }) => context.nextSnapshotPage === 1,
    isLocalRoute: () => {
      if (typeof window === 'undefined') return true;
      return parseSnapshotLink(window.location.pathname) === null;
    },
    canListSnapshots: and([
      'hasRemoteAccount',
      'belowWorkspaceLimit',
      'hasNextSnapshotPage',
      stateIn({ document: 'active' }),
      not(stateIn({ remote: 'awaitingCatalog' })),
      not(stateIn({ remote: 'saving' })),
    ]),
    isCatalogSettled: not(stateIn({ catalog: 'loading' })),
    canLoadInitialSnapshots: and(['canListSnapshots', 'isInitialSnapshotPage', 'isLocalRoute']),
    catalogAccountSettled: and([
      not(stateIn({ remote: 'checking' })),
      not(stateIn({ remote: 'signingOut' })),
    ]),
    catalogPageFailed: (_, result: AccountSnapshotPage) => Boolean(result.error),
    hasRemoteDraft: ({ context }) => context.remoteDraft !== null,
    canRetryRemoteSave: and(['hasRemoteDraft', stateIn({ document: 'active' })]),
    hasRemoteLink: ({ context }) => context.remote !== null,
    canRemoteSave: and([
      stateIn({ document: 'active' }),
      'hasValidGraph',
      'isNotRenaming',
      'isNotExporting',
      not(stateIn({ document: { active: 'rendering' } })),
      not(stateIn({ document: { active: 'saving' } })),
    ]),
    capturedCurrentDraft: ({ context }, output: CaptureOutput) =>
      isCurrentDraft(context, output.captured),
    remoteSaveNeedsSignIn: (_, output: SharedSnapshot | RemoteSaveResult | null) => output === null,
    initialWorkspaceNeedsRender: (_, output: LoadedWorkspace) =>
      output.records !== null && shouldRerenderWorkspace(output.records),
    hasInitialWorkspace: (_, output: LoadedWorkspace) => output.records !== null,
    loadedWorkspaceNeedsRender: (_, { records }: { records: GraphRecords }) =>
      shouldRerenderWorkspace(records),
    savedCurrentDraft: ({ context }, output: SavedWorkspace) =>
      isCurrentDraft(context, output.draft),
    isNotRemoteBusy: and([
      not(stateIn({ remote: 'capturing' })),
      not(stateIn({ remote: 'awaitingCatalog' })),
      not(stateIn({ remote: 'saving' })),
      not(stateIn({ remote: 'confirmingDiscard' })),
      not(stateIn({ remote: 'discarding' })),
    ]),
    canNavigate: and(['isNotExporting', 'isNotRenaming', 'isNotRemoteBusy']),
    canDelete: and(['isSavedWorkspace', 'isNotExporting', 'isNotRenaming', 'isNotRemoteBusy']),
    canSave: and(['hasValidGraph', 'isNotRenaming', 'isNotRemoteBusy']),
    canGoBackViewport: ({ context }) => context.viewportHistory.length > 0,
    canGoForwardViewport: ({ context }) => context.viewportForwardHistory.length > 0,
  },
  actions: {
    clearCatalogError: assign({ catalogError: null }),
    reportCatalogError: assign((_, cause: unknown) => ({ catalogError: toErrorMessage(cause) })),
    requestRemoteSignIn: raise({ type: 'remote.authorize', resumeSave: true }),
    acceptRemoteDraft: assign(({ context }, output: CaptureOutput) => ({
      ...acceptSavedWorkspace(context, output.records),
      remoteDraft: output.draft,
      remoteError: null,
    })),
    acceptRemoteSave: assign(({ context }, output: RemoteSaveResult | null) => {
      if (!output) return {};
      return {
        remote: output.shared,
        remoteDraft: null,
        remoteError: null,
        remoteAccount: context.remoteAccount,
        workspaces: rememberWorkspace(context.workspaces, output.workspace),
      };
    }),
    reportRemoteError: assign((_, error: unknown) => ({ remoteError: toErrorMessage(error) })),
    reportCaptureChanged: assign({
      remoteError: 'The graph changed during capture. Save the edited graph again.',
    }),
    clearRemoteError: assign({ remoteError: null }),
    clearRemoteDraft: assign({ remoteDraft: null, remoteError: null }),
    acceptRemoteAccount: assign(({ context }, account: RemoteAccount | null) => {
      if (account?.id === context.remoteAccount?.id) return { remoteAccount: account };
      return { remoteAccount: account, nextSnapshotPage: 1 };
    }),
    clearRemoteAccount: assign({
      remoteAccount: null,
      nextSnapshotPage: 1,
    }),
    acceptCachedWorkspaces: assign(({ context }, workspaces: WorkspaceSummary[]) => ({
      workspaces: mergeWorkspaces(context.workspaces, workspaces),
    })),
    acceptCatalogPage: assign(({ context }, result: AccountSnapshotPage) => {
      const sameAccount = result.accountId === context.remoteAccount?.id;
      const image = sameAccount ? (context.remoteAccount?.image ?? null) : null;
      const remoteAccount = result.accountId ? { id: result.accountId, image } : null;
      return {
        remoteAccount,
        workspaces: mergeWorkspaces(context.workspaces, result.workspaces),
        catalogError: result.error,
        nextSnapshotPage: result.nextPage,
      };
    }),
    acceptInitialWorkspaces: assign((_, output: LoadedWorkspace) => ({
      workspaces: output.workspaces,
      remoteError: output.sharedError ?? null,
      operationError: output.sharedError ?? null,
      errorDialogDismissed: !output.sharedError,
      viewportHistory: [],
      viewportForwardHistory: [],
    })),
    acceptRenderedElements: assign(({ context }, output: GraphRenderResult) =>
      acceptRenderedElements(context, output),
    ),
    acceptSavedWorkspace: assign(({ context }, output: SavedWorkspace) =>
      acceptSavedWorkspace(context, output.records),
    ),
    restoreWorkspace: assign(
      (
        { context },
        { records, shared, pending }: Pick<LoadedWorkspace, 'records' | 'shared' | 'pending'>,
      ) => {
        if (!records) return {};
        return Object.assign({}, restoreWorkspace(context, records), {
          remote: shared ?? null,
          remoteDraft: pending ?? null,
          remoteError: null,
          viewportHistory: [],
          viewportForwardHistory: [],
        });
      },
    ),
    acceptDeletedWorkspace: assign(({ context }) => {
      const workspaces = context.workspaces.filter((item) => item.id !== context.workspace.id);
      return Object.assign({}, resetWorkspace(context), {
        workspaces,
        viewportHistory: [],
        viewportForwardHistory: [],
      });
    }),
    reportOperationError: assign((_, error: unknown) => ({
      operationError: toErrorMessage(error),
      errorDialogDismissed: false,
    })),
    reportRenderError: assign(({ context }, cause: unknown) => {
      const error = toErrorMessage(cause);
      const update = updateTranslation(context, { error });
      const errorDialogDismissed = !context.operationError && !context.exportError;
      return Object.assign({}, update, {
        needsRender: false,
        resetLayout: false,
        errorDialogDismissed,
      });
    }),
    updateInput: assign(({ context, event }) => {
      assertEvent(event, 'input.update');
      const updatedAt = new Date().toISOString();
      const input = Object.assign({}, context.input, { source: event.source, updatedAt });
      return { input, needsRender: true };
    }),
    logInputUpdate: ({ event }) => {
      assertEvent(event, 'input.update');
      logAppEvent('input.update', { source: event.source });
    },
    updateNodes: assign(({ context, event }) => {
      assertEvent(event, 'nodes.update');
      return updateNodeChanges(context, event);
    }),
    updateEdges: assign(({ context, event }) => {
      assertEvent(event, 'edges.update');
      return updateEdgeChanges(context, event);
    }),
    updateStyles: assign(({ context, event }) => {
      assertEvent(event, ['nodes.style', 'edges.style']);
      return updateStyles(context, event);
    }),
    updateCanvas: assign(({ context, event }) => {
      assertEvent(event, 'canvas.update');
      return updateCanvas(context, event);
    }),
    updateViewport: assign(({ context, event }) => {
      assertEvent(event, 'viewport.update');
      const currentViewport = context.translation.view.viewport;
      if (isSameViewport(currentViewport, event.viewport)) return {};
      const viewportHistory = currentViewport
        ? context.viewportHistory.concat(currentViewport).slice(-MAX_VIEWPORT_HISTORY)
        : context.viewportHistory;
      const view = Object.assign({}, context.translation.view, { viewport: event.viewport });
      return Object.assign({}, updateTranslation(context, { view }), {
        viewportHistory,
        viewportForwardHistory: [],
      });
    }),
    goBackViewport: assign(({ context, event }) => {
      assertEvent(event, 'viewport.back');
      const viewport = context.viewportHistory.at(-1);
      const currentViewport = context.translation.view.viewport;
      if (!viewport) return {};
      if (!currentViewport) return {};
      const viewportHistory = context.viewportHistory.slice(0, -1);
      const viewportForwardHistory = context.viewportForwardHistory
        .concat(currentViewport)
        .slice(-MAX_VIEWPORT_HISTORY);
      const view = Object.assign({}, context.translation.view, { viewport });
      return Object.assign({}, updateTranslation(context, { view }), {
        viewportHistory,
        viewportForwardHistory,
      });
    }),
    goForwardViewport: assign(({ context, event }) => {
      assertEvent(event, 'viewport.forward');
      const viewport = context.viewportForwardHistory.at(-1);
      const currentViewport = context.translation.view.viewport;
      if (!viewport) return {};
      if (!currentViewport) return {};
      const viewportHistory = context.viewportHistory
        .concat(currentViewport)
        .slice(-MAX_VIEWPORT_HISTORY);
      const viewportForwardHistory = context.viewportForwardHistory.slice(0, -1);
      const view = Object.assign({}, context.translation.view, { viewport });
      return Object.assign({}, updateTranslation(context, { view }), {
        viewportHistory,
        viewportForwardHistory,
      });
    }),
    resetWorkspace: assign(({ context, event }) => {
      assertEvent(event, 'workspace.create');
      return Object.assign({}, resetWorkspace(context, event.sample), {
        viewportHistory: [],
        viewportForwardHistory: [],
      });
    }),
    clearOperationError: assign({ operationError: null }),
    requestWorkspace: assign(({ event }) => {
      assertEvent(event, 'workspace.load');
      return { loadRequest: event.request };
    }),
    requestLayoutReset: assign({
      resetLayout: true,
      needsRender: true,
      viewportHistory: [],
      viewportForwardHistory: [],
    }),
  },
});

const titleSetup = documentSetup.extend({
  guards: {
    isTitleEmpty: ({ context }) => context.titleDraft.trim().length === 0,
    isTitleUnchanged: ({ context }) => context.titleDraft.trim() === context.workspace.name,
    canEditTitle: and([
      stateIn({ document: 'active' }),
      not(stateIn({ document: { active: 'saving' } })),
    ]),
    canDeleteAfterRename: and(['isSavedWorkspace', 'isNotExporting']),
    canSaveAfterRename: and(['hasValidGraph', not('needsRender')]),
  },
  actions: {
    acceptRenamedWorkspace: assign(({ context }, workspace: GraphWorkspace) => {
      const workspaces = rememberWorkspace(context.workspaces, workspace);
      return { workspace, workspaces, titleError: null };
    }),
    reportTitleError: assign((_, error: unknown) => ({
      titleError: toErrorMessage(error),
      afterRename: null,
    })),
    clearTitleError: assign({ titleError: null }),
    reportEmptyTitle: assign({ titleError: EMPTY_GRAPH_NAME_ERROR }),
    clearAfterRename: assign({ afterRename: null }),
    editTitle: assign(({ context }) => {
      const titleDraft =
        context.workspace.name === LEGACY_UNTITLED_GRAPH_NAME ? '' : context.workspace.name;
      return { titleDraft, titleError: null };
    }),
    updateTitle: assign(({ event }) => {
      assertEvent(event, 'workspace.rename');
      return { titleDraft: event.name, titleError: null };
    }),
    acceptDraftTitle: assign(({ context }) => {
      const updatedAt = new Date().toISOString();
      const name = context.titleDraft.trim();
      const workspace = Object.assign({}, context.workspace, { name, updatedAt });
      return { workspace, titleError: null };
    }),
    queueAfterRename: assign(({ event }) => {
      assertEvent(event, [
        'workspace.create',
        'workspace.save',
        'workspace.load',
        'workspace.delete',
      ]);
      return { afterRename: event };
    }),
    resumeAfterRename: enqueueActions(({ context, enqueue }) => {
      if (context.afterRename) enqueue.raise(context.afterRename);
      enqueue.assign({ afterRename: null });
    }),
  },
});

export const appSetup = titleSetup.extend({
  guards: {
    canStartExport: and([stateIn({ document: 'active' }), 'canExport']),
    canExport: ({ context }) => {
      const hasNodes = context.translation.elements.nodes.length > 0;
      const isValidDiagram = context.translation.error === null;
      const isRendered = !context.needsRender;
      const hasVisiblePreview = !context.reactFlowPanelCollapsed;
      const canExport = hasNodes && isValidDiagram && isRendered && hasVisiblePreview;
      return canExport;
    },
  },
  actions: {
    reportExportError: assign((_, error: unknown) => ({
      exportError: toErrorMessage(error),
      errorDialogDismissed: false,
    })),
    requestExport: assign(({ event }) => {
      assertEvent(event, 'export.start');
      return { exportRequest: event.request, exportError: null };
    }),
  },
});

const signInSetup = setup({
  types: {} as { context: { error: string | null }; events: { type: 'retry' } },
  actors: { signIn: fromPromise(() => startGitHubSignIn('/m2rd/')) },
});

export const SIGN_IN_FORM = signInSetup.createMachine({
  context: { error: null },
  initial: 'signingIn',
  states: {
    signingIn: {
      entry: assign({ error: null }),
      invoke: {
        src: 'signIn',
        onError: {
          target: 'failed',
          actions: assign(({ event }) => ({ error: toErrorMessage(event.error) })),
        },
      },
    },
    failed: { on: { retry: 'signingIn' } },
  },
});

const authFormSetup = setup({
  types: {} as {
    context: { action: 'allow' | 'deny'; error: string | null };
    events: { type: 'submit'; action: 'allow' | 'deny' };
  },
  actors: {
    completion: fromPromise(async () => {
      const completed = new URLSearchParams(window.location.search).get('result') === 'success';
      if (!completed) return false;
      const result = await authClient.getSession();
      const unavailable = result.error || !result.data;
      if (unavailable) throw new Error('Sign in with GitHub again.');
      return true;
    }),
    authorize: fromPromise(async ({ input }: { input: 'allow' | 'deny' }) => {
      const result = await authClient.oauth2.consent({ accept: input === 'allow' });
      if (result.error) throw new Error('The authorization request expired or was rejected.');
      const url = result.data?.url;
      if (!url) throw new Error('The authorization request did not return a redirect URL.');
      window.location.assign(url);
    }),
  },
});

export const AUTH_FORM = authFormSetup.createMachine({
  context: { action: 'allow', error: null },
  initial: 'checking',
  states: {
    checking: {
      invoke: {
        src: 'completion',
        onDone: [{ guard: ({ event }) => event.output, target: 'success' }, { target: 'ready' }],
        onError: {
          target: 'ready',
          actions: assign(({ event }) => ({ error: toErrorMessage(event.error) })),
        },
      },
    },
    success: { type: 'final' },
    ready: {
      on: {
        submit: {
          target: 'submitting',
          actions: assign(({ event }) => ({ action: event.action, error: null })),
        },
      },
    },
    submitting: {
      invoke: {
        src: 'authorize',
        input: ({ context }) => context.action,
        onDone: 'ready',
        onError: {
          target: 'ready',
          actions: assign(({ event }) => ({ error: toErrorMessage(event.error) })),
        },
      },
    },
  },
});

export const getActorInput = ({ context }: { context: AppMachineContext }) => context;

export const getActorOutput = <Value>({ event }: { event: { output: Value } }) => event.output;

export const getActorError = ({ event }: { event: { error: unknown } }) => event.error;

function mergeWorkspaces(current: WorkspaceSummary[], imported: WorkspaceSummary[]) {
  const byId = new Map(current.map((workspace) => [workspace.id, workspace]));
  imported.forEach((workspace) => {
    const existing = byId.get(workspace.id);
    byId.set(workspace.id, Object.assign({}, workspace, existing));
  });
  return Array.from(byId.values()).toSorted((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
}

function isSameViewport(current: Viewport | undefined, next: Viewport) {
  if (!current) return false;
  const sameX = current.x === next.x;
  const sameY = current.y === next.y;
  const sameZoom = current.zoom === next.zoom;
  const samePosition = sameX && sameY;
  return samePosition && sameZoom;
}

function isSnapshotEdit(context: AppMachineContext, event: AppEvent) {
  const isCanvasChange = event.type === 'nodes.update' || event.type === 'edges.update';
  if (!isCanvasChange) return true;
  const isGantt = context.translation.diagramType === 'gantt';
  if (isGantt) return false;
  const positions = new Map(
    context.translation.elements.nodes.map((node) => [node.id, node.position]),
  );
  return event.changes.some((change) => {
    const selecting = change.type === 'select' || change.type === 'dimensions';
    if (selecting) return false;
    if (change.type !== 'position') return true;
    if (!change.position) return false;
    const position = positions.get(change.id);
    const moved = position?.x !== change.position.x || position?.y !== change.position.y;
    return moved;
  });
}
