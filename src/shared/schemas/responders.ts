import { z } from 'zod';
import { RESPONDER_AVAILABILITY, RESPONDER_CATEGORIES, RESPONDER_VERIFICATION_STATUSES } from '../constants';

/**
 * Responder directory contracts.
 *
 * A "verified" responder is only accepted with a source URL, and an availability
 * claim only with a named source. That keeps the directory from presenting
 * invented phone numbers or availability as operational truth.
 */
const phone = z
  .string()
  .trim()
  .max(40)
  .regex(/^[+0-9 ()-]{5,40}$/, 'Use digits, spaces and + ( ) - only');

const baseResponder = z.object({
  name: z.string().trim().min(2).max(120),
  organization: z.string().trim().min(2).max(160),
  category: z.enum(RESPONDER_CATEGORIES),
  region: z.string().trim().min(2).max(120),
  locality: z.string().trim().max(120).optional(),
  contactPhone: phone.optional(),
  contactEmail: z.string().trim().toLowerCase().email().max(200).optional(),
  capabilities: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  verificationStatus: z.enum(['verified', 'unverified']).default('unverified'),
  verificationSourceUrl: z.string().trim().url().max(500).optional(),
  availability: z.enum(RESPONDER_AVAILABILITY).default('unknown'),
  availabilitySource: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(1000).default(''),
});

function checkEvidence(value: z.infer<typeof baseResponder>, context: z.RefinementCtx): void {
  if (value.verificationStatus === 'verified' && !value.verificationSourceUrl) {
    context.addIssue({
      code: 'custom',
      path: ['verificationSourceUrl'],
      message: 'A verified responder needs a source URL',
    });
  }
  if (value.availability !== 'unknown' && !value.availabilitySource) {
    context.addIssue({
      code: 'custom',
      path: ['availabilitySource'],
      message: 'Availability needs a named source',
    });
  }
}

export const responderCreateSchema = baseResponder.superRefine(checkEvidence);

export const responderUpdateSchema = baseResponder
  .partial()
  .extend({ verificationStatus: z.enum(['verified', 'unverified']).optional() })
  .superRefine((value, context) => {
    if (Object.keys(value).length === 0) {
      context.addIssue({ code: 'custom', path: ['body'], message: 'Provide at least one field to update' });
    }
  });

export const responderQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.enum(RESPONDER_CATEGORIES).optional(),
  region: z.string().trim().max(120).optional(),
  verification: z.enum(RESPONDER_VERIFICATION_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ResponderCreateInput = z.infer<typeof responderCreateSchema>;
export type ResponderUpdateInput = z.infer<typeof responderUpdateSchema>;
export type ResponderQuery = z.infer<typeof responderQuerySchema>;
