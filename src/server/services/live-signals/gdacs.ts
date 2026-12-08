import type { Category, Severity } from '../../../shared/constants';
import { sanitizeText } from '../../../shared/sanitize';
import { extractTag } from './parsers/xml';
import { parseRssItems } from './parsers/rss';
import { MAX_PER_FEED, type LiveSignalDraft } from './types';
import { httpUrl, toIso } from './values';

/**
 * GDACS (EU Joint Research Centre) disaster alerts.
 *
 * The authority's own link is kept as `sourceUrl`, which is what makes
 * cross-feed deduplication and operator attribution possible.
 */

const GDACS_URL = 'https://www.gdacs.org/xml/rss.xml';

const GDACS_CATEGORY: Record<string, Category> = {
  FL: 'flood',
  TC: 'flood',
  TS: 'flood',
  WF: 'fire',
  EQ: 'structural',
  VO: 'structural',
  DR: 'other',
};

const GDACS_SEVERITY: Record<string, Severity> = {
  Red: 'critical',
  Orange: 'high',
  Green: 'low',
};

export async function fetchGdacs(
  fetchImpl: typeof fetch,
  timeoutMs: number,
  now: () => Date,
): Promise<LiveSignalDraft[]> {
  const response = await fetchImpl(GDACS_URL, {
    headers: { accept: 'application/rss+xml, application/xml;q=0.9' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`GDACS responded with ${response.status}`);

  const fallbackTime = now().toISOString();
  const drafts: LiveSignalDraft[] = [];
  for (const item of parseRssItems(await response.text())) {
    const title = extractTag(item, 'title');
    const link = httpUrl(extractTag(item, 'link'));
    if (!title || !link) continue;

    const eventType = extractTag(item, 'gdacs:eventtype') ?? '';
    const alertLevel = extractTag(item, 'gdacs:alertlevel') ?? 'Green';
    const country = extractTag(item, 'gdacs:country');
    const eventName = extractTag(item, 'gdacs:eventname');
    const area = sanitizeText([eventName, country].filter(Boolean).join(' ') || 'Global', 120);

    drafts.push({
      kind: 'news',
      headline: sanitizeText(title, 160),
      body: sanitizeText(extractTag(item, 'description') ?? title, 900),
      area: area.length >= 2 ? area : 'Global',
      category: GDACS_CATEGORY[eventType] ?? 'other',
      severity: GDACS_SEVERITY[alertLevel] ?? 'low',
      observedAt: toIso(extractTag(item, 'gdacs:fromdate') ?? extractTag(item, 'pubDate'), fallbackTime),
      sourceName: 'GDACS (EU JRC)',
      sourceUrl: link,
    });
  }
  return drafts.slice(0, MAX_PER_FEED);
}
