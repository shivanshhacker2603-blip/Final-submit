/**
 * Audit event vocabulary.
 *
 * These strings are persisted and asserted by tests, so they live in one place:
 * a typo can no longer create a second, silently different event name.
 */
export const AUDIT_EVENTS = {
  reportReceived: 'report.received',
  reportExtracted: 'report.extracted',
  reportAssessed: 'report.assessed',
  actionsProposed: 'actions.proposed',
  statusChanged: 'status.changed',
  verificationConfirmed: 'verification.confirmed',
  verificationReopened: 'verification.reopened',
  verificationRerun: 'verification.rerun',
  actionApproved: 'action.approved',
  actionBlocked: 'action.blocked',
  actionCompleted: 'action.completed',
  dispatchSent: 'dispatch.sent',
  dispatchFailed: 'dispatch.failed',
  dispatchAcknowledged: 'dispatch.acknowledged',
  signalRecorded: 'signal.recorded',
  signalsLiveSync: 'signals.live_sync',
  responderCreated: 'responder.created',
  responderUpdated: 'responder.updated',
  mfaEnrolled: 'mfa.enrolled',
  mfaDisabled: 'mfa.disabled',
} as const;

export type AuditEvent = (typeof AUDIT_EVENTS)[keyof typeof AUDIT_EVENTS];
