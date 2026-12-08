import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { ResponderRecord } from '../src/shared/schemas';
import { AuthProvider } from '../client/lib/useAuth';
import {
  buttonByText,
  happy,
  installDom,
  installFetchStub,
  mount,
  resetDom,
  SESSION_FIXTURE,
  tick,
  typeInto,
} from './support';

/**
 * Responder directory DOM tests.
 *
 * These render the real page through the real AuthProvider against a fetch
 * stub, so they exercise the loading/empty/error states, the filter contract,
 * the coordinator-only form and its server-side field errors — not the
 * component's internals.
 */

beforeAll(installDom);
afterEach(resetDom);

function responder(overrides: Partial<ResponderRecord> = {}): ResponderRecord {
  return {
    id: 'responder-1',
    name: 'Adyar Ward Relief Team',
    organization: 'Chennai Municipal Corporation',
    category: 'shelter',
    region: 'Tamil Nadu',
    locality: 'Adyar',
    contactPhone: '+91 44 2345 6789',
    contactEmail: null,
    capabilities: ['shelter', 'drinking water'],
    verificationStatus: 'verified',
    verificationSourceUrl: 'https://chennaicorporation.gov.in/relief/adyar',
    verifiedAt: '2026-06-01T09:00:00.000Z',
    verifiedBy: 'Coordinator',
    availability: 'unknown',
    availabilitySource: null,
    notes: '',
    createdAt: '2026-06-01T09:00:00.000Z',
    updatedAt: '2026-06-02T09:00:00.000Z',
    ...overrides,
  };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function directoryServer(
  options: {
    role?: 'coordinator' | 'operator';
    items?: ResponderRecord[];
    failFirst?: boolean;
    createFailure?: { message: string; fields?: Record<string, string>; status?: number };
  } = {},
): Call[] {
  const calls: Call[] = [];
  let failed = false;
  let items = options.items ?? [responder()];

  installFetchStub((url, init) => {
    const method = init.method ?? 'GET';
    const rawBody = typeof init.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body: rawBody ? (JSON.parse(rawBody) as unknown) : undefined });

    if (url.endsWith('/api/auth/me')) {
      return json({
        user: { ...SESSION_FIXTURE.user, role: options.role ?? 'coordinator' },
        csrfToken: 'csrf-1',
      });
    }
    if (method === 'POST' && url.endsWith('/api/responders')) {
      if (options.createFailure) {
        return json(
          {
            error: {
              message: options.createFailure.message,
              code: 'validation_error',
              fields: options.createFailure.fields ?? {},
            },
          },
          options.createFailure.status ?? 422,
        );
      }
      const created = responder({ id: 'responder-created', name: 'New Team' });
      items = [...items, created];
      return json({ responder: created }, 201);
    }
    if (options.failFirst && !failed) {
      failed = true;
      return json({ error: { message: 'Directory unavailable', code: 'db_down' } }, 503);
    }
    return json({ items });
  });
  return calls;
}

async function flush(): Promise<void> {
  await act(async () => {
    await tick();
    await tick();
  });
}

async function mountDirectory(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  const { DirectoryPage } = await import('../client/pages/DirectoryPage');
  const mounted = await mount(
    <AuthProvider>
      <main>
        <DirectoryPage />
      </main>
    </AuthProvider>,
  );
  await flush();
  return mounted;
}

describe('DirectoryPage', () => {
  test('shows a loading state, then the rows with their verification and unknown availability', async () => {
    let release: ((response: Response) => void) | null = null;
    installFetchStub((url) => {
      if (url.endsWith('/api/auth/me')) return json({ user: SESSION_FIXTURE.user, csrfToken: 'csrf-1' });
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });

    const { DirectoryPage } = await import('../client/pages/DirectoryPage');
    const { container, unmount } = await mount(
      <AuthProvider>
        <main>
          <DirectoryPage />
        </main>
      </AuthProvider>,
    );

    expect(container.textContent).toContain('Loading the directory…');

    await act(async () => {
      release?.(json({ items: [responder()] }));
      await tick();
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Adyar Ward Relief Team');
    expect(text).toContain('Chennai Municipal Corporation');
    expect(text).toContain('Shelter');
    expect(text).toContain('+91 44 2345 6789');
    // Availability is never guessed: no source means "unknown", never "available".
    expect(text).toContain('Unknown — no trustworthy source');
    expect(text).toContain('Capabilities: shelter, drinking water');
    expect(text).toContain('1 responder');

    const source = container.querySelector('a[href="https://chennaicorporation.gov.in/relief/adyar"]');
    expect(source?.textContent).toBe('Source');
    expect(source?.getAttribute('rel')).toBe('noreferrer noopener');
    unmount();
  });

  test('labels sample rows and warns that their contact details are training data', async () => {
    directoryServer({
      items: [
        responder({
          id: 'sample-1',
          name: 'Sample: Riverside Ambulance',
          verificationStatus: 'sample',
          verificationSourceUrl: null,
          verifiedAt: null,
          contactPhone: null,
        }),
      ],
    });
    const { container, unmount } = await mountDirectory();

    const text = container.textContent ?? '';
    expect(text).toContain('Sample / training');
    expect(text).toContain('Sample records are present');
    expect(text).toContain('do not call the details');
    expect(text).toContain('No public contact recorded');
    expect(text).toContain('No source recorded');
    unmount();
  });

  test('explains an empty result instead of rendering nothing', async () => {
    directoryServer({ items: [] });
    const { container, unmount } = await mountDirectory();

    expect(container.textContent).toContain('No responders match');
    expect(container.textContent).toContain('ask a coordinator to add a verified entry');
    expect(container.querySelector('.directory-list')).toBeNull();
    unmount();
  });

  test('surfaces a load failure and recovers when the operator retries', async () => {
    directoryServer({ failFirst: true });
    const { container, unmount } = await mountDirectory();

    expect(container.textContent).toContain('Something went wrong.');
    expect(container.textContent).toContain('Directory unavailable');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    await act(async () => {
      buttonByText(container, 'Try again').click();
      await tick();
      await tick();
    });

    expect(container.textContent).toContain('Adyar Ward Relief Team');
    expect(container.textContent).not.toContain('Directory unavailable');
    unmount();
  });

  test('sends the filters the operator chose, including the submit path', async () => {
    const calls = directoryServer({ items: [responder()] });
    const { container, unmount } = await mountDirectory();
    const listCalls = (): Call[] => calls.filter((call) => call.method === 'GET' && call.url.includes('/responders?'));

    const category = container.querySelector('#responder-category') as HTMLSelectElement;
    await act(async () => {
      category.value = 'fire';
      category.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
      await tick();
    });
    expect(listCalls().at(-1)?.url).toContain('category=fire');

    const region = container.querySelector('#responder-region') as HTMLInputElement;
    await typeInto(region, 'Kerala');
    await flush();
    expect(listCalls().at(-1)?.url).toContain('region=Kerala');

    await act(async () => {
      buttonByText(container, 'Apply filters').click();
      await tick();
      await tick();
    });
    // Applying re-reads with the same criteria rather than dropping them.
    expect(listCalls().at(-1)?.url).toContain('category=fire');
    expect(listCalls().at(-1)?.url).toContain('region=Kerala');
    unmount();
  });

  test('a coordinator can add a verified responder, and the form reports what was saved', async () => {
    const calls = directoryServer({ items: [] });
    const { container, unmount } = await mountDirectory();

    expect(container.textContent).toContain('Add a responder');
    await typeInto(container.querySelector('#responder-name') as HTMLInputElement, 'Kochi Rescue Collective');
    await typeInto(container.querySelector('#responder-org') as HTMLInputElement, 'Kochi Rescue');
    await typeInto(container.querySelector('#responder-new-region') as HTMLInputElement, 'Kerala');
    await typeInto(container.querySelector('#responder-phone') as HTMLInputElement, '+91 484 222 3333');
    await typeInto(
      container.querySelector('#responder-source') as HTMLInputElement,
      'https://example.gov.in/kochi-rescue',
    );

    const verified = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      verified.click();
      await tick();
    });

    await act(async () => {
      buttonByText(container, 'Add responder').click();
      await tick();
      await tick();
    });

    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toMatchObject({
      name: 'Kochi Rescue Collective',
      organization: 'Kochi Rescue',
      category: 'shelter',
      region: 'Kerala',
      contactPhone: '+91 484 222 3333',
      verificationSourceUrl: 'https://example.gov.in/kochi-rescue',
      verificationStatus: 'verified',
    });
    // The fields are cleared after a successful save and the list is refetched.
    expect((container.querySelector('#responder-name') as HTMLInputElement).value).toBe('');
    expect(calls.filter((call) => call.method === 'GET' && call.url.includes('/responders?')).length).toBe(2);
    expect(container.textContent).toContain('New Team');
    unmount();
  });

  test('a rejected entry keeps the input and shows the server field error', async () => {
    directoryServer({
      items: [],
      createFailure: {
        message: 'A verified responder needs a source URL',
        fields: { verificationSourceUrl: 'A verified responder needs a source URL' },
      },
    });
    const { container, unmount } = await mountDirectory();

    await typeInto(container.querySelector('#responder-name') as HTMLInputElement, 'Unverified Team');
    await typeInto(container.querySelector('#responder-org') as HTMLInputElement, 'Some Organisation');
    await typeInto(container.querySelector('#responder-new-region') as HTMLInputElement, 'Kerala');

    await act(async () => {
      buttonByText(container, 'Add responder').click();
      await tick();
      await tick();
    });

    expect(container.textContent).toContain('Not saved');
    expect(container.textContent).toContain('A verified responder needs a source URL');
    const source = container.querySelector('#responder-source') as HTMLInputElement;
    expect(source.getAttribute('aria-invalid')).toBe('true');
    expect(source.getAttribute('aria-describedby')).toContain('responder-source-error');
    // The typed values survive so the operator can correct the entry.
    expect((container.querySelector('#responder-name') as HTMLInputElement).value).toBe('Unverified Team');
    unmount();
  });

  test('is read-only for an operator: the administration form is not rendered', async () => {
    directoryServer({ role: 'operator', items: [responder()] });
    const { container, unmount } = await mountDirectory();

    expect(container.textContent).toContain('Adyar Ward Relief Team');
    expect(container.textContent).not.toContain('Add a responder');
    unmount();
  });
});
