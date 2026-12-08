import { AUDIT_EVENTS } from '../../../shared/audit-events';
import type { LiveSyncReport } from '../../../shared/schemas';
import { LIVE_FEEDS } from './feeds';
import type { LiveFeed, LiveSignalDraft, LiveSyncDeps } from './types';
import { isUsable } from './values';

/**
 * One synchronisation pass.
 *
 * Feeds are loaded concurrently and isolated from each other: a connector that
 * throws contributes an error row instead of failing the sync. Drafts are
 * deduplicated by the issuing authority's URL before the single write path, so
 * overlapping feeds cannot double-insert and a repeated sync costs one read.
 */
export async function syncLiveSignals(
  deps: LiveSyncDeps,
  feeds: readonly LiveFeed[] = LIVE_FEEDS,
): Promise<LiveSyncReport> {
  const at = deps.now().toISOString();
  if (!deps.enabled) {
    return { enabled: false, at, inserted: 0, sources: [] };
  }

  const fetched = await Promise.all(
    feeds.map(async (feed) => {
      try {
        return { feed, drafts: (await feed.load(deps.fetchImpl, deps.timeoutMs, deps.now)).filter(isUsable) };
      } catch (error) {
        return { feed, drafts: [] as LiveSignalDraft[], error: error instanceof Error ? error.message : 'feed failed' };
      }
    }),
  );

  // First occurrence of a URL wins, so overlapping feeds cannot double-insert.
  const candidates = new Map<string, { draft: LiveSignalDraft; feedId: string }>();
  for (const result of fetched) {
    for (const draft of result.drafts) {
      if (!candidates.has(draft.sourceUrl)) candidates.set(draft.sourceUrl, { draft, feedId: result.feed.id });
    }
  }

  const urls = [...candidates.keys()];
  const existing = urls.length > 0 ? await deps.signals.existingSourceUrls(urls) : new Set<string>();
  const insertedByFeed = new Map<string, number>();
  let inserted = 0;

  for (const { draft, feedId } of candidates.values()) {
    if (existing.has(draft.sourceUrl)) continue;
    await deps.signals.create(
      {
        id: crypto.randomUUID(),
        kind: draft.kind,
        headline: draft.headline,
        body: draft.body,
        area: draft.area,
        category: draft.category,
        severity: draft.severity,
        observedAt: draft.observedAt,
        sourceName: draft.sourceName,
        sourceUrl: draft.sourceUrl,
        // The only place a signal becomes independent evidence.
        origin: 'connector',
      },
      at,
    );
    inserted += 1;
    insertedByFeed.set(feedId, (insertedByFeed.get(feedId) ?? 0) + 1);
  }

  const sources = fetched.map((result) => {
    const feedInserted = insertedByFeed.get(result.feed.id) ?? 0;
    return {
      id: result.feed.id,
      label: result.feed.label,
      fetched: result.drafts.length,
      inserted: feedInserted,
      skipped: result.drafts.length - feedInserted,
      error: result.error ?? null,
    };
  });

  await deps.audit.append({
    entity: 'signal',
    entityId: 'live-sync',
    event: AUDIT_EVENTS.signalsLiveSync,
    actor: deps.actor ?? 'system:connector',
    at,
    detail: {
      inserted,
      sources: sources.map((source) => ({
        id: source.id,
        fetched: source.fetched,
        inserted: source.inserted,
        error: source.error,
      })),
    },
  });

  return { enabled: true, at, inserted, sources };
}
