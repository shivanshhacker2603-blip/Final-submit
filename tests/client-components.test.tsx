import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act, type ReactElement } from 'react';
import { AuthProvider } from '../client/lib/useAuth';
import { ErrorBoundary } from '../client/components/ErrorBoundary';
import { ActionList } from '../client/components/ActionList';
import { SignalForm, toSignalInput } from '../client/components/SignalForm';
import { IntakePage } from '../client/pages/IntakePage';
import { LoginPage } from '../client/pages/LoginPage';
import type { ActionRecord } from '../src/shared/schemas';
import {
  buttonByText,
  happy,
  installDom,
  installFetchStub,
  mount,
  resetDom,
  SESSION_FIXTURE,
  submitForm,
  tick,
  typeInto,
} from './support';

/**
 * Components that perform mutations. Rendered with react-dom into happy-dom, so
 * the assertions cover what a user gets (a disabled button, an announced error,
 * a request body) rather than the component's internals.
 */

beforeAll(installDom);
afterEach(resetDom);

const PROPOSED_ACTION: ActionRecord = {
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
};

describe('ActionList', () => {
  test('approving a proposed action reports the decision without a note', async () => {
    const decisions: { id: string; decision: string; note: string }[] = [];
    const { container, unmount } = await mount(
      <ActionList
        actions={[PROPOSED_ACTION]}
        onDecide={(id, decision, note) => {
          decisions.push({ id, decision, note });
          return Promise.resolve();
        }}
        onComplete={() => Promise.resolve()}
      />,
    );

    await act(async () => {
      buttonByText(container, 'Approve action').click();
      await tick();
    });

    expect(decisions).toEqual([{ id: 'action-1', decision: 'approved', note: '' }]);
    unmount();
  });

  test('blocking requires a written reason that reaches the caller', async () => {
    const decisions: { id: string; decision: string; note: string }[] = [];
    const { container, unmount } = await mount(
      <ActionList
        actions={[PROPOSED_ACTION]}
        onDecide={(id, decision, note) => {
          decisions.push({ id, decision, note });
          return Promise.resolve();
        }}
        onComplete={() => Promise.resolve()}
      />,
    );

    await act(async () => {
      buttonByText(container, 'Block…').click();
      await tick();
    });

    const textarea = container.querySelector('textarea');
    expect(textarea).not.toBeNull();
    expect(buttonByText(container, 'Confirm block').disabled).toBe(true);

    await typeInto(textarea!, 'Boat already dispatched by another team');
    expect(buttonByText(container, 'Confirm block').disabled).toBe(false);

    await act(async () => {
      buttonByText(container, 'Confirm block').click();
      await tick();
    });

    expect(decisions).toEqual([
      { id: 'action-1', decision: 'blocked', note: 'Boat already dispatched by another team' },
    ]);
    unmount();
  });

  test('a rejected decision is announced and the form stays open', async () => {
    const { container, unmount } = await mount(
      <ActionList
        actions={[PROPOSED_ACTION]}
        onDecide={() => Promise.reject(new Error('Incident was already resolved'))}
        onComplete={() => Promise.resolve()}
      />,
    );

    await act(async () => {
      buttonByText(container, 'Approve action').click();
      await tick();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Incident was already resolved');
    expect(buttonByText(container, 'Approve action').disabled).toBe(false);

    unmount();
  });

  test('approved actions can be completed and an empty list explains itself', async () => {
    const completed: string[] = [];
    const { container, unmount } = await mount(
      <ActionList
        actions={[{ ...PROPOSED_ACTION, status: 'approved' }]}
        onDecide={() => Promise.resolve()}
        onComplete={(id) => {
          completed.push(id);
          return Promise.resolve();
        }}
      />,
    );

    await act(async () => {
      buttonByText(container, 'Mark completed').click();
      await tick();
    });
    expect(completed).toEqual(['action-1']);
    unmount();

    const empty = await mount(
      <ActionList actions={[]} onDecide={() => Promise.resolve()} onComplete={() => Promise.resolve()} />,
    );
    expect(empty.container.textContent).toContain('No actions have been proposed');
    empty.unmount();
  });
});

describe('SignalForm', () => {
  test('maps form values onto the API contract, trimming and omitting empty fields', () => {
    const input = toSignalInput({
      kind: 'weather',
      headline: '  Cyclone warning issued  ',
      body: '  Red alert for the coast.  ',
      area: ' Adyar Chennai ',
      category: '',
      severity: 'high',
      observedAt: '2026-06-01T09:00',
      sourceName: ' Regional Meteorological Centre ',
      sourceUrl: '   ',
    });

    expect(input.headline).toBe('Cyclone warning issued');
    expect(input.body).toBe('Red alert for the coast.');
    expect(input.area).toBe('Adyar Chennai');
    expect(input.category).toBeNull();
    expect(input.sourceName).toBe('Regional Meteorological Centre');
    expect(input.sourceUrl).toBeUndefined();
    expect(new Date(input.observedAt).toISOString()).toBe(new Date('2026-06-01T09:00').toISOString());
  });

  test('keeps a supplied source URL and rejects an unusable observation time', () => {
    const input = toSignalInput({
      kind: 'field',
      headline: 'Road blocked by a fallen tree',
      body: '',
      area: 'Adyar',
      category: 'traffic',
      severity: 'moderate',
      observedAt: '2026-06-01T09:00',
      sourceName: 'Ward officer',
      sourceUrl: 'https://example.org/alert',
    });
    expect(input.sourceUrl).toBe('https://example.org/alert');
    expect(input.category).toBe('traffic');

    expect(() =>
      toSignalInput({
        kind: 'field',
        headline: 'Road blocked',
        body: '',
        area: 'Adyar',
        category: '',
        severity: 'low',
        observedAt: 'not-a-date',
        sourceName: 'Ward officer',
        sourceUrl: '',
      }),
    ).toThrow('Choose a valid date and time');
  });

  test('submits through the API, clears the form and asks the page to refresh', async () => {
    const calls = installFetchStub(() => Response.json({ signal: { id: 'signal-1' } }));
    let saved = 0;
    const { container, unmount } = await mount(
      <SignalForm
        onSaved={() => {
          saved += 1;
          return Promise.resolve();
        }}
      />,
    );

    await typeInto(container.querySelector('#signal-headline')!, 'Cyclone warning issued');
    await typeInto(container.querySelector('#signal-area')!, 'Adyar Chennai');
    await typeInto(container.querySelector('#signal-source')!, 'Regional Meteorological Centre');
    await submitForm(container);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/signals');
    expect(calls[0]?.init?.method).toBe('POST');
    const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>;
    expect(body.headline).toBe('Cyclone warning issued');
    expect(body.category).toBeNull();
    expect(body.sourceUrl).toBeUndefined();
    expect(saved).toBe(1);
    expect((container.querySelector('#signal-headline') as HTMLInputElement).value).toBe('');

    unmount();
  });

  test('field errors from the server are shown against the offending input', async () => {
    installFetchStub(
      () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'validation_failed',
              message: 'Some fields need attention',
              fields: { headline: 'Headline must be at least 3 characters' },
            },
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    );
    let saved = 0;
    const { container, unmount } = await mount(
      <SignalForm
        onSaved={() => {
          saved += 1;
          return Promise.resolve();
        }}
      />,
    );

    await typeInto(container.querySelector('#signal-headline')!, 'ab');
    await submitForm(container);

    expect(saved).toBe(0);
    expect(container.textContent).toContain('Some fields need attention');
    expect(container.textContent).toContain('Headline must be at least 3 characters');
    expect(container.querySelector('#signal-headline')?.getAttribute('aria-invalid')).toBe('true');

    unmount();
  });
});

const RECEIPT = {
  id: 'incident-1',
  title: 'Flood water rising near Adyar bridge',
  summary: 'Water is rising near the Adyar bridge and three children are stuck upstairs.',
  category: 'flood',
  severity: 'critical',
  priorityBand: 'S1',
  priorityScore: 89,
  verificationStatus: 'corroborated',
  confidence: 0.82,
  engine: 'heuristic',
  engineNote: null,
  checks: [{ id: 'completeness', label: 'Report completeness', outcome: 'pass', detail: 'All key facts stated.' }],
  peopleAffected: 3,
  locationText: 'Adyar, Chennai',
  actions: [{ title: 'Request water rescue', ownerRole: 'Field operations', timeframe: 'Within 15 minutes' }],
  duplicateSuspected: false,
};

describe('IntakePage', () => {
  test('blocks an empty report, submits the description as text and shows the structured receipt', async () => {
    const calls = installFetchStub(() => Response.json({ receipt: RECEIPT }));
    const { container, unmount } = await mount(<IntakePage signedIn={false} />);

    expect(buttonByText(container, 'Submit report').disabled).toBe(true);
    expect(container.textContent).toContain('not an emergency line');
    // The public form must describe the real retention rule, not claim nothing
    // is stored while a bounded preview is retained server-side.
    expect(container.textContent).not.toContain('Photos are analysed by the configured model and are not stored');
    expect(container.textContent).toContain('a small preview may be kept');

    await typeInto(
      container.querySelector('#report-text')!,
      'Water is rising near the Adyar bridge, three children are stuck upstairs.',
    );
    expect(buttonByText(container, 'Submit report').disabled).toBe(false);

    await act(async () => {
      buttonByText(container, 'Submit report').click();
      await tick();
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/incidents');
    expect(calls[0]?.init?.method).toBe('POST');
    const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>;
    expect(body.sourceType).toBe('text');
    expect(body.voiceUsed).toBe(false);
    expect(body.language).toBe('en');
    expect(body.text).toContain('Adyar bridge');
    expect(body.photo).toBeUndefined();

    // The receipt replaces the form, so the reporter sees what was understood.
    expect(container.querySelector('#report-text')).toBeNull();
    expect(container.textContent).toContain('Flood water rising near Adyar bridge');

    unmount();
  });

  test('surfaces a rejected report without losing what was typed', async () => {
    installFetchStub(
      () =>
        new Response(
          JSON.stringify({ error: { code: 'validation_failed', message: 'That report was too long to process' } }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    );
    const { container, unmount } = await mount(<IntakePage signedIn={false} />);

    const text = 'Water is rising near the Adyar bridge, three children are stuck upstairs.';
    await typeInto(container.querySelector('#report-text')!, text);
    await act(async () => {
      buttonByText(container, 'Submit report').click();
      await tick();
    });

    expect(container.textContent).toContain('That report was too long to process');
    expect((container.querySelector('#report-text') as HTMLTextAreaElement).value).toBe(text);

    unmount();
  });
});

describe('LoginPage', () => {
  test('shows a failed sign-in and keeps the operator on the form', async () => {
    installFetchStub((url) =>
      url.endsWith('/auth/login')
        ? new Response(
            JSON.stringify({
              error: { code: 'unauthorized', message: 'Email or password is incorrect', fields: {} },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          )
        : new Response(JSON.stringify({ error: { message: 'Sign in' } }), { status: 401 }),
    );
    const { container, unmount } = await mount(
      <AuthProvider>
        <LoginPage />
      </AuthProvider>,
    );

    expect(container.textContent).toContain('Operator sign in');

    await typeInto(container.querySelector('#email')!, 'coordinator@lifeline.local');
    await typeInto(container.querySelector('#password')!, 'wrong-password');
    await act(async () => {
      buttonByText(container, 'Sign in').click();
      await tick();
    });

    expect(container.textContent).toContain('Email or password is incorrect');
    expect(happy.location.hash).not.toBe('#/incidents');
    expect(buttonByText(container, 'Sign in').disabled).toBe(false);

    unmount();
  });

  test('a successful sign-in sends the operator to the response queue', async () => {
    installFetchStub((url) =>
      url.endsWith('/auth/login')
        ? Response.json(SESSION_FIXTURE)
        : new Response(JSON.stringify({ error: { message: 'Sign in' } }), { status: 401 }),
    );
    const { container, unmount } = await mount(
      <AuthProvider>
        <LoginPage />
      </AuthProvider>,
    );

    await typeInto(container.querySelector('#email')!, 'coordinator@lifeline.local');
    await typeInto(container.querySelector('#password')!, 'bridge-demo-2026');
    await act(async () => {
      buttonByText(container, 'Sign in').click();
      await tick();
    });

    expect(happy.location.hash).toBe('#/incidents');
    unmount();
  });
});

describe('ErrorBoundary', () => {
  function Boom(): ReactElement {
    throw new Error('cannot read properties of undefined');
  }

  test('a failing render shows a recoverable page instead of a blank console', async () => {
    const logged: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map((value) => String(value)).join(' '));
    };

    try {
      const { container, unmount } = await mount(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      );

      expect(container.textContent).toContain('This page could not be displayed');
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
      expect(container.textContent).toContain('Back to the response queue');
      // The failure is logged as one structured line, without the message text
      // being echoed into the page.
      expect(logged.join(' ')).toContain('ui_render_failed');
      expect(container.textContent).not.toContain('cannot read properties');

      unmount();
    } finally {
      console.error = originalError;
    }
  });

  test('healthy children render untouched', async () => {
    const { container, unmount } = await mount(
      <ErrorBoundary>
        <p>all good</p>
      </ErrorBoundary>,
    );
    expect(container.textContent).toBe('all good');
    unmount();
  });
});

describe('triage confirmation', () => {
  test('choosing a closing status reveals the confirmation and focuses it', async () => {
    const { TriageCard } = await import('../client/components/TriageCard');
    const applied: string[] = [];
    const { container, unmount } = await mount(
      <TriageCard
        status="dispatched"
        busy={false}
        onApply={(next) => {
          applied.push(next);
          return Promise.resolve();
        }}
      />,
    );

    const select = container.querySelector('#status-select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'resolved';
      // happy-dom's Event is structurally compatible with the DOM Event React listens for.
      select.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
    });

    const confirm = buttonByText(container, 'Confirm resolved');
    // Focus follows the confirmation, so a keyboard user does not tab blindly.
    expect(happy.document.activeElement as unknown as HTMLElement).toBe(confirm as unknown as HTMLElement);

    await act(async () => {
      confirm.click();
      await tick();
    });
    expect(applied).toEqual(['resolved']);

    unmount();
  });

  test('cancelling returns focus to the status control', async () => {
    const { TriageCard } = await import('../client/components/TriageCard');
    const { container, unmount } = await mount(
      <TriageCard status="dispatched" busy={false} onApply={() => Promise.resolve()} />,
    );

    const select = container.querySelector('#status-select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'duplicate';
      select.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Cancel').click();
      await tick();
    });

    expect(container.querySelector('#status-select')).toBe(select);
    expect(happy.document.activeElement as unknown as HTMLElement).toBe(select as unknown as HTMLElement);
    // The confirmation is gone and the control shows the stored status again.
    expect(container.textContent).not.toContain('Confirm status change');

    unmount();
  });
});
