import { z } from 'zod';
import { CATEGORIES, LIMITS, SEVERITIES } from '../constants';
import { locationSchema } from './common';

/** Shape the AI model (or the deterministic fallback) must return. */
export const extractionSchema = z.object({
  title: z.string().trim().min(3).max(160),
  summary: z.string().trim().min(10).max(LIMITS.maxSummaryLength),
  category: z.enum(CATEGORIES),
  severity: z.enum(SEVERITIES),
  location: locationSchema,
  peopleAffected: z.number().int().min(0).max(1_000_000).nullable(),
  vulnerableGroups: z.array(z.string().trim().min(1).max(40)).max(10),
  needs: z.array(z.string().trim().min(1).max(60)).max(12),
  hazards: z.array(z.string().trim().min(1).max(60)).max(12),
  lifeThreat: z.boolean(),
  missingInfo: z.array(z.string().trim().min(1).max(120)).max(8),
});
export type Extraction = z.infer<typeof extractionSchema>;
