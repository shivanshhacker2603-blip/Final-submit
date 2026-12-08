import { z } from 'zod';
import { CATEGORIES, SEVERITIES, SIGNAL_KINDS } from '../constants';
import { headlineSchema } from './common';

/** Only real web links: `javascript:`/`data:` URLs would become script in the console. */
const httpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      const protocol = new URL(value).protocol;
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter an http or https URL');

export const signalInputSchema = z.object({
  kind: z.enum(SIGNAL_KINDS),
  headline: headlineSchema,
  body: z.string().trim().max(1000).default(''),
  area: z.string().trim().min(2).max(120),
  category: z.enum(CATEGORIES).nullable().default(null),
  severity: z.enum(SEVERITIES),
  observedAt: z.string().datetime({ offset: true }).or(z.string().datetime()),
  sourceName: z.string().trim().min(2).max(80),
  sourceUrl: httpUrlSchema.optional(),
});
export type SignalInput = z.infer<typeof signalInputSchema>;

export const signalQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
