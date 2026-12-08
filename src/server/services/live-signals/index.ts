/**
 * Live signal connectors.
 *
 * Weather was already a real external source; traffic and humanitarian news
 * were operator-entered. These connectors close that gap with two keyless,
 * public feeds:
 *   - GDACS (EU Joint Research Centre) RSS: authoritative disaster alerts.
 *   - Transport for London road disruptions: live traffic incidents.
 *
 * Every connector only maps a payload into attributed drafts. Failure
 * isolation, validation, URL deduplication, insertion and the audit entry live
 * once in `sync.ts`, so no connector can bypass them.
 */
export { LIVE_FEEDS } from './feeds';
export { decodeXmlEntities, extractTag } from './parsers/xml';
export { parseRssItems } from './parsers/rss';
export { fetchGdacs } from './gdacs';
export { fetchTfl } from './tfl';
export { syncLiveSignals } from './sync';
export type { LiveFeed, LiveSignalDraft, LiveSyncDeps } from './types';
