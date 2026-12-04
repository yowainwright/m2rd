import { APP_INITIAL_CONTEXT } from '@/app/constants';
import { appSetup, getActorError, getActorInput, getActorOutput } from './utils';

const TITLE = appSetup.createStateConfig({
  initial: 'idle',
  states: {
    idle: {
      on: {
        'title.edit': { guard: 'canEditTitle', target: 'editing', actions: 'editTitle' },
      },
    },
    editing: {
      on: {
        'workspace.rename': { actions: 'updateTitle' },
        'title.cancel': { target: 'idle', actions: 'clearTitleError' },
        'workspace.create': 'idle',
        'workspace.load': 'idle',
        'workspace.delete': 'idle',
        'workspace.save': 'idle',
        'title.confirm': [
          { guard: 'isTitleEmpty', actions: 'reportEmptyTitle' },
          { guard: 'isTitleUnchanged', target: 'idle' },
          { guard: 'isSavedWorkspace', target: 'saving' },
          { target: 'idle', actions: ['leaveSnapshot', 'acceptDraftTitle'] },
        ],
      },
    },
    saving: {
      tags: ['storageBusy'],
      entry: 'clearAfterRename',
      on: {
        'workspace.create': { guard: 'isNotExporting', actions: 'queueAfterRename' },
        'workspace.load': { guard: 'isNotExporting', actions: 'queueAfterRename' },
        'workspace.delete': { guard: 'canDeleteAfterRename', actions: 'queueAfterRename' },
        'workspace.save': { guard: 'canSaveAfterRename', actions: 'queueAfterRename' },
      },
      invoke: {
        src: 'rename',
        input: getActorInput,
        onDone: {
          target: 'idle',
          actions: [
            'leaveSnapshot',
            { type: 'acceptRenamedWorkspace', params: getActorOutput },
            'resumeAfterRename',
          ],
        },
        onError: {
          target: 'editing',
          actions: { type: 'reportTitleError', params: getActorError },
        },
      },
    },
  },
});

const EXPORTING = appSetup.createStateConfig({
  initial: 'idle',
  states: {
    idle: {
      on: {
        'export.start': { guard: 'canStartExport', target: 'running', actions: 'requestExport' },
      },
    },
    running: {
      tags: ['exporting'],
      invoke: {
        src: 'export',
        input: getActorInput,
        onDone: 'idle',
        onError: {
          target: 'idle',
          actions: { type: 'reportExportError', params: getActorError },
        },
      },
    },
  },
});

const ACTIVE_DOCUMENT = appSetup.createStateConfig({
  initial: 'ready',
  on: {
    'nodes.update': { actions: ['leaveSnapshot', 'updateNodes'] },
    'edges.update': { actions: ['leaveSnapshot', 'updateEdges'] },
    'nodes.style': { actions: ['leaveSnapshot', 'updateStyles'] },
    'edges.style': { actions: ['leaveSnapshot', 'updateStyles'] },
    'canvas.update': { actions: ['leaveSnapshot', 'updateCanvas'] },
    'viewport.update': { actions: 'updateViewport' },
    'viewport.back': { guard: 'canGoBackViewport', actions: 'goBackViewport' },
    'viewport.forward': { guard: 'canGoForwardViewport', actions: 'goForwardViewport' },
    'input.update': {
      target: '.rendering',
      reenter: true,
      actions: ['leaveSnapshot', 'logInputUpdate', 'updateInput'],
    },
    'layout.reset': {
      target: '.rendering',
      reenter: true,
      actions: ['leaveSnapshot', 'requestLayoutReset'],
    },
    'workspace.create': {
      guard: 'canNavigate',
      target: '.rendering',
      actions: ['leaveSnapshot', 'resetWorkspace'],
    },
    'workspace.load': {
      guard: 'canNavigate',
      target: '#workspace-loading',
      actions: 'requestWorkspace',
    },
    'workspace.delete': { guard: 'canDelete', target: '#workspace-deleting' },
    'workspace.save': { guard: 'canSave', target: '.saving' },
    'remote.authorize': { guard: 'canNavigate', target: '#workspace-signing-in' },
  },
  states: {
    ready: {},
    rendering: {
      tags: ['rendering'],
      on: { 'workspace.save': {} },
      invoke: {
        src: 'render',
        input: getActorInput,
        onDone: {
          target: 'ready',
          actions: { type: 'acceptRenderedElements', params: getActorOutput },
        },
        onError: {
          target: 'ready',
          actions: { type: 'reportRenderError', params: getActorError },
        },
      },
    },
    saving: {
      tags: ['saving', 'storageBusy'],
      entry: 'clearOperationError',
      on: {
        'input.update': { actions: ['leaveSnapshot', 'logInputUpdate', 'updateInput'] },
        'workspace.create': {},
        'workspace.load': {},
        'workspace.delete': {},
        'workspace.save': {},
        'remote.authorize': {},
        'layout.reset': {},
      },
      invoke: {
        src: 'save',
        input: getActorInput,
        onDone: [
          {
            guard: { type: 'savedCurrentDraft', params: getActorOutput },
            target: 'saved',
            actions: { type: 'acceptSavedWorkspace', params: getActorOutput },
          },
          {
            target: 'recover',
            actions: { type: 'acceptSavedWorkspace', params: getActorOutput },
          },
        ],
        onError: [
          {
            guard: 'needsRender',
            target: 'rendering',
            actions: { type: 'reportOperationError', params: getActorError },
          },
          {
            target: 'ready',
            actions: { type: 'reportOperationError', params: getActorError },
          },
        ],
      },
    },
    saved: { tags: ['saved'], after: { savedFeedback: 'ready' } },
    recover: { always: [{ guard: 'needsRender', target: 'rendering' }, { target: 'ready' }] },
  },
});

const DOCUMENT = appSetup.createStateConfig({
  initial: 'booting',
  states: {
    booting: {
      tags: ['reading', 'storageBusy'],
      invoke: {
        src: 'initialize',
        onDone: [
          {
            guard: { type: 'initialWorkspaceNeedsRender', params: getActorOutput },
            target: 'active.rendering',
            actions: [
              { type: 'restoreWorkspace', params: getActorOutput },
              { type: 'acceptInitialWorkspaces', params: getActorOutput },
              { type: 'resumeRemoteDraft', params: getActorOutput },
            ],
          },
          {
            guard: { type: 'hasInitialWorkspace', params: getActorOutput },
            target: 'active.ready',
            actions: [
              { type: 'restoreWorkspace', params: getActorOutput },
              { type: 'acceptInitialWorkspaces', params: getActorOutput },
              { type: 'resumeRemoteDraft', params: getActorOutput },
            ],
          },
          {
            target: 'active.rendering',
            actions: { type: 'acceptInitialWorkspaces', params: getActorOutput },
          },
        ],
        onError: {
          target: 'active.rendering',
          actions: { type: 'reportOperationError', params: getActorError },
        },
      },
    },
    active: ACTIVE_DOCUMENT,
    signingIn: {
      id: 'workspace-signing-in',
      tags: ['storageBusy'],
      invoke: {
        src: 'authorizeRemote',
        input: ({ context, event }) => {
          const resumeSave = event.type === 'remote.authorize' && event.resumeSave;
          return { context, resumeSave };
        },
        onError: {
          target: 'active.recover',
          actions: { type: 'reportOperationError', params: getActorError },
        },
      },
    },
    loading: {
      id: 'workspace-loading',
      tags: ['reading', 'storageBusy'],
      entry: 'clearOperationError',
      invoke: {
        src: 'load',
        input: getActorInput,
        onDone: [
          {
            guard: { type: 'loadedWorkspaceNeedsRender', params: getActorOutput },
            target: 'active.rendering',
            actions: ['leaveSnapshot', { type: 'restoreWorkspace', params: getActorOutput }],
          },
          {
            target: 'active.ready',
            actions: ['leaveSnapshot', { type: 'restoreWorkspace', params: getActorOutput }],
          },
        ],
        onError: {
          target: 'active.recover',
          actions: { type: 'reportOperationError', params: getActorError },
        },
      },
    },
    deleting: {
      id: 'workspace-deleting',
      tags: ['deleting', 'storageBusy'],
      entry: 'clearOperationError',
      invoke: {
        src: 'delete',
        input: getActorInput,
        onDone: {
          target: 'active.rendering',
          actions: ['leaveSnapshot', 'acceptDeletedWorkspace'],
        },
        onError: {
          target: 'active.recover',
          actions: { type: 'reportOperationError', params: getActorError },
        },
      },
    },
  },
});

const REMOTE = appSetup.createStateConfig({
  initial: 'idle',
  on: { 'remote.dismiss': { actions: 'clearRemoteError' } },
  states: {
    checking: {
      entry: 'pauseCatalog',
      invoke: {
        src: 'account',
        onDone: {
          target: 'idle',
          actions: { type: 'acceptRemoteAccount', params: getActorOutput },
        },
        onError: 'idle',
      },
      on: { 'remote.resume': { guard: 'canRetryRemoteSave', target: 'awaitingCatalog' } },
    },
    idle: {
      initial: 'ready',
      states: {
        ready: {},
        copyPending: {
          tags: ['remoteCopyPending'],
          on: {
            'workspace.create': 'ready',
            'workspace.load': 'ready',
            'workspace.delete': 'ready',
          },
        },
      },
      on: {
        'remote.account': 'checking',
        'remote.save': [
          { guard: 'canRetryRemoteSave', target: 'awaitingCatalog' },
          { guard: 'canRemoteSave', target: 'capturing' },
        ],
        'remote.resume': { guard: 'canRetryRemoteSave', target: 'awaitingCatalog' },
        'remote.discard': { guard: 'canRetryRemoteSave', target: 'confirmingDiscard' },
        'remote.copy': { guard: 'hasRemoteLink', target: 'copying' },
        'remote.signOut': 'signingOut',
      },
    },
    capturing: {
      tags: ['remoteSaving'],
      entry: 'notifyRemoteSaving',
      invoke: {
        src: 'captureRemote',
        input: getActorInput,
        onDone: [
          {
            guard: { type: 'capturedCurrentDraft', params: getActorOutput },
            target: 'awaitingCatalog',
            actions: { type: 'acceptRemoteDraft', params: getActorOutput },
          },
          { target: 'idle', actions: ['dismissRemoteToast', 'reportCaptureChanged'] },
        ],
        onError: {
          target: 'idle',
          actions: ['dismissRemoteToast', { type: 'reportRemoteError', params: getActorError }],
        },
      },
    },
    confirmingDiscard: {
      on: {
        'remote.discard.cancel': 'idle',
        'remote.discard.confirm': 'discarding',
      },
    },
    discarding: {
      tags: ['remoteSaving'],
      invoke: {
        src: 'discardRemote',
        input: getActorInput,
        onDone: { target: 'idle', actions: 'clearRemoteDraft' },
        onError: { target: 'idle', actions: { type: 'reportRemoteError', params: getActorError } },
      },
    },
    awaitingCatalog: {
      tags: ['remoteSaving'],
      entry: 'notifyRemoteSaving',
      always: { guard: 'isCatalogSettled', target: 'saving' },
    },
    saving: {
      tags: ['remoteSaving'],
      entry: ['clearRemoteError', 'notifyRemoteSaving'],
      invoke: {
        src: 'saveRemote',
        input: getActorInput,
        onDone: [
          {
            guard: { type: 'remoteSaveNeedsSignIn', params: getActorOutput },
            target: 'idle',
            actions: [
              'dismissRemoteToast',
              'clearRemoteAccount',
              'pauseCatalog',
              'requestRemoteSignIn',
            ],
          },
          {
            target: 'copying',
            actions: { type: 'acceptRemoteSave', params: getActorOutput },
          },
        ],
        onError: {
          target: 'idle',
          actions: ['dismissRemoteToast', { type: 'reportRemoteError', params: getActorError }],
        },
      },
    },
    copying: {
      tags: ['remoteSaving'],
      entry: ['clearRemoteError', 'notifyRemoteSaving'],
      invoke: {
        src: 'copyRemote',
        input: getActorInput,
        onDone: [
          {
            guard: { type: 'remoteSaveNeedsSignIn', params: getActorOutput },
            target: 'idle',
            actions: [
              'dismissRemoteToast',
              'clearRemoteAccount',
              'pauseCatalog',
              'requestRemoteSignIn',
            ],
          },
          { target: 'copied' },
        ],
        onError: {
          target: 'copyFailed',
          actions: ['dismissRemoteToast', { type: 'reportRemoteError', params: getActorError }],
        },
      },
    },
    copyFailed: {
      on: {
        'remote.copy': { guard: 'hasRemoteLink', target: 'copying' },
        'remote.dismiss': { target: 'idle.copyPending', actions: 'clearRemoteError' },
      },
    },
    copied: {
      tags: ['remoteCopied'],
      entry: 'notifyRemoteCopied',
      after: { savedFeedback: 'checking' },
    },
    signingOut: {
      entry: 'pauseCatalog',
      invoke: {
        src: 'signOut',
        onDone: { target: 'idle', actions: 'clearRemoteAccount' },
        onError: { target: 'idle', actions: { type: 'reportRemoteError', params: getActorError } },
      },
    },
  },
});

const CATALOG = appSetup.createStateConfig({
  initial: 'idle',
  on: { 'catalog.pause': { target: '.checking' } },
  states: {
    checking: {
      entry: 'clearCatalogError',
      invoke: {
        src: 'refreshCatalog',
        onDone: {
          target: 'waiting',
          actions: { type: 'acceptCachedWorkspaces', params: getActorOutput },
        },
        onError: {
          target: 'waiting',
          actions: { type: 'reportCatalogError', params: getActorError },
        },
      },
    },
    waiting: {
      always: { guard: 'catalogAccountSettled', target: 'idle' },
    },
    idle: {
      always: { guard: 'canLoadInitialSnapshots', target: 'loading' },
      on: { 'remote.list': { guard: 'canListSnapshots', target: 'loading' } },
    },
    failed: {
      on: { 'remote.list': { guard: 'canListSnapshots', target: 'loading' } },
    },
    loading: {
      tags: ['listingSnapshots'],
      entry: 'clearCatalogError',
      invoke: {
        src: 'listRemote',
        input: getActorInput,
        onDone: [
          {
            guard: { type: 'catalogPageFailed', params: getActorOutput },
            target: 'failed',
            actions: { type: 'acceptCatalogPage', params: getActorOutput },
          },
          { target: 'idle', actions: { type: 'acceptCatalogPage', params: getActorOutput } },
        ],
        onError: {
          target: 'failed',
          actions: { type: 'reportCatalogError', params: getActorError },
        },
      },
    },
  },
});

export const APP_MACHINE_CONFIG = {
  id: 'm2rd',
  type: 'parallel',
  context: APP_INITIAL_CONTEXT,
  on: {
    'layout.update': { actions: 'updateLayout' },
    'layout.panel.update': { actions: 'updatePanelCollapse' },
    'sidebar.update': { actions: 'updateSidebar' },
    'version-history.update': { actions: 'updateVersionHistory' },
    'toolkit.update': { actions: 'updateToolkit' },
    'error.dismiss': { actions: 'clearErrors' },
    'error.view': { actions: 'showError' },
  },
  states: {
    document: DOCUMENT,
    title: TITLE,
    exporting: EXPORTING,
    remote: REMOTE,
    catalog: CATALOG,
  },
} satisfies Parameters<typeof appSetup.createMachine>[0];
