import { useState, type ReactElement } from 'react';
import type { AuditEntry, IncidentDetail } from '../../src/shared/schemas';
import { STATUS_LABELS, type IncidentStatus } from '../../src/shared/constants';
import { api } from '../lib/api';
import { useMutation } from '../lib/useMutation';
import { useResource } from '../lib/useResource';
import { bandTone, verificationTone } from '../lib/badges';
import { bandLabel, categoryLabel, confidencePercent, formatDateTime, verificationLabel } from '../lib/format';
import { ActionList } from '../components/ActionList';
import { AuditTrail } from '../components/AuditTrail';
import { FactorList } from '../components/FactorList';
import { TriageCard } from '../components/TriageCard';
import { VerificationCard } from '../components/VerificationCard';
import { IncidentFactsCard } from '../components/IncidentFactsCard';
import { Alert, Badge, Button, Card, ErrorState, LoadingState } from '../components/ui';

interface IncidentBundle {
  incident: IncidentDetail;
  audit: AuditEntry[];
}

async function fetchIncidentBundle(id: string, signal?: AbortSignal): Promise<IncidentBundle> {
  const [incidentResult, auditResult] = await Promise.all([api.getIncident(id, signal), api.audit(id, signal)]);
  return { incident: incidentResult.incident, audit: auditResult.items };
}

export function IncidentPage({ id }: { id: string }): ReactElement {
  const bundle = useResource((signal) => fetchIncidentBundle(id, signal), id, 'The incident could not be loaded.');
  const mutation = useMutation();
  const [verifyNote, setVerifyNote] = useState('');

  const incident = bundle.data?.incident ?? null;
  const audit = bundle.data?.audit ?? [];
  const busy = mutation.busy;
  const error = mutation.error || bundle.error;

  // Every mutation answers with the new bundle, so the page installs it instead
  // of refetching the incident and its audit trail (three requests become one).
  const apply = (next: IncidentBundle): void => bundle.replace(next);

  const applyStatus = (next: IncidentStatus): Promise<void> =>
    mutation
      .run('status', async () => {
        apply(await api.updateStatus(id, next));
        return `Status updated to ${STATUS_LABELS[next]}.`;
      })
      .then(() => undefined);

  const reanalyse = (): Promise<void> =>
    mutation
      .run('reanalyse', async () => {
        apply(await api.reanalyse(id));
        return 'Verification re-run with the latest signals and live weather.';
      })
      .then(() => undefined);

  const toggleVerification = (): Promise<void> => {
    if (!incident) return Promise.resolve();
    const nowVerified = incident.verificationStatus !== 'operator_verified';
    return mutation
      .run('verify', async () => {
        apply(await api.verify(id, nowVerified, verifyNote.trim()));
        setVerifyNote('');
        return nowVerified
          ? 'Marked as operator verified. This decision is recorded in the audit trail.'
          : 'Operator verification removed; the incident returns to system-derived evidence.';
      })
      .then(() => undefined);
  };

  const decideAction = (actionId: string, decision: 'approved' | 'blocked', note: string): Promise<void> =>
    mutation
      .run('action', async () => {
        apply(await api.decideAction(id, actionId, decision, note));
        return `Action ${decision}.`;
      })
      .then(() => undefined);

  const completeAction = (actionId: string): Promise<void> =>
    mutation
      .run('action', async () => {
        apply(await api.completeAction(id, actionId));
        return 'Action marked completed.';
      })
      .then(() => undefined);

  if (bundle.loading) return <LoadingState label="Loading the incident…" />;
  if (!incident) {
    return <ErrorState message={error || 'Incident not found.'} onRetry={bundle.reload} />;
  }

  return (
    <div className="stack">
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <a href="#/incidents">Response queue</a>
        <span aria-hidden="true"> / </span>
        <span aria-current="page">Incident detail</span>
      </nav>

      {mutation.notice ? (
        <Alert tone="success" title="Saved">
          {mutation.notice}
        </Alert>
      ) : null}
      {error ? (
        <Alert tone="danger" title="That did not work">
          {error}
        </Alert>
      ) : null}

      <header className="incident-header">
        <div>
          <div className="badge-row">
            <Badge tone={bandTone(incident.priorityBand)}>{bandLabel(incident.priorityBand)}</Badge>
            <Badge tone="neutral">{categoryLabel(incident.category)}</Badge>
            <Badge tone={verificationTone(incident.verificationStatus)}>
              {verificationLabel(incident.verificationStatus)}
            </Badge>
            <Badge tone="neutral">{STATUS_LABELS[incident.status]}</Badge>
          </div>
          <h1>{incident.title}</h1>
          <p className="page-heading__lede">{incident.summary}</p>
          <p className="muted">
            Received {formatDateTime(incident.createdAt)} · {incident.sourceType} report
            {incident.voiceUsed ? ' (dictated)' : ''} · language {incident.language.toUpperCase()} · priority score{' '}
            {incident.priorityScore}/100
          </p>
        </div>
        <div className="page-heading__actions">
          <Button variant="secondary" onClick={() => void reanalyse()} busy={busy === 'reanalyse'}>
            Re-verify with live signals
          </Button>
        </div>
      </header>

      <div className="incident-columns">
        <div className="stack">
          <IncidentFactsCard incident={incident} />

          <VerificationCard
            incident={incident}
            verifyNote={verifyNote}
            onVerifyNoteChange={setVerifyNote}
            onToggleVerification={() => void toggleVerification()}
            onReanalyse={() => void reanalyse()}
            busy={busy === 'verify' || busy === 'reanalyse'}
          />

          <Card
            title="Response actions"
            description="Proposed by a deterministic playbook. Approving an action moves the incident to dispatched."
          >
            <ActionList actions={incident.actions} onDecide={decideAction} onComplete={completeAction} />
          </Card>
        </div>

        <div className="stack">
          <TriageCard status={incident.status} busy={busy === 'status'} onApply={applyStatus} />

          <Card title="Priority" description="Why this report sits where it does.">
            <p className="priority-summary">
              <strong>{incident.priorityScore}</strong> / 100 · {bandLabel(incident.priorityBand)}
            </p>
            <p className="muted">Evidence strength {confidencePercent(incident.confidence)}</p>
            <FactorList factors={incident.priorityFactors} />
          </Card>

          <AuditTrail entries={audit} />
        </div>
      </div>
    </div>
  );
}
