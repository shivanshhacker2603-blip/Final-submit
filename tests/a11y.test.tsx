import { beforeAll, describe, expect, test } from 'bun:test';
import axe from 'axe-core';
import type { AxeResults, RunOptions } from 'axe-core';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { happy, installDom } from './support';

/**
 * Automated accessibility checks. Components are server-rendered into a real
 * DOM and scanned with axe-core; the assertions below fail on any WCAG A/AA
 * violation of serious or critical impact.
 */

beforeAll(installDom);

async function audit(element: ReactElement, label: string): Promise<void> {
  happy.document.body.innerHTML = renderToStaticMarkup(element);

  // happy-dom's DOM types differ from lib.dom; the runtime object is compatible.
  const runAxe = axe.run as unknown as (context: unknown, options: RunOptions) => Promise<AxeResults>;
  const results = await runAxe(happy.document.body, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
  });

  // Every violation counts, not only serious/critical: heading-order and other
  // moderate rules are exactly the ones a manual audit would flag.
  const violations = results.violations;

  if (violations.length > 0) {
    const summary = violations
      .map(
        (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.html).join(' | ')}`,
      )
      .join('\n');
    throw new Error(`Accessibility violations in ${label}:\n${summary}`);
  }

  expect(violations).toHaveLength(0);
}

describe('accessibility (axe-core WCAG 2.2 AA scan)', () => {
  test('login form', async () => {
    const { AuthProvider } = await import('../client/lib/useAuth');
    const { LoginPage } = await import('../client/pages/LoginPage');
    await audit(
      <AuthProvider>
        <main>
          <LoginPage />
        </main>
      </AuthProvider>,
      'login page',
    );
  });

  test('public report intake', async () => {
    const { IntakePage } = await import('../client/pages/IntakePage');
    await audit(
      <main>
        <IntakePage signedIn={false} />
      </main>,
      'intake page',
    );
  });

  test('intake receipt after a report is accepted', async () => {
    const { IntakeReceiptCard } = await import('../client/components/IntakeReceipt');
    await audit(
      <main>
        <IntakeReceiptCard
          receipt={{
            id: 'incident-1',
            title: 'Flood water rising near Adyar bridge',
            summary: 'Three children trapped on the first floor near Adyar bridge.',
            category: 'flood',
            severity: 'critical',
            priorityBand: 'S1',
            priorityScore: 89,
            verificationStatus: 'corroborated',
            confidence: 0.82,
            engine: 'heuristic',
            engineNote: 'Gemini was unavailable, so the offline extractor parsed this report.',
            checks: [
              { id: 'completeness', label: 'Report completeness', outcome: 'pass', detail: 'All key facts stated.' },
              {
                id: 'signal_corroboration',
                label: 'Independent corroboration',
                outcome: 'warn',
                detail: 'One related signal found but it does not confirm this category.',
              },
            ],
            peopleAffected: 3,
            locationText: 'Adyar, Chennai',
            actions: [{ title: 'Request water rescue', ownerRole: 'Field operations', timeframe: 'Within 15 minutes' }],
            duplicateSuspected: true,
            photoRetained: false,
          }}
          signedIn
          onReset={() => undefined}
        />
      </main>,
      'intake receipt',
    );
  });

  test('incident card in the queue', async () => {
    const { IncidentCard } = await import('../client/components/IncidentCard');
    await audit(
      <main>
        <h1>Response queue</h1>
        <ul>
          <IncidentCard
            incident={{
              id: 'incident-1',
              createdAt: '2026-06-01T09:00:00.000Z',
              updatedAt: '2026-06-01T09:00:00.000Z',
              status: 'new',
              category: 'flood',
              severity: 'critical',
              title: 'Flood water rising near Adyar bridge',
              summary: 'Three children trapped on the first floor near Adyar bridge.',
              locationText: 'Adyar, Chennai',
              region: 'Tamil Nadu, India',
              latitude: 13.08,
              longitude: 80.27,
              peopleAffected: 3,
              vulnerableGroups: ['children'],
              needs: ['rescue'],
              hazards: ['rising water'],
              missingInfo: [],
              priorityScore: 89,
              priorityBand: 'S1',
              priorityFactors: [{ label: 'critical severity', points: 45 }],
              verificationStatus: 'corroborated',
              confidence: 0.82,
              checks: [],
              engine: 'gemini',
              engineNote: null,
              sourceType: 'text',
              voiceUsed: false,
              language: 'en',
              redactedText: 'Three children trapped near Adyar bridge.',
              actions: [],
              signalLinks: [],
              photoEvidence: null,
            }}
          />
        </ul>
      </main>,
      'incident card',
    );
  });

  test('action approval controls', async () => {
    const { ActionList } = await import('../client/components/ActionList');
    await audit(
      <main>
        <h1>Incident detail</h1>
        {/* Mirrors the page: the list lives inside a card whose title is the h2. */}
        <h2>Response actions</h2>
        <ActionList
          actions={[
            {
              id: 'action-1',
              incidentId: 'incident-1',
              title: 'Dispatch a rescue boat',
              detail: 'Nearest boat crew from the ward office.',
              ownerRole: 'Field operations',
              timeframe: 'Within 15 minutes',
              priorityBand: 'S1',
              status: 'proposed',
              createdAt: '2026-06-01T09:00:00.000Z',
              decidedAt: null,
              decidedBy: null,
              decisionNote: null,
              completedAt: null,
            },
          ]}
          onDecide={() => Promise.resolve()}
          onComplete={() => Promise.resolve()}
        />
      </main>,
      'action list',
    );
  });

  test('signal entry form', async () => {
    const { SignalForm } = await import('../client/components/SignalForm');
    await audit(
      <main>
        <h1>Add a signal</h1>
        <SignalForm onSaved={() => Promise.resolve()} />
      </main>,
      'signal form',
    );
  });

  test('triage card with status control', async () => {
    const { TriageCard } = await import('../client/components/TriageCard');
    await audit(
      <main>
        <h1>Incident detail</h1>
        <TriageCard status="dispatched" busy={false} onApply={() => Promise.resolve()} />
      </main>,
      'triage card',
    );
  });

  test('verification evidence panel', async () => {
    const { AssessmentPanel } = await import('../client/components/AssessmentPanel');
    await audit(
      <main>
        <h1>Verification</h1>
        <AssessmentPanel
          checks={[
            { id: 'completeness', label: 'Report completeness', outcome: 'pass', detail: 'All key facts stated.' },
            {
              id: 'signal_corroboration',
              label: 'Independent corroboration',
              outcome: 'fail',
              detail: 'An official all-clear contradicts this report.',
            },
          ]}
          confidence={0.42}
          status="conflicting"
          factors={[{ label: 'critical severity', points: 45 }]}
        />
      </main>,
      'assessment panel',
    );
  });
});
