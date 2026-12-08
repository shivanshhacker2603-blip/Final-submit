import { z } from 'zod';

/**
 * Validation primitives shared by every contract domain.
 *
 * This module deliberately depends on no sibling contract, so any domain
 * module can import it without creating a cycle.
 */

/**
 * Rejects markup delimiters and control characters: defence in depth against
 * stored XSS. Iterating code points avoids both a control-character regex and
 * the Unicode edge cases of a character class.
 */
function rejectUnsafeCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || character === '<' || character === '>') return false;
  }
  return true;
}

export const plainTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(rejectUnsafeCharacters, 'Contains unsupported characters');

export const headlineSchema = z
  .string()
  .trim()
  .min(3)
  .max(160)
  .refine(rejectUnsafeCharacters, 'Contains unsupported characters');

export const locationSchema = z.object({
  text: z.string().trim().min(1).max(300),
  region: z.string().trim().max(120).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});
