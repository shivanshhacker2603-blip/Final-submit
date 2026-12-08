import type { Db } from './client';
import type { DispatchAck } from '../../shared/schemas';
import { isUniqueViolation } from './sql-errors';

/**
 * Durable dispatch-receipt consumption.
 *
 * The delivery id is the receipt's unique identity and the primary key, so the
 * check and the consumption are the **same** single INSERT: a replayed body
 * cannot pass a check that a concurrent replay also passes. The table is the
 * authority, not an in-memory set, so a replay after a restart is still refused.
 */
export class DispatchReceiptRepository {
  constructor(private readonly db: Db) {}

  /** Returns false when this delivery id was already consumed. */
  async consume(receipt: DispatchAck, receivedAt: string): Promise<boolean> {
    try {
      await this.db.batch([
        {
          sql: `INSERT INTO dispatch_receipts (delivery_id, incident_id, action_id, status, received_at)
                VALUES (?, ?, ?, ?, ?)`,
          params: [receipt.deliveryId, receipt.incidentId, receipt.actionId, receipt.status, receivedAt],
        },
      ]);
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }
}
