import type { RemoteDraft, SharedSnapshot, WorkspaceSummary } from '@/app/types';
import type { Snapshot } from '../snapshot';
import Dexie from 'dexie';
import {
  GRAPH_DATABASE_NAME,
  GRAPH_INPUT_FORMAT,
  GRAPH_TABLES,
  GRAPH_VERSION_LIMIT,
  EMPTY_GRAPH_NAME_ERROR,
  LEGACY_UNTITLED_GRAPH_NAME,
  MISSING_GRAPH_ERROR,
} from '../constants';
import type {
  CreateGraphRecordsInput,
  GraphDatabase,
  GraphInput,
  GraphRecords,
  GraphRepository,
  GraphWorkspace,
  UpdateGraphRecordsInput,
} from '../types';

type StoredSnapshot = {
  workspaceId: string;
  snapshot: SharedSnapshot;
  inputId?: string;
  editingWorkspaceId?: string;
  publishedName?: string;
};
type CachedSnapshot = { stored: StoredSnapshot; records: GraphRecords };

const database = new Dexie(GRAPH_DATABASE_NAME) as GraphDatabase;

const tables = [GRAPH_TABLES.workspaces, GRAPH_TABLES.inputs, GRAPH_TABLES.translations];

database.version(1).stores({
  [GRAPH_TABLES.inputs]: 'id, workspaceId, updatedAt',
  [GRAPH_TABLES.translations]: 'id, inputId, updatedAt',
  [GRAPH_TABLES.workspaces]: 'id, updatedAt',
});

database
  .version(2)
  .stores({
    [GRAPH_TABLES.inputs]: 'id, workspaceId, updatedAt, [workspaceId+version]',
  })
  .upgrade((transaction) =>
    transaction.table(GRAPH_TABLES.inputs).toCollection().modify({ version: 1 }),
  );

database.version(3).stores({ remoteDrafts: 'saveId, workspaceId', remoteSnapshots: 'workspaceId' });

export const remoteDrafts = database.table<RemoteDraft, string>('remoteDrafts');
const remoteSnapshots = database.table<StoredSnapshot, string>('remoteSnapshots');

export const graphRepository: GraphRepository = {
  create(input) {
    return database.transaction('rw', tables, () => putRecords(createRecords(input)));
  },
  delete(workspaceId) {
    return database.transaction('rw', tables, async () => {
      const inputs = await database.inputs.where('workspaceId').equals(workspaceId).toArray();
      await deleteInputs(inputs);
      await database.workspaces.delete(workspaceId);
    });
  },
  list() {
    const workspaces = database.workspaces.orderBy('updatedAt').reverse();
    return workspaces.toArray();
  },
  read(workspaceId, versionId) {
    return database.transaction('r', tables, () => readRecords(workspaceId, versionId));
  },
  rename(workspaceId, name) {
    return database.transaction('rw', database.workspaces, async () => {
      const title = name.trim();
      if (!title) throw new Error(EMPTY_GRAPH_NAME_ERROR);
      const existing = await database.workspaces.get(workspaceId);
      if (!existing) throw new Error(MISSING_GRAPH_ERROR);
      const updatedAt = new Date().toISOString();
      const workspace = Object.assign({}, existing, { name: title, updatedAt });
      await database.workspaces.put(workspace);
      return workspace;
    });
  },
  update(records) {
    return database.transaction('rw', tables, () => updateRecords(records));
  },
};

export const readRemoteSnapshot = async (workspaceId: string) => {
  const record = await remoteSnapshots.get(workspaceId);
  return record?.snapshot;
};

export const readInitialRecords = async (workspaceId: string) => {
  const records = await graphRepository.read(workspaceId);
  const stored = await remoteSnapshots.get(workspaceId);
  if (!records) return records;
  if (!stored?.editingWorkspaceId) return records;
  const unchanged =
    records.input.id === stored.inputId && records.workspace.name === stored.publishedName;
  if (!unchanged) return records;
  return (await graphRepository.read(stored.editingWorkspaceId)) ?? records;
};

export const listWorkspaceSummaries = async (): Promise<WorkspaceSummary[]> => {
  const workspaces = await graphRepository.list();
  const stored = await remoteSnapshots.toArray();
  const links = new Map(stored.map(({ workspaceId, snapshot }) => [workspaceId, snapshot]));
  return workspaces.map((workspace) => {
    const snapshot = links.get(workspace.id);
    if (!snapshot) return workspace;
    const shared = { gistId: snapshot.gistId, revision: snapshot.revision };
    return Object.assign({}, workspace, { shared });
  });
};

export const cacheRemoteSnapshot = (
  snapshot: Snapshot,
  shared: SharedSnapshot,
  signal: AbortSignal,
  capacity = Infinity,
) =>
  database.transaction('rw', [...tables, remoteSnapshots], async () => {
    signal.throwIfAborted();
    const existing = await findStoredSnapshot(shared.gistId);
    if (existing) {
      const records = await reusePublishedSnapshot(existing, snapshot, shared);
      signal.throwIfAborted();
      return records;
    }
    const count = await database.workspaces.count();
    if (count >= capacity) return null;
    const { workspace, input, translation } = snapshot.records;
    const source = { workspace: { name: workspace.name }, input, translation };
    const records = createRecords(source, crypto.randomUUID(), 1, workspace.updatedAt);
    const saved = await putRecords(records);
    signal.throwIfAborted();
    await rememberRemoteSnapshot(saved.workspace.id, shared, saved.input.id);
    signal.throwIfAborted();
    return saved;
  });

export const rememberRemoteSnapshot = (
  workspaceId: string,
  snapshot: SharedSnapshot,
  inputId?: string,
) => remoteSnapshots.put({ workspaceId, snapshot, inputId });

export const completeRemoteDraft = (
  draft: RemoteDraft,
  snapshot: SharedSnapshot,
  captured: Omit<GraphRecords, 'versions'>,
) =>
  database.transaction('rw', [...tables, remoteDrafts, remoteSnapshots], async () => {
    const destination = await findStoredSnapshot(snapshot.gistId);
    const alreadyImported = destination && destination.records.workspace.id !== draft.workspaceId;
    if (alreadyImported) {
      await remoteSnapshots.update(destination.stored.workspaceId, {
        editingWorkspaceId: draft.workspaceId,
        publishedName: captured.workspace.name,
      });
      await remoteDrafts.delete(draft.saveId);
      const shared = { gistId: snapshot.gistId, revision: snapshot.revision };
      return Object.assign({}, destination.records.workspace, { shared });
    }
    const existing = await remoteSnapshots.get(draft.workspaceId);
    const separate = existing && existing.snapshot.gistId !== snapshot.gistId;
    let records = captured;
    if (separate) {
      records = await putRecords(
        createRecords(captured, crypto.randomUUID(), 1, captured.workspace.updatedAt),
      );
    }
    await remoteSnapshots.put({
      workspaceId: records.workspace.id,
      snapshot,
      inputId: records.input.id,
      editingWorkspaceId: separate ? draft.workspaceId : undefined,
      publishedName: records.workspace.name,
    });
    await remoteDrafts.delete(draft.saveId);
    const shared = { gistId: snapshot.gistId, revision: snapshot.revision };
    return Object.assign({}, records.workspace, { shared });
  });

export const getWorkspaceLabel = (workspace: GraphWorkspace, fallback = workspace.id) => {
  const name = workspace.name.trim();
  const isUntitled = name.length === 0 || name === LEGACY_UNTITLED_GRAPH_NAME;
  return isUntitled ? fallback : name;
};

async function updateRecords(records: UpdateGraphRecordsInput) {
  const existing = await readRecords(records.workspace.id);
  if (!existing) throw new Error('Workspace is missing saved records.');
  const latestVersion = existing.versions[0]?.version ?? existing.input.version;
  const version = latestVersion + 1;
  const input = Object.assign({}, records.input, { format: GRAPH_INPUT_FORMAT });
  const update = Object.assign({}, records, { input });
  const created = createRecords(update, existing.workspace.id, version);
  return putRecords(created);
}

async function findStoredSnapshot(gistId: string) {
  const candidates = await remoteSnapshots
    .filter((row) => row.snapshot.gistId === gistId)
    .toArray();
  for (const stored of candidates) {
    const records = await readRecords(stored.workspaceId);
    if (records) return { stored, records };
  }
  return null;
}

async function reusePublishedSnapshot(
  existing: CachedSnapshot,
  snapshot: Snapshot,
  shared: SharedSnapshot,
) {
  const inputId = existing.stored.inputId ?? snapshot.records.input.id;
  const sameRevision = existing.stored.snapshot.revision === shared.revision;
  const cached = sameRevision ? await readRecords(existing.records.workspace.id, inputId) : null;
  if (!cached) return restorePublishedSnapshot(existing.records, snapshot);
  const workspace = Object.assign({}, cached.workspace, { name: snapshot.records.workspace.name });
  return Object.assign({}, cached, { workspace });
}

function restorePublishedSnapshot(existing: GraphRecords, snapshot: Snapshot) {
  const { workspace, input, translation } = snapshot.records;
  const source = { workspace: { name: workspace.name }, input, translation };
  const latestVersion = existing.versions[0]?.version ?? existing.input.version;
  const records = createRecords(
    source,
    existing.workspace.id,
    latestVersion + 1,
    workspace.updatedAt,
  );
  return Object.assign({}, records, { versions: existing.versions });
}

function createRecords(
  records: CreateGraphRecordsInput,
  workspaceId: string = records.workspace.id || crypto.randomUUID(),
  version = 1,
  updatedAt = new Date().toISOString(),
): GraphRecords {
  const id = crypto.randomUUID();
  const translationId = crypto.randomUUID();
  const input = Object.assign({}, records.input, { id, updatedAt, version, workspaceId });
  const translation = Object.assign({}, records.translation, {
    id: translationId,
    inputId: id,
    updatedAt,
  });
  const workspace = Object.assign({}, records.workspace, {
    activeInputId: id,
    activeTranslationId: translationId,
    id: workspaceId,
    updatedAt,
  });
  const versions = [toVersion(input)];
  return { input, translation, versions, workspace };
}

async function putRecords(records: GraphRecords) {
  await database.workspaces.put(records.workspace);
  await database.inputs.put(records.input);
  await database.translations.put(records.translation);
  const inputs = await readInputs(records.workspace.id);
  const expired = inputs.slice(GRAPH_VERSION_LIMIT);
  await deleteInputs(expired);
  const versions = inputs.slice(0, GRAPH_VERSION_LIMIT).map(toVersion);
  return Object.assign({}, records, { versions });
}

async function deleteInputs(inputs: GraphInput[]) {
  const ids = inputs.map((input) => input.id);
  await database.translations.where('inputId').anyOf(ids).delete();
  await database.inputs.bulkDelete(ids);
}

async function readRecords(workspaceId: string, versionId?: string): Promise<GraphRecords | null> {
  const workspace = await database.workspaces.get(workspaceId);
  if (!workspace) return null;
  const inputId = versionId || workspace.activeInputId;
  if (!inputId) return null;
  const input = await database.inputs.get(inputId);
  if (!input) return null;
  const belongsToWorkspace = input?.workspaceId === workspaceId;
  if (!belongsToWorkspace) return null;
  const translation = await database.translations.where('inputId').equals(input.id).first();
  if (!translation) return null;
  const inputs = await readInputs(workspaceId);
  const versions = inputs.map(toVersion);
  return { input, translation, versions, workspace };
}

function readInputs(workspaceId: string) {
  const lower = [workspaceId, Dexie.minKey];
  const upper = [workspaceId, Dexie.maxKey];
  return database.inputs.where('[workspaceId+version]').between(lower, upper).reverse().toArray();
}

function toVersion({ id, updatedAt, version }: GraphInput) {
  return { id, updatedAt, version };
}
