import { MAX_PER_FEED } from '../types';

/** Splits an RSS document into raw `<item>` bodies without pulling in an XML parser. */
export function parseRssItems(xml: string, limit = MAX_PER_FEED): string[] {
  const items: string[] = [];
  const matcher = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(xml)) !== null && items.length < limit) {
    if (match[1]) items.push(match[1]);
  }
  return items;
}
