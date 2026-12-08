import type { Category, Severity } from '../../../shared/constants';
import type { AuditRepository } from '../../db/audit.repository';
import type { SignalRepository } from '../../db/signals.repository';

/**
 * Connector contracts.
 *
 * A connector only maps one external payload into attributed drafts; it never
 * writes, deduplicates or audits. That keeps every feed replaceable and lets
 * the synchroniser own the single write path.
 */

/** Ceiling for one connector's contribution to a sync. */
export const MAX_PER_FEED = 15;

export interface LiveSignalDraft {
  kind: 'weather' | 'traffic' | 'news' | 'field';
  headline: string;
  body: string;
  area: string;
  category: Category;
  severity: Severity;
  observedAt: string;
  sourceName: string;
  sourceUrl: string;
}

export interface LiveFeed {
  id: string;
  label: string;
  load: (fetchImpl: typeof fetch, timeoutMs: number, now: () => Date) => Promise<LiveSignalDraft[]>;
}

export interface LiveSyncDeps {
  signals: SignalRepository;
  audit: AuditRepository;
  now: () => Date;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  enabled: boolean;
  actor?: string;
}
