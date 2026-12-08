import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type {
  ActionRecord,
  AuditEntry,
  IncidentDetail,
  IncidentPage as IncidentPageResponse,
  IncidentSummary,
  MetricsResponse,
} from '../src/shared/schemas';
import { setCsrfToken } from '../client/lib/api';
import { buttonByText, happy, installDom, installFetchStub, mount, resetDom, tick, typeInto } from './support';

/**
 * Page-level DOM tests: the two data-driven pages are rendered with react-dom
 * against a fetch stub, so these assert what an operator sees (loading, rows,
 * error recovery, approval) rather than the hooks' internals.
 */

beforeAll(installDom);
afterEach(resetDom);

const METRICS: MetricsResponse = {
  openIncidents: 3,
  byBand: { S1: 2, S2: 1, S3: 0, S4: 0 },
  pendingActions: 4,
  verifiedShare: 0.5,
  activeSignals: 7,
  engine: { geminiConfigured: true, weatherEnabled: true },
};

function makeSummary(overrides: Partial<IncidentSummary> = {}): IncidentSummary {
  return {
    id: 'incident-1',
    createdAt: '2026-06-01T08:30:00.000Z',
    updatedAt: '2026-06-01T08:35:00.000Z',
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
    priorityFactors: [
      { label: 'critical severity', points: 45 },
      { label: 'children affected', points: 12 },
    ],
    verificationStatus: 'corroborated',
    confidence: 0.82,
    checks: [{ id: 'completeness', label: 'Report completeness', outcome: 'pass', detail: 'All key facts stated.' }],
    engine: 'gemini',
    engineNote: null,
    sourceType: 'text',
    voiceUsed: false,
    language: 'en',
    redactedText: 'Three children trapped near Adyar bridge.',
    actions: [],
    signalLinks: [],
    photoEvidence: null,
    ...overrides,
  };
}

function makeAction(overrides: Partial<ActionRecord> = {}): ActionRecord {
  return {
    id: 'action-1',
    incidentId: 'incident-1',
    title: 'Dispatch a rescue boat',
    detail: 'Nearest boat crew from the ward office.',
    ownerRole: 'Field operations',
    timeframe: 'Within 15 minutes',
    priorityBand: 'S1',
    status: 'proposed',
    createdAt: '2026-06-01T08:31:00.000Z',
    decidedAt: null,
    decidedBy: null,
    decisionNote: null,
    completedAt: null,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<IncidentDetail> = {}): IncidentDetail {
  return {
    ...makeSummary(),
    rawText: 'Water is rising near the Adyar bridge. My uncle and three kids are stuck on the first floor.',
    actions: [makeAction()],
    signalLinks: [
      {
        signalId: 'signal-1',
        relation: 'corroborates',
        note: 'Same area and hazard window',
        headline: 'River level above warning mark at Adyar gauge',
        kind: 'weather',
        observedAt: '2026-06-01T08:20:00.000Z',
        sourceName: 'Open-Meteo',
      },
      {
        signalId: 'signal-2',
        relation: 'conflicts',
        note: 'Official all-clear issued 20 minutes later',
        headline: 'Ward office reports water receding',
        kind: 'news',
        observedAt: '2026-06-01T08:40:00.000Z',
        sourceName: 'Partner feed',
      },
    ],
    ...overrides,
  };
}

function makeAudit(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: 'audit-1',
    entity: 'incident',
    entityId: 'incident-1',
    event: 'incident.created',
    actor: 'system',
    detail: {},
    createdAt: '2026-06-01T08:30:00.000Z',
    ...overrides,
  };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const pageOf = (items: IncidentSummary[], overrides: Partial<IncidentPageResponse> = {}): IncidentPageResponse => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
  totalPages: 1,
  ...overrides,
});

describe('DashboardPage', () => {
  test('shows a loading state before the queue answers', async () => {
    let releaseQueue: ((response: Response) => void) | null = null;
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) return json(METRICS);
      return new Promise<Response>((resolve) => {
        releaseQueue = resolve;
      });
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);

    expect(container.textContent).toContain('Loading the response queue…');
    expect(container.textContent).not.toContain('Flood water rising');

    await act(async () => {
      releaseQueue?.(json(pageOf([makeSummary()])));
      await tick();
    });

    expect(container.textContent).toContain('Flood water rising near Adyar bridge');
    unmount();
  });

  test('renders the incident rows and the queue summary', async () => {
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) return json(METRICS);
      return json(pageOf([makeSummary()]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Flood water rising near Adyar bridge');
    expect(text).toContain('Adyar, Chennai');
    expect(text).toContain('1 report');
    // Priority score, band and evidence are the facts an operator triages on.
    expect(text).toContain('89');
    expect(text).toContain('S1');
    expect(text).toContain('82%');
    // Summary tiles come from the metrics resource.
    expect(text).toContain('Open incidents');
    expect(text).toContain('Actions awaiting approval');

    const link = container.querySelector('a[href="#/incidents/incident-1"]');
    expect(link).not.toBeNull();
    unmount();
  });

  test('surfaces a queue failure and recovers on retry', async () => {
    let queueCalls = 0;
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) return json(METRICS);
      queueCalls += 1;
      if (queueCalls === 1) return json({ error: { message: 'Queue is offline', code: 'db_down' } }, 503);
      return json(pageOf([makeSummary()]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    expect(container.textContent).toContain('Queue is offline');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    await act(async () => {
      buttonByText(container, 'Try again').click();
      await tick();
      await tick();
    });

    expect(queueCalls).toBe(2);
    expect(container.textContent).toContain('Flood water rising near Adyar bridge');
    unmount();
  });

  test('refetches the queue when Refresh is pressed', async () => {
    let queueCalls = 0;
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) return json(METRICS);
      queueCalls += 1;
      return queueCalls === 1
        ? json(pageOf([makeSummary({ id: 'incident-1', title: 'First report' })]))
        : json(pageOf([makeSummary({ id: 'incident-2', title: 'Second report' })]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });
    expect(container.textContent).toContain('First report');

    await act(async () => {
      buttonByText(container, 'Refresh queue').click();
      await tick();
      await tick();
    });

    expect(queueCalls).toBe(2);
    expect(container.textContent).toContain('Second report');
    expect(container.textContent).not.toContain('First report');
    unmount();
  });

  test('explains an empty queue instead of rendering nothing', async () => {
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) return json(METRICS);
      return json(pageOf([], { total: 0, totalPages: 0 }));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    expect(container.textContent).toContain('Nothing in the queue');
    expect(container.textContent).toContain('No reports match these filters');
    unmount();
  });

  test('sends the filters and pagination the operator chose', async () => {
    const urls: string[] = [];
    installFetchStub((url) => {
      urls.push(url);
      if (url.includes('/api/metrics')) return json(METRICS);
      return json(pageOf([makeSummary()]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    const band = container.querySelector('#filter-band') as HTMLSelectElement;
    await act(async () => {
      band.value = 'S1';
      band.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
      await tick();
    });

    expect(urls.some((url) => url.includes('band=S1'))).toBe(true);
    // Every queue request is scoped by the page size the UI shows.
    expect(urls.some((url) => url.includes('pageSize=20'))).toBe(true);
    unmount();
  });

  test('clear filters drops every query parameter it set', async () => {
    const urls: string[] = [];
    installFetchStub((url) => {
      urls.push(url);
      if (url.includes('/api/metrics')) return json(METRICS);
      return json(pageOf([makeSummary()]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    const band = container.querySelector('#filter-band') as HTMLSelectElement;
    await act(async () => {
      band.value = 'S2';
      band.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Clear filters').click();
      await tick();
      await tick();
    });

    expect((container.querySelector('#filter-band') as HTMLSelectElement).value).toBe('');
    expect(urls[urls.length - 1]).not.toContain('band=');
    unmount();
  });

  test('debounces typed search into one query', async () => {
    const urls: string[] = [];
    installFetchStub((url) => {
      urls.push(url);
      if (url.includes('/api/metrics')) return json(METRICS);
      return json(pageOf([makeSummary()]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    const search = container.querySelector('#filter-search') as HTMLInputElement;
    await typeInto(search, 'Adyar');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
      await tick();
    });

    const searchCalls = urls.filter((url) => url.includes('search=Adyar'));
    expect(searchCalls).toHaveLength(1);
    unmount();
  });

  test('warns that extraction is rule-based when no model key is configured', async () => {
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) {
        return json({ ...METRICS, engine: { geminiConfigured: false, weatherEnabled: true } });
      }
      return json(pageOf([makeSummary()]));
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    expect(container.textContent).toContain('Rule-based extraction is active');
    unmount();
  });

  test('pages forward and back without losing the queue', async () => {
    const pages: string[] = [];
    installFetchStub((url) => {
      if (url.includes('/api/metrics')) return json(METRICS);
      const page = url.includes('page=2') ? 2 : 1;
      pages.push(String(page));
      return json(
        pageOf([makeSummary({ id: `incident-${page}`, title: `Report on page ${page}` })], {
          page,
          total: 2,
          totalPages: 2,
        }),
      );
    });

    const { DashboardPage } = await import('../client/pages/DashboardPage');
    const { container, unmount } = await mount(<DashboardPage />);
    await act(async () => {
      await tick();
    });

    expect(container.textContent).toContain('Report on page 1');
    await act(async () => {
      buttonByText(container, 'Next page').click();
      await tick();
      await tick();
    });
    expect(container.textContent).toContain('Report on page 2');
    expect(container.textContent).toContain('Page 2 of 2');

    await act(async () => {
      buttonByText(container, 'Previous page').click();
      await tick();
      await tick();
    });
    expect(container.textContent).toContain('Report on page 1');
    expect(pages).toEqual(['1', '2', '1']);
    unmount();
  });
});

/** Routes the incident detail page's two parallel reads and its mutations. */
function incidentServer(options: { approveStatus?: number; detail?: IncidentDetail } = {}) {
  let approved = false;
  const calls: { method: string; url: string; body: unknown; csrf: string | null }[] = [];

  installFetchStub((url, init) => {
    const method = init.method ?? 'GET';
    const rawBody = typeof init.body === 'string' ? init.body : undefined;
    calls.push({
      method,
      url,
      body: rawBody ? (JSON.parse(rawBody) as unknown) : undefined,
      csrf: ((init.headers ?? {}) as Record<string, string>)['x-csrf-token'] ?? null,
    });

    if (url.includes('/decision')) {
      if (options.approveStatus && options.approveStatus >= 400) {
        return json({ error: { message: 'Action could not be saved', code: 'conflict' } }, options.approveStatus);
      }
      const body = rawBody
        ? (JSON.parse(rawBody) as { decision: 'approved' | 'blocked'; note?: string })
        : { decision: 'approved' as const };
      approved = body.decision === 'approved';
      const action = makeAction({
        status: approved ? 'approved' : 'blocked',
        decidedBy: 'Coordinator',
        decisionNote: body.note ?? null,
      });
      const detail = options.detail ?? makeDetail();
      // The server answers a mutation with the new incident and audit trail, so
      // the page never has to refetch them.
      return json({
        action,
        incident: { ...detail, status: approved ? 'dispatched' : detail.status, actions: [action] },
        audit: [
          makeAudit({
            id: 'audit-2',
            event: approved ? 'action.approved' : 'action.blocked',
            actor: 'Coordinator',
            detail: { action: 'Dispatch a rescue boat' },
          }),
          makeAudit(),
        ],
      });
    }
    if (url.includes('/audit')) {
      const entries = [makeAudit()];
      if (approved) {
        entries.unshift(
          makeAudit({
            id: 'audit-2',
            event: 'action.approved',
            actor: 'Coordinator',
            detail: { action: 'Dispatch a rescue boat' },
          }),
        );
      }
      return json({ items: entries });
    }
    const detail = options.detail ?? makeDetail();
    return json({
      incident: approved ? { ...detail, status: 'dispatched', actions: [makeAction({ status: 'approved' })] } : detail,
    });
  });

  return { calls };
}

describe('IncidentPage', () => {
  test('shows the incident loading state first', async () => {
    let release: ((response: Response) => void) | null = null;
    installFetchStub((url) => {
      if (url.includes('/audit')) return json({ items: [makeAudit()] });
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });

    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);

    expect(container.textContent).toContain('Loading the incident…');

    await act(async () => {
      release?.(json({ incident: makeDetail() }));
      await tick();
    });

    expect(container.textContent).toContain('Flood water rising near Adyar bridge');
    unmount();
  });

  test('renders the incident, its evidence, proposed action and audit trail', async () => {
    incidentServer();
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Flood water rising near Adyar bridge');
    expect(text).toContain('Three children trapped on the first floor near Adyar bridge.');
    expect(text).toContain('Adyar, Chennai');
    expect(text).toContain('Dispatch a rescue boat');
    expect(text).toContain('Within 15 minutes');
    expect(text).toContain('incident.created');
    expect(text).toContain('Linked signals');
    expect(text).toContain('River level above warning mark at Adyar gauge');
    expect(text).toContain('Ward office reports water receding');
    expect(container.querySelector('#status-select')).not.toBeNull();
    unmount();
  });

  test('explains a photo-only report and an extraction fallback note', async () => {
    incidentServer({
      detail: makeDetail({
        engine: 'heuristic',
        engineNote: 'Gemini was unavailable; the offline extractor parsed this report.',
        sourceType: 'photo',
        rawText: '',
      }),
    });
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Rule-based fallback');
    expect(text).toContain('Gemini was unavailable; the offline extractor parsed this report.');
    expect(text).toContain('Photo-only report');
    unmount();
  });

  test('shows a load failure and retries through the resource hook', async () => {
    let detailCalls = 0;
    installFetchStub((url) => {
      if (url.includes('/audit')) return json({ items: [] });
      detailCalls += 1;
      if (detailCalls === 1) return json({ error: { message: 'Incident not found', code: 'not_found' } }, 404);
      return json({ incident: makeDetail() });
    });

    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    expect(container.textContent).toContain('Incident not found');

    await act(async () => {
      buttonByText(container, 'Try again').click();
      await tick();
      await tick();
    });

    expect(detailCalls).toBe(2);
    expect(container.textContent).toContain('Flood water rising near Adyar bridge');
    unmount();
  });

  test('approving an action posts the decision with CSRF and refreshes the incident', async () => {
    setCsrfToken('csrf-test-token');
    const server = incidentServer();
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Approve action').click();
      await tick();
      await tick();
    });

    const decision = server.calls.find((call) => call.url.includes('/decision'));
    expect(decision?.method).toBe('POST');
    expect(decision?.body).toEqual({ decision: 'approved', note: '' });
    expect(decision?.csrf).toBe('csrf-test-token');

    const text = container.textContent ?? '';
    expect(text).toContain('Action approved.');
    expect(text).toContain('action.approved');
    // The mutation response carried the new state: no audit refetch followed.
    expect(server.calls.filter((call) => call.url.includes('/audit')).length).toBe(1);
    // The updated incident no longer offers approval for the decided action.
    expect(container.textContent).not.toContain('Approve action');
    unmount();
  });

  test('blocking an action sends the written reason and reports it', async () => {
    setCsrfToken('csrf-test-token');
    const server = incidentServer();
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Block…').click();
      await tick();
    });

    const note = container.querySelector('#block-note-action-1') as HTMLTextAreaElement;
    expect(note).not.toBeNull();
    await typeInto(note, 'Crew already on scene, no boat available');

    await act(async () => {
      buttonByText(container, 'Confirm block').click();
      await tick();
      await tick();
    });

    const decision = server.calls.find((call) => call.url.includes('/decision'));
    expect(decision?.body).toEqual({
      decision: 'blocked',
      note: 'Crew already on scene, no boat available',
    });
    expect(container.textContent).toContain('Action blocked.');
    unmount();
  });

  test('a slow decision shows a busy control and ignores a second click', async () => {
    setCsrfToken('csrf-test-token');
    let release: ((response: Response) => void) | null = null;
    let decisionCalls = 0;
    installFetchStub((url, init) => {
      if ((init.method ?? 'GET') === 'POST' && url.includes('/decision')) {
        decisionCalls += 1;
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      if (url.includes('/audit')) return json({ items: [makeAudit()] });
      return json({ incident: makeDetail() });
    });

    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    await act(async () => {
      const approve = buttonByText(container, 'Approve action');
      approve.click();
      approve.click();
      await tick();
    });

    // Duplicate-submission prevention is in the mutation hook: the second click
    // in the same tick must not reach the server.
    expect(decisionCalls).toBe(1);
    const busy = buttonByText(container, 'Approve action');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    // The control stays focusable during the request so keyboard focus is not
    // dropped to <body>; activation is suppressed instead of disabling it.
    expect(busy.disabled).toBe(false);

    await act(async () => {
      release?.(
        json({
          action: makeAction({ status: 'approved' }),
          incident: makeDetail(),
          audit: [makeAudit()],
        }),
      );
      await tick();
      await tick();
    });

    expect(container.textContent).toContain('Action approved.');
    unmount();
  });

  test('a rejected decision is announced and the action stays actionable', async () => {
    setCsrfToken('csrf-test-token');
    incidentServer({ approveStatus: 409 });
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Approve action').click();
      await tick();
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('That did not work');
    expect(text).toContain('Action could not be saved');
    // Nothing was refreshed away: the operator can try again.
    expect(container.textContent).toContain('Approve action');
    unmount();
  });

  test('updating the status confirms a closing status and sends the PATCH', async () => {
    setCsrfToken('csrf-test-token');
    const server = incidentServer();
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    const select = container.querySelector('#status-select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'resolved';
      select.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
    });

    // Closing an incident asks first; the confirmation is part of the contract.
    expect(container.textContent).toContain('Confirm status change');

    await act(async () => {
      buttonByText(container, 'Confirm resolved').click();
      await tick();
      await tick();
    });

    const patch = server.calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ status: 'resolved' });
    expect(container.textContent).toContain('Status updated to Resolved.');
    unmount();
  });

  test('re-verifying asks the server to re-run the evidence checks', async () => {
    setCsrfToken('csrf-test-token');
    const server = incidentServer();
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Re-verify with live signals').click();
      await tick();
      await tick();
    });

    expect(server.calls.some((call) => call.url.includes('/reanalyse') && call.method === 'POST')).toBe(true);
    expect(container.textContent).toContain('Verification re-run with the latest signals and live weather.');
    unmount();
  });

  test('operator verification posts the note and clears it on success', async () => {
    setCsrfToken('csrf-test-token');
    const server = incidentServer();
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    const note = container.querySelector('#verify-note') as HTMLInputElement;
    await typeInto(note, 'Called the ward officer');

    await act(async () => {
      buttonByText(container, 'Mark operator verified').click();
      await tick();
      await tick();
    });

    const verify = server.calls.find((call) => call.url.includes('/verify'));
    expect(verify?.body).toEqual({ verified: true, note: 'Called the ward officer' });
    expect(container.textContent).toContain('Marked as operator verified.');
    expect((container.querySelector('#verify-note') as HTMLInputElement).value).toBe('');
    unmount();
  });

  test('an approved action can be completed from the same page', async () => {
    setCsrfToken('csrf-test-token');
    const server = incidentServer({
      detail: makeDetail({ actions: [makeAction({ status: 'approved', decidedBy: 'Coordinator' })] }),
    });
    const { IncidentPage } = await import('../client/pages/IncidentPage');
    const { container, unmount } = await mount(<IncidentPage id="incident-1" />);
    await act(async () => {
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Mark completed').click();
      await tick();
      await tick();
    });

    expect(server.calls.some((call) => call.url.includes('/complete') && call.method === 'POST')).toBe(true);
    expect(container.textContent).toContain('Action marked completed.');
    unmount();
  });
});
