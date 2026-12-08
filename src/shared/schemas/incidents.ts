import { z } from 'zod';
import { CATEGORIES, INCIDENT_STATUSES } from '../constants';

export const incidentQuerySchema = z.object({
  status: z.enum(INCIDENT_STATUSES).optional(),
  band: z.enum(['S1', 'S2', 'S3', 'S4']).optional(),
  category: z.enum(CATEGORIES).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type IncidentQuery = z.infer<typeof incidentQuerySchema>;

export const statusUpdateSchema = z.object({
  status: z.enum(INCIDENT_STATUSES),
});

export const actionDecisionSchema = z.object({
  decision: z.enum(['approved', 'blocked']),
  note: z.string().trim().max(500).default(''),
});

export const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const verifySchema = z.object({
  verified: z.boolean(),
  note: z.string().trim().max(500).default(''),
});
