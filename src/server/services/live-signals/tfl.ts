import type { Severity } from '../../../shared/constants';
import { sanitizeText } from '../../../shared/sanitize';
import { MAX_PER_FEED, type LiveSignalDraft } from './types';
import { httpUrl, text, toIso } from './values';

/** Transport for London road disruptions: live traffic incidents. */

const TFL_URL = 'https://api.tfl.gov.uk/Road/all/Disruption';

interface TflDisruption {
  id?: unknown;
  url?: unknown;
  severity?: unknown;
  category?: unknown;
  subCategory?: unknown;
  comments?: unknown;
  currentUpdate?: unknown;
  currentUpdateDateTime?: unknown;
  lastModifiedTime?: unknown;
  startDateTime?: unknown;
  location?: unknown;
}

const TFL_SEVERITY: Record<string, Severity> = {
  Severe: 'high',
  Moderate: 'moderate',
  Slight: 'low',
  Minimal: 'low',
};

export async function fetchTfl(
  fetchImpl: typeof fetch,
  timeoutMs: number,
  now: () => Date,
): Promise<LiveSignalDraft[]> {
  const response = await fetchImpl(TFL_URL, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`TfL responded with ${response.status}`);

  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error('TfL returned an unexpected payload');

  const fallbackTime = now().toISOString();
  const drafts: LiveSignalDraft[] = [];
  for (const entry of payload.slice(0, MAX_PER_FEED * 3) as TflDisruption[]) {
    const relative = text(entry.url);
    const sourceUrl = httpUrl(relative.startsWith('http') ? relative : `https://api.tfl.gov.uk${relative}`);
    if (!sourceUrl) continue;

    const location = sanitizeText(text(entry.location) || 'London road network', 100);
    const description = sanitizeText([text(entry.comments), text(entry.currentUpdate)].filter(Boolean).join(' '), 900);
    const headline = sanitizeText(
      `${text(entry.subCategory) || text(entry.category) || 'Road disruption'} — ${location}`,
      160,
    );
    if (headline.length < 3) continue;

    drafts.push({
      kind: 'traffic',
      headline,
      body: description || headline,
      area: sanitizeText(`${location} London`, 120),
      category: 'traffic',
      severity: TFL_SEVERITY[text(entry.severity)] ?? 'moderate',
      observedAt: toIso(
        text(entry.currentUpdateDateTime) || text(entry.lastModifiedTime) || text(entry.startDateTime),
        fallbackTime,
      ),
      sourceName: 'Transport for London',
      sourceUrl,
    });
    if (drafts.length >= MAX_PER_FEED) break;
  }
  return drafts;
}
