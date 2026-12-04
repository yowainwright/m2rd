import type { SnapshotLink, SnapshotProvenance } from '@/app/graph/snapshot';
import type { z } from 'zod';
import type { saveSchema } from './index';

export type GitHubAccess = { token: string; githubId: string };
export type SavedSnapshot = SnapshotProvenance & { url: string };
export type SaveRequest = Omit<z.infer<typeof saveSchema>, 'target'> & {
  target?: SnapshotLink;
};
