import { z } from 'zod';

/**
 * Delivery receipt sent back by a dispatch receiver.
 *
 * The endpoint is machine-to-machine and authenticated by an HMAC over the raw
 * request body, so this contract is validated after the signature is checked.
 */
export const dispatchAckSchema = z.object({
  /** Correlates the acknowledgement with the `dispatch.sent` audit entry. */
  deliveryId: z.string().trim().min(8).max(100),
  incidentId: z.string().trim().min(1).max(100),
  actionId: z.string().trim().min(1).max(100),
  status: z.enum(['received', 'failed']),
  note: z.string().trim().max(300).default(''),
});
export type DispatchAck = z.infer<typeof dispatchAckSchema>;
