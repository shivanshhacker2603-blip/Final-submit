import type { LiveSignalDraft } from './types';

/** Normalises an external link, or drops it when it is not a real web URL. */
export function httpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Keeps a parseable provider timestamp, otherwise uses the feed's fetch time. */
export function toIso(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
}

/** Reads a provider field that is only usable when it is a string. */
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A draft is written only when every field the signal table requires is usable. */
export function isUsable(draft: LiveSignalDraft): boolean {
  return (
    draft.headline.trim().length >= 3 &&
    draft.area.trim().length >= 2 &&
    /^https?:\/\//.test(draft.sourceUrl) &&
    !Number.isNaN(Date.parse(draft.observedAt))
  );
}
