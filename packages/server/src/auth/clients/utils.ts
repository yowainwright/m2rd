import { Cache, Effect, Exit, Option } from 'effect';
import { AdmissionError } from '../utils';

type ReadLimits = { perHour: number; perPeer: number };
type SnapshotLimits = { views: ReadLimits; upstream: ReadLimits };

const hourMs = 3_600_000;

export const createCachedSnapshotReader = <A>(
  loadRevision: (key: string) => Effect.Effect<A, Error>,
  limits: SnapshotLimits,
) => {
  const chargeView = createPublicReadBudget(limits.views);
  const chargeUpstream = createPublicReadBudget(limits.upstream);
  const cache = Effect.runSync(
    Cache.makeWith(loadRevision, {
      capacity: 24,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? '5 minutes' : 0),
    }),
  );
  return (key: string, peer: string, signal: AbortSignal) => {
    const read = Effect.gen(function* () {
      chargeView(peer);
      const existing = yield* Cache.getOption(cache, key);
      if (Option.isSome(existing)) return existing.value;
      chargeUpstream(peer);
      return yield* Cache.get(cache, key);
    });
    return Effect.runPromise(read, { signal });
  };
};

const createPublicReadBudget = (limits: ReadLimits) => {
  let recent: { peer: string; time: number }[] = [];
  const { perHour, perPeer } = limits;
  return (peer: string) => {
    const now = performance.now();
    const oldest = recent[0];
    const expired = oldest && now - oldest.time >= hourMs;
    const active = expired ? recent.filter(({ time }) => now - time < hourMs) : recent;
    const peerExhausted = active.filter((entry) => entry.peer === peer).length >= perPeer;
    const exhausted = peerExhausted || active.length >= perHour;
    if (exhausted) {
      throw new AdmissionError('Snapshot read limit reached. Retry later.');
    }
    recent = [...active, { peer, time: now }];
  };
};
