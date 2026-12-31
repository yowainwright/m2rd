import { Effect } from 'effect';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@/app/graph/constants';
import { encodeSnapshot, formatSnapshotLink, getSnapshotFileName } from '@/app/graph/snapshot';
import {
  createPublicSnapshotReader,
  discoverSnapshots,
  prepareSave,
  readSnapshot,
  saveSnapshot,
} from '@/packages/server/src/auth/clients/github';
import type { SaveRequest } from '@/packages/server/src/auth/clients/github/types';
import { githubFixtureFetch, signInFixture, startAuthFixture } from '../auth/utils';
import { githubGistsFixture } from './utils';

const { window } = new JSDOM();
const signal = new AbortController().signal;
const author = { githubId: '81', token: 'fixture-github-token-81' };
const recipient = { githubId: '82', token: 'fixture-github-token-82' };
const date = '2026-11-17T00:00:00.000Z';

beforeEach(() => {
  vi.stubGlobal('fetch', githubGistsFixture(fetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('preserves optional save controls and readonly target identity', () => {
  expectTypeOf<Pick<SaveRequest, keyof SaveRequest>>().toEqualTypeOf<{
    snapshot: string;
    target?: { readonly gistId: string; readonly revision: string };
    forkId?: string;
    reconcileOnly?: boolean;
  }>();
});

it.each([
  { snapshot: '{}', extra: true },
  { snapshot: '{}', target: { gistId: 'ab', revision: 'a'.repeat(40), extra: true } },
  { snapshot: '{}', target: { gistId: 'ab', revision: 'invalid' } },
  { snapshot: '{}', forkId: '../foreign' },
])('rejects an invalid authenticated save before writing a Gist: %j', async (body) => {
  const fixture = await startAuthFixture();
  vi.stubGlobal('fetch', githubFixtureFetch(fetch));
  try {
    const cookie = await signInFixture(fixture);
    const headers = { cookie, Origin: fixture.frontendOrigin, 'Content-Type': 'application/json' };
    const payload = { ...body, snapshot: await snapshot('Rejected save') };
    const response = await fetch(fixture.origin + '/api/snapshots', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    expect(response.status).toBe(400);
    const gists = await fetch('https://api.github.com/gists');
    expect(await gists.json()).toEqual([]);
  } finally {
    await fixture.close();
  }
});

it('creates separate secret snapshots and lists their original README links after metadata revisions', async () => {
  const first = await save({ snapshot: await snapshot('First share') }, author);
  const second = await save({ snapshot: await snapshot('Edited share') }, author);
  expect(second.gistId).not.toBe(first.gistId);
  const gist = await fetch(`https://api.github.com/gists/${first.gistId}`).then((result) =>
    result.json(),
  );
  expect(gist.public).toBe(false);
  expect(gist.files['README.md'].content).toContain(`](${first.url})`);
  const files = Object.keys(gist.files).filter((name) => name.endsWith('.json'));
  expect(files).toEqual([first.fileName]);
  expect(gist.history[0].version).not.toBe(first.revision);
  const listed = await discoverSnapshots(author, signal, 1, vi.fn());
  expect(listed.snapshots.find(({ gistId }) => gistId === first.gistId)?.url).toBe(first.url);
  expect((await readSnapshot(first, signal)).snapshot.records.workspace.name).toBe('First share');
  expect((await readSnapshot(second, signal)).snapshot.records.workspace.name).toBe('Edited share');
});

it.each([
  { isPublic: true, cacheControl: 'public, max-age=0, s-maxage=300' },
  { isPublic: false, cacheControl: 'no-store' },
])('serves a snapshot with Cache-Control $cacheControl', async ({ isPublic, cacheControl }) => {
  const { gistId, revision } = await save({ snapshot: await snapshot('Shared diagram') }, author);
  if (isPublic) markGistPublic(`${gistId}/${revision}`);
  const fixture = await startAuthFixture();
  try {
    const response = await fetch(`${fixture.origin}/api/snapshots/${gistId}/${revision}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(cacheControl);
    expect(await response.json()).not.toHaveProperty('isPublic');
  } finally {
    await fixture.close();
  }
});

it('prevents caching missing and rate-limited snapshot responses', async () => {
  const fixture = await startAuthFixture();
  const revision = 'a'.repeat(40);
  const url = `${fixture.origin}/api/snapshots/ffff/${revision}`;
  try {
    for (let index = 0; index < 12; index += 1) {
      const missing = await fetch(url);
      expect(missing.status).toBe(404);
      expect(missing.headers.get('Cache-Control')).toBe('no-store');
    }
    const limited = await fetch(url);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Cache-Control')).toBe('no-store');
  } finally {
    await fixture.close();
  }
});

it.each([false, true])(
  'recovers a failed README write without another Gist (applied: %s)',
  async (applied) => {
    const upstream = failNextReadmeWrite(applied);
    const request = { snapshot: await snapshot('Retry share') };
    await expect(save(request, author)).rejects.toMatchObject({ outcomeUnknown: true });
    const recovered = await save({ ...request, reconcileOnly: true }, author);
    const creates = upstream.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(creates).toHaveLength(1);
    const gist = await fetch(`https://api.github.com/gists/${recovered.gistId}`).then((result) =>
      result.json(),
    );
    expect(recovered.revision).toBe(gist.history.at(-1).version);
    expect(gist.files['README.md'].content).toContain(`](${recovered.url})`);
    await expect(save({ ...request, reconcileOnly: true }, author)).resolves.toEqual(recovered);
  },
);

it('recovers the created Gist after revision lookup fails without creating another Gist', async () => {
  const upstream = vi.fn(fetch);
  let failed = false;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const failsLookup = !failed && String(input).includes('/commits?');
    if (failsLookup) {
      failed = true;
      return Promise.reject(new Error('The revision lookup timed out.'));
    }
    return upstream(input, init);
  });
  const request = { snapshot: await snapshot('Recover created Gist') };
  await expect(save(request, author)).rejects.toMatchObject({ outcomeUnknown: true });
  const recovered = await save({ ...request, reconcileOnly: true }, author);
  const creates = upstream.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(creates).toHaveLength(1);
  const gist = await fetch(`https://api.github.com/gists/${recovered.gistId}`).then((response) =>
    response.json(),
  );
  expect(gist.files['README.md'].content).toContain(recovered.url);
  const published = await readSnapshot(recovered, signal);
  expect(published.snapshot.records.workspace.name).toBe('Recover created Gist');
});

it('preserves source attribution in a new no-target shared snapshot', async () => {
  const original = await save({ snapshot: await snapshot('Original source') }, author);
  const { gistId, revision, fileName } = original;
  const forkedFrom = { gistId, revision, fileName };
  const draft = JSON.parse(await snapshot('Attributed copy'));
  const text = JSON.stringify({ ...draft, forkedFrom });
  const shared = await save({ snapshot: text }, recipient);
  const published = await readSnapshot(shared, signal);
  expect(shared.forkedFrom).toEqual(forkedFrom);
  expect(published.snapshot.forkedFrom).toEqual(forkedFrom);
});

it.each([author, recipient])(
  'repairs a public-source create after a failed README write for $githubId',
  async (account) => {
    const original = await save({ snapshot: await snapshot('Public source') }, author);
    markGistPublic(original.gistId);
    const upstream = failNextReadmeWrite();
    const request = { snapshot: await snapshot('Private copy'), target: original };
    await expect(save(request, account)).rejects.toMatchObject({ outcomeUnknown: true });
    const recovered = await save({ ...request, reconcileOnly: true }, account);
    expect(recovered.gistId).not.toBe(original.gistId);
    const creates = upstream.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(creates).toHaveLength(1);
    const gist = await fetch(`https://api.github.com/gists/${recovered.gistId}`).then((result) =>
      result.json(),
    );
    expect(gist.files['README.md']?.content).toContain(recovered.url);
  },
);

it('keeps legacy snapshot links and ignores README links belonging to another Gist', async () => {
  const text = await snapshot('Legacy share');
  const fileName = getSnapshotFileName(1, JSON.parse(text).saveId);
  const files = { [fileName]: { content: text } };
  const body = JSON.stringify({ files, public: false, description: 'm2rd snapshot' });
  const response = await fetch('https://api.github.com/gists', { method: 'POST', body });
  const gist = await response.json();
  const link = { gistId: gist.id, revision: gist.history[0].version };
  const legacy = await discoverSnapshots(author, signal, 1, vi.fn());
  expect(legacy.snapshots[0].url).toBe(formatSnapshotLink(link));
  const foreign = formatSnapshotLink({ gistId: 'ffff', revision: 'a'.repeat(40) });
  const readme = { 'README.md': { content: `[Open diagram](${foreign})` } };
  await fetch(`https://api.github.com/gists/${gist.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ files: readme }),
  });
  const listed = await discoverSnapshots(author, signal, 1, vi.fn());
  expect(listed.snapshots[0].gistId).toBe(gist.id);
  expect(listed.snapshots[0].url).not.toBe(foreign);
});

it.each(['missing', 'invalid'])(
  'falls back from a %s README snapshot and recovers the same save',
  async (kind) => {
    const text = await snapshot('Healthy snapshot');
    const request = { snapshot: text };
    const original = await save(request, author);
    let brokenRevision = 'f'.repeat(40);
    if (kind === 'invalid') {
      const bad = { [original.fileName]: { content: '{}' } };
      const response = await fetch(`https://api.github.com/gists/${original.gistId}`, {
        method: 'PATCH',
        body: JSON.stringify({ files: bad }),
      });
      brokenRevision = (await response.json()).history[0].version;
    }
    const destination = formatSnapshotLink({ gistId: original.gistId, revision: brokenRevision });
    const files = {
      [original.fileName]: { content: text },
      'README.md': { content: `[Open diagram](${destination})` },
    };
    const updated = await fetch(`https://api.github.com/gists/${original.gistId}`, {
      method: 'PATCH',
      body: JSON.stringify({ files }),
    });
    const revision = (await updated.json()).history[0].version;
    const fallback = formatSnapshotLink({ gistId: original.gistId, revision });
    const listed = await discoverSnapshots(author, signal, 1, vi.fn());
    expect(listed.snapshots[0]?.url).toBe(fallback);
    const recovered = await save({ ...request, reconcileOnly: true }, author);
    expect(recovered.url).toBe(fallback);
    const remaining = await fetch('https://api.github.com/gists').then((response) =>
      response.json(),
    );
    expect(remaining).toHaveLength(1);
  },
);

it('does not replace a valid README link when its published revision temporarily fails', async () => {
  const request = { snapshot: await snapshot('Keep published link') };
  const shared = await save(request, author);
  const upstream = vi.fn(fetch);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const published =
      String(input) === `https://api.github.com/gists/${shared.gistId}/${shared.revision}`;
    if (published) return Promise.resolve(new Response(null, { status: 503 }));
    return upstream(input, init);
  });
  const listed = await discoverSnapshots(author, signal, 1, vi.fn());
  expect(listed).toMatchObject({ snapshots: [], incomplete: true });
  await expect(save({ ...request, reconcileOnly: true }, author)).rejects.toMatchObject({
    status: 502,
  });
  const writes = upstream.mock.calls.filter(
    ([, init]) => init?.method === 'PATCH' || init?.method === 'POST',
  );
  expect(writes).toHaveLength(0);
});

it('shares a cached frozen revision and charges failed lookups to the requesting peer', async () => {
  const { gistId, revision } = await save({ snapshot: await snapshot('Cached graph') }, author);
  const upstream = vi.fn(fetch);
  vi.stubGlobal('fetch', upstream);
  const read = createPublicSnapshotReader();
  const firstRead = read(gistId, revision, 'reader', signal);
  const secondRead = read(gistId.toUpperCase(), revision, 'reader', signal);
  const first = await firstRead;
  await expect(secondRead).resolves.toEqual(first);
  expect(upstream).toHaveBeenCalledTimes(1);
  for (let index = 1; index < 12; index += 1) {
    await expect(read('bad', revision, 'reader', signal)).rejects.toMatchObject({ status: 404 });
  }
  await expect(read('bad', revision, 'reader', signal)).rejects.toMatchObject({ status: 429 });
  await expect(read(gistId, revision, 'reader', signal)).resolves.toEqual(first);
  expect(upstream).toHaveBeenCalledTimes(12);
  await expect(read('bad', revision, 'another reader', signal)).rejects.toMatchObject({
    status: 404,
  });
});

it('shares one rolling budget across public readers', async () => {
  const read = createPublicSnapshotReader();
  const revision = 'a'.repeat(40);
  const upstream = vi.fn(() => Promise.resolve(new Response(null, { status: 404 })));
  vi.stubGlobal('fetch', upstream);
  for (let index = 0; index < 48; index += 1) {
    await expect(read('ab', revision, String(index), signal)).rejects.toMatchObject({
      status: 404,
    });
  }
  await expect(read('ab', revision, 'last', signal)).rejects.toMatchObject({ status: 429 });
  expect(upstream).toHaveBeenCalledTimes(48);
});

it('caps cached snapshot views per visitor and across all visitors for one rolling hour', async () => {
  const { gistId, revision } = await save({ snapshot: await snapshot('Popular graph') }, author);
  const upstream = vi.fn(fetch);
  vi.stubGlobal('fetch', upstream);
  const read = createPublicSnapshotReader();
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    const view = await read(gistId, revision, 'reader', signal);
    for (let index = 1; index < 100; index += 1) {
      await expect(read(gistId, revision, 'reader', signal)).resolves.toEqual(view);
    }
    await expect(read(gistId, revision, 'reader', signal)).rejects.toMatchObject({ status: 429 });
    for (let index = 100; index < 1_000; index += 1) {
      const peer = String(Math.floor(index / 100));
      await read(gistId, revision, peer, signal);
    }
    await expect(read(gistId, revision, 'another reader', signal)).rejects.toMatchObject({
      status: 429,
    });
    expect(upstream).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(3_600_000);
    await expect(read(gistId, revision, 'reader', signal)).resolves.toEqual(view);
  } finally {
    vi.useRealTimers();
  }
});

it('stops serving a deleted revision after the five-minute cache lifetime', async () => {
  const { gistId, revision } = await save({ snapshot: await snapshot('Deleted graph') }, author);
  const read = createPublicSnapshotReader();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const cached = await read(gistId, revision, 'first reader', signal);
    const deleted = vi.fn(() => Promise.resolve(new Response(null, { status: 404 })));
    vi.stubGlobal('fetch', deleted);
    vi.setSystemTime(Date.now() + 299_999);
    await expect(read(gistId, revision, 'new reader', signal)).resolves.toEqual(cached);
    expect(deleted).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 2);
    await expect(read(gistId, revision, 'new reader', signal)).rejects.toMatchObject({
      status: 404,
    });
    expect(deleted).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('fetches only the requested discovery page, including pages without matching snapshots', async () => {
  const upstream = vi.fn(() =>
    Promise.resolve(Response.json([], { headers: { Link: '<page>; rel="next"' } })),
  );
  vi.stubGlobal('fetch', upstream);
  await expect(discoverSnapshots(author, signal, 2, vi.fn())).resolves.toEqual({
    snapshots: [],
    hasNext: true,
    incomplete: false,
  });
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream).toHaveBeenCalledWith(
    'https://api.github.com/gists?per_page=20&page=2',
    expect.anything(),
  );
});

it('bounds concurrent discovery pages and detail reads across accounts', async () => {
  const { release, full, peak } = holdDiscoveryReads();
  const charge = vi.fn();
  const waitingAccountCharge = vi.fn();
  const listings = Promise.allSettled(
    ['1', '2', '3', '4'].map((githubId) =>
      discoverSnapshots({ ...author, githubId }, signal, 1, charge),
    ),
  );
  try {
    await full.promise;
    await expect(
      discoverSnapshots(recipient, signal, 1, waitingAccountCharge),
    ).rejects.toMatchObject({ status: 429 });
    expect(waitingAccountCharge).not.toHaveBeenCalled();
    expect(charge).toHaveBeenCalledTimes(4);
  } finally {
    release.resolve();
    await listings;
  }
  expect(peak()).toBe(8);
  await expect(discoverSnapshots(recipient, signal, 1, waitingAccountCharge)).resolves.toEqual({
    snapshots: [],
    hasNext: false,
    incomplete: false,
  });
  expect(waitingAccountCharge).toHaveBeenCalledOnce();
});

it('restarts discovery at page one when a continuation belongs to a different session account', async () => {
  const fixture = await startAuthFixture();
  const upstream = vi.fn(githubFixtureFetch(fetch));
  vi.stubGlobal('fetch', upstream);
  try {
    const cookie = await signInFixture(fixture);
    const headers = { cookie, Origin: fixture.frontendOrigin };
    const url = fixture.origin + '/api/snapshots?page=2&account=';
    const restarted = await fetch(url + 'previous-account', { headers });
    expect(restarted.status).toBe(200);
    const session = await fixture.auth.api.getSession({ headers: new Headers(headers) });
    const owner = session!.user.id;
    expect(restarted.headers.get('M2rd-Account-Id')).toBe(owner);
    expect(restarted.headers.get('Access-Control-Expose-Headers')).toContain('M2rd-Account-Id');
    expect(upstream).toHaveBeenCalledWith(
      'https://api.github.com/gists?per_page=20&page=1',
      expect.anything(),
    );
    expect(upstream).not.toHaveBeenCalledWith(
      'https://api.github.com/gists?per_page=20&page=2',
      expect.anything(),
    );
    const continued = await fetch(url + encodeURIComponent(owner), { headers });
    expect(continued.status).toBe(200);
    expect(upstream).toHaveBeenCalledWith(
      'https://api.github.com/gists?per_page=20&page=2',
      expect.anything(),
    );
  } finally {
    await fixture.close();
  }
});

it('imports 20 authenticated cold revisions without spending the public read budget', async () => {
  let shares: Awaited<ReturnType<typeof save>>[] = [];
  for (const index of Array.from({ length: 20 }, (_, value) => value)) {
    const shared = await save({ snapshot: await snapshot(`Import ${index}`) }, author);
    shares = shares.concat(shared);
  }
  const fixture = await startAuthFixture();
  vi.stubGlobal('fetch', githubFixtureFetch(fetch));
  try {
    const cookie = await signInFixture(fixture);
    const headers = { cookie, Origin: fixture.frontendOrigin };
    const listed = await fetch(fixture.origin + '/api/snapshots?import=20', { headers });
    expect(listed.status).toBe(200);
    const imported = await listed.json();
    expect(imported).toHaveLength(20);
    expect(imported.every((item: { snapshot: unknown }) => item.snapshot)).toBe(true);
    for (const share of shares.slice(0, 12)) {
      const path = `/api/snapshots/${share.gistId}/${share.revision}`;
      expect((await fetch(fixture.origin + path)).status).toBe(200);
    }
    const limited = await fetch(fixture.origin + '/api/snapshots?import=5', { headers });
    expect(await limited.json()).toHaveLength(5);
    const anonymous = await fetch(fixture.origin + '/api/snapshots?import=20');
    expect(anonymous.status).toBe(401);
  } finally {
    await fixture.close();
  }
});

it('keeps transient discovery failures retryable while skipping already imported Gists', async () => {
  const failed = await save({ snapshot: await snapshot('Recovered') }, author);
  await save({ snapshot: await snapshot('Available') }, author);
  const fixture = await startAuthFixture();
  const upstream = githubFixtureFetch(fetch);
  let unavailable = true;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const fails = unavailable && String(input) === `https://api.github.com/gists/${failed.gistId}`;
    if (!fails) return upstream(input, init);
    unavailable = false;
    return Promise.resolve(new Response(null, { status: 502 }));
  });
  try {
    const cookie = await signInFixture(fixture);
    const headers = { cookie, Origin: fixture.frontendOrigin };
    const url = fixture.origin + '/api/snapshots?import=20';
    const partial = await fetch(url, { headers });
    const imported = await partial.json();
    expect(imported).toHaveLength(1);
    expect(partial.headers.get('M2rd-Snapshot-Error')).toContain('Retry');
    const retry = await fetch(url + '&cached=' + imported[0].gistId, { headers });
    expect(retry.headers.get('M2rd-Snapshot-Error')).toBeNull();
    const recovered = await retry.json();
    expect(recovered.map((item: { gistId: string }) => item.gistId)).toEqual([failed.gistId]);
  } finally {
    await fixture.close();
  }
});

it('appends a new owner snapshot, reconciles a retry, and keeps both frozen revisions readable', async () => {
  const first = await save({ snapshot: await snapshot('Original') }, author);
  const edited = await snapshot('Edited');
  const second = await save({ snapshot: edited, target: first }, author);
  expect(second.gistId).toBe(first.gistId);
  expect(second.revision).not.toBe(first.revision);
  expect(second.fileName).not.toBe(first.fileName);
  const original = await readSnapshot(first, signal);
  expect(original.snapshot.records.workspace.name).toBe('Original');
  const current = await readSnapshot(second, signal);
  expect(current.snapshot.records.workspace.name).toBe('Edited');
  await expect(save({ snapshot: edited, target: first }, author)).resolves.toEqual(second);
});

it('forks the exact original attribution into the recipient account and appends later edits there', async () => {
  const original = await save({ snapshot: await snapshot('Original') }, author);
  const fork = await save(
    { snapshot: await snapshot('Recipient edit'), target: original },
    recipient,
  );
  expect(fork.gistId).not.toBe(original.gistId);
  const loaded = await readSnapshot(fork, signal);
  expect(loaded.ownerId).toBe(recipient.githubId);
  expect(loaded.snapshot.records.workspace.name).toBe('Recipient edit');
  const { gistId, revision, fileName } = original;
  expect(loaded.snapshot.forkedFrom).toEqual({ gistId, revision, fileName });
  const gist = await fetch(`https://api.github.com/gists/${fork.gistId}`).then((result) =>
    result.json(),
  );
  expect(gist.files['README.md'].content).toContain(fork.url);
  const newer = await save({ snapshot: await snapshot('Next edit'), target: fork }, recipient);
  expect(newer.gistId).toBe(fork.gistId);
  expect((await readSnapshot(original, signal)).snapshot.records.workspace.name).toBe('Original');
});

it.each([author, recipient])(
  'saves edits from a public source in a fresh unlisted Gist for $githubId',
  async (account) => {
    const original = await save({ snapshot: await snapshot('Public source') }, author);
    const upstream = markGistPublic(original.gistId);
    const request = { snapshot: await snapshot('Unlisted edit'), target: original };
    const edited = await save(request, account);
    expect(edited.gistId).not.toBe(original.gistId);
    const { gistId, revision, fileName } = original;
    expect(edited.forkedFrom).toEqual({ gistId, revision, fileName });
    await expect(save({ ...request, reconcileOnly: true }, account)).resolves.toEqual(edited);
    const writes = upstream.mock.calls.filter(([, init]) => init?.method);
    expect(writes).toHaveLength(2);
    const [[url, init], [readmeUrl, readmeInit]] = writes;
    expect(url).toBe('https://api.github.com/gists');
    expect(JSON.parse(String(init?.body)).public).toBe(false);
    expect(readmeUrl).toBe(`https://api.github.com/gists/${edited.gistId}`);
    expect(JSON.parse(String(readmeInit?.body)).files['README.md'].content).toContain(edited.url);
  },
);

it('rechecks visibility before writing a prepared edit', async () => {
  const target = await save({ snapshot: await snapshot('Original') }, author);
  const prepared = await prepareSave(
    { snapshot: await snapshot('Private edit'), target },
    author,
    signal,
  );
  if (prepared.existing) throw new Error('Expected an unsaved edit.');
  markGistPublic(target.gistId);
  const result = await saveSnapshot(prepared, author, signal);
  expect(result.gistId).not.toBe(target.gistId);
});

it('declines the write when GitHub omits the destination visibility', async () => {
  const target = await save({ snapshot: await snapshot('Original') }, author);
  const prepared = await prepareSave(
    { snapshot: await snapshot('Edited'), target },
    author,
    signal,
  );
  if (prepared.existing) throw new Error('Expected an unsaved edit.');
  const upstream = vi.fn(() =>
    Promise.resolve(Response.json({ id: target.gistId, owner: { id: 81 }, files: {} })),
  );
  vi.stubGlobal('fetch', upstream);
  await expect(saveSnapshot(prepared, author, signal)).rejects.toThrow();
  expect(upstream).toHaveBeenCalledOnce();
  expect(upstream).toHaveBeenCalledWith(
    `https://api.github.com/gists/${target.gistId}`,
    expect.not.objectContaining({ method: 'PATCH' }),
  );
});

it('stops preparation when a GitHub listing exceeds the lookup budget', async () => {
  const upstream = vi.fn(() =>
    Promise.resolve(Response.json([], { headers: { Link: '<page>; rel="next"' } })),
  );
  vi.stubGlobal('fetch', upstream);
  const request = { snapshot: await snapshot('New diagram') };
  await expect(prepareSave(request, author, signal)).rejects.toMatchObject({ status: 429 });
  expect(upstream).toHaveBeenCalledTimes(32);
});

it('recovers a recent save from long history without reading older history pages', async () => {
  const first = await save({ snapshot: await snapshot('Original') }, author);
  for (let index = 0; index < 30; index += 1) {
    await save({ snapshot: await snapshot(`Edit ${index}`), target: first }, author);
  }
  const text = await snapshot('Latest edit');
  const saved = await save({ snapshot: text, target: first }, author);
  const upstream = vi.fn(fetch);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await upstream(input, init);
    const url = new URL(String(input));
    if (!url.pathname.endsWith('/commits')) return response;
    const history = await response.json();
    const headers = { Link: '<older-page>; rel="next"' };
    return Response.json(history.slice(0, 20), { headers });
  });
  const request = { snapshot: text, target: first, reconcileOnly: true };
  await expect(save(request, author)).resolves.toEqual(saved);
  expect(upstream).toHaveBeenCalledTimes(5);
  expect(upstream).not.toHaveBeenCalledWith(expect.stringContaining('page=2'), expect.anything());
});

it('accepts both reconciliation flags when retrying through the authenticated HTTP route', async () => {
  const fixture = await startAuthFixture();
  const upstream = vi.fn(fetch);
  vi.stubGlobal('fetch', githubFixtureFetch(upstream));
  try {
    const cookie = await signInFixture(fixture);
    const headers = { cookie, Origin: fixture.frontendOrigin, 'Content-Type': 'application/json' };
    const text = await snapshot('HTTP retry');
    const post = (reconcileOnly?: boolean) =>
      fetch(fixture.origin + '/api/snapshots', {
        method: 'POST',
        headers,
        body: JSON.stringify({ snapshot: text, reconcileOnly }),
      });
    const initial = await post();
    expect(initial.status).toBe(200);
    const saved = await initial.json();
    for (const flag of [false, true]) {
      const retry = await post(flag);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual(saved);
    }
    expect(
      fixture.database.prepare("SELECT count FROM usage WHERE window_type = 'day'").get(),
    ).toEqual({ count: 3 });
    fixture.database.prepare("UPDATE usage SET count = 100 WHERE window_type = 'day'").run();
    upstream.mockClear();
    expect((await post(true)).status).toBe(429);
    expect(upstream).not.toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/api\.github\.com\/gists/),
      expect.anything(),
    );
  } finally {
    await fixture.close();
  }
});

const markGistPublic = (gistPath: string, fallback = fetch) => {
  const upstream = vi.fn<typeof fetch>(async (input, init) => {
    const response = await fallback(input, init);
    if (init?.method) return response;
    if (String(input) !== `https://api.github.com/gists/${gistPath}`) return response;
    const gist = await response.json();
    return Response.json({ ...gist, public: true });
  });
  vi.stubGlobal('fetch', upstream);
  return upstream;
};

it('recovers the same save after an external writer creates an ordinal collision', async () => {
  const original = await save({ snapshot: await snapshot('Original') }, author);
  const edited = await snapshot('Our edit');
  const request = { snapshot: edited, target: original };
  const prepared = await prepareSave(request, author, signal);
  if (prepared.existing) throw new Error('The fixture save unexpectedly exists.');
  const external = await save(
    { snapshot: await snapshot('External edit'), target: original },
    author,
  );
  await expect(saveSnapshot(prepared, author, signal)).rejects.toMatchObject({
    outcomeUnknown: true,
  });
  const recovered = await save({ ...request, reconcileOnly: true }, author);
  expect(recovered.gistId).toBe(original.gistId);
  expect(recovered.fileName).toContain('0000000003');
  expect((await readSnapshot(recovered, signal)).snapshot.records.workspace.name).toBe('Our edit');
  expect((await readSnapshot(external, signal)).snapshot.records.workspace.name).toBe(
    'External edit',
  );
  expect((await readSnapshot(original, signal)).snapshot.records.workspace.name).toBe('Original');
  await expect(save({ ...request, reconcileOnly: true }, author)).resolves.toEqual(recovered);
  const next = await save({ snapshot: await snapshot('Next edit'), target: recovered }, author);
  expect(next.fileName).toContain('0000000004');
});

const failNextReadmeWrite = (applied = false) => {
  const networkFetch = fetch;
  let fail = true;
  const upstream = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const files = init?.body ? JSON.parse(String(init.body)).files : undefined;
    const writesReadme = init?.method === 'PATCH' && files?.['README.md'];
    const shouldFail = fail && writesReadme;
    if (shouldFail) {
      fail = false;
      if (applied) await networkFetch(input, init);
      throw new Error('The README response timed out.');
    }
    return networkFetch(input, init);
  });
  vi.stubGlobal('fetch', upstream);
  return upstream;
};

const holdDiscoveryReads = () => {
  const release = Promise.withResolvers<void>();
  const full = Promise.withResolvers<void>();
  const ids = ['a', 'b', 'c'];
  const page = ids.map((id) => ({
    id,
    public: false,
    owner: { id: 81 },
    files: {},
    description: 'm2rd snapshot',
  }));
  let active = 0;
  let peak = 0;
  vi.stubGlobal('fetch', async (input: string) => {
    if (new URL(input).pathname === '/gists') return Response.json(page);
    active += 1;
    peak = Math.max(peak, active);
    if (active === 8) full.resolve();
    await release.promise;
    active -= 1;
    return new Response(null, { status: 404 });
  });
  return { release, full, peak: () => peak };
};

const save = async (request: SaveRequest, access: typeof author) => {
  const prepared = await prepareSave(request, access, signal);
  return prepared.existing ?? saveSnapshot(prepared, access, signal);
};

const snapshot = (name: string) => {
  const records = {
    input: {
      id: 'input',
      workspaceId: 'workspace',
      version: 1,
      format: 'mermaid' as const,
      source: 'flowchart LR\nA --> B',
      updatedAt: date,
    },
    workspace: {
      id: 'workspace',
      activeInputId: 'input',
      activeTranslationId: 'translation',
      name,
      updatedAt: date,
    },
    translation: {
      id: 'translation',
      inputId: 'input',
      error: null,
      settings: DEFAULT_SETTINGS,
      view: {},
      updatedAt: date,
      elements: { edges: [], nodes: [] },
    },
  };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Fixture graph</text></svg>';
  const saveId = crypto.randomUUID();
  return Effect.runPromise(encodeSnapshot({ records, svg, saveId, ordinal: 1 }, window));
};
