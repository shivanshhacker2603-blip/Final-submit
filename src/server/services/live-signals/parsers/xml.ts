/**
 * Minimal XML helpers for RSS feeds.
 *
 * Feeds are read with two narrow, well-tested regexes rather than an XML parser
 * dependency: the input is an official feed with a stable shape, every value is
 * length-capped after decoding, and nothing here is trusted as markup.
 */

/** Decodes the five predefined entities and numeric references in feed text. */
export function decodeXmlEntities(value: string): string {
  return (
    value
      .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      // Last, so `&amp;lt;` decodes to `&lt;` rather than to a tag delimiter.
      .replace(/&amp;/g, '&')
  );
}

/** Reads the first occurrence of a tag and returns its decoded, trimmed text. */
export function extractTag(item: string, name: string): string | null {
  const pattern = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
  const match = item.match(pattern);
  return match?.[1] === undefined ? null : decodeXmlEntities(match[1]).trim();
}
