import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { MfaStatus, ResponderRecord } from '../src/shared/schemas';
import { AuthProvider } from '../client/lib/useAuth';
import {
  axeScan,
  buttonByText,
  describeViolations,
  happy,
  installDom,
  installFetchStub,
  mount,
  resetDom,
  SESSION_FIXTURE,
  tick,
} from './support';

/**
 * Axe scans of the pages added in the deployment-readiness pass.
 *
 * The existing `a11y.test.tsx` scans components; this suite mounts the real
 * pages (with data, an error alert and the coordinator form) and scans the
 * rendered document. Every rule in the WCAG 2.0/2.1/2.2 A/AA tag set plus the
 * best-practice set must pass at any impact level.
 *
 * What this cannot establish: happy-dom has no layout engine, so colour
 * contrast, target size and reflow are reported as incomplete rather than
 * evaluated; `e2e/accessibility.e2e.ts` covers contrast/reflow in Chromium at
 * three viewports. Neither replaces a manual NVDA/VoiceOver walkthrough.
 */

beforeAll(installDom);
afterEach(resetDom);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function assertClean(label: string): Promise<void> {
  const results = await axeScan(happy.document.body);
  const summary = describeViolations(results);
  if (summary) throw new Error(`Accessibility violations on ${label}:\n${summary}`);
  expect(results.violations).toHaveLength(0);
}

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
    availability: 'available',
    availabilitySource: 'Ward office phone call, 2026-06-02',
    notes: '',
    createdAt: '2026-06-01T09:00:00.000Z',
    updatedAt: '2026-06-02T09:00:00.000Z',
    ...overrides,
  };
}

const status = (overrides: Partial<MfaStatus> = {}): MfaStatus => ({
  available: true,
  enabled: false,
  pending: false,
  recoveryCodesRemaining: 0,
  ...overrides,
});

describe('accessibility of the directory and account pages', () => {
  test('responder directory with verified and sample rows and the coordinator form', async () => {
    installFetchStub((url) => {
      if (url.endsWith('/api/auth/me')) return json({ user: SESSION_FIXTURE.user, csrfToken: 'csrf-1' });
      return json({
        items: [
          responder(),
          responder({
            id: 'sample-1',
            name: 'Sample: Riverside Ambulance',
            verificationStatus: 'sample',
            verificationSourceUrl: null,
            verifiedAt: null,
            contactPhone: null,
            availability: 'unknown',
            availabilitySource: null,
          }),
        ],
      });
    });

    const { DirectoryPage } = await import('../client/pages/DirectoryPage');
    const { unmount } = await mount(
      <AuthProvider>
        <main>
          <DirectoryPage />
        </main>
      </AuthProvider>,
    );
    await act(async () => {
      await tick();
      await tick();
    });

    expect(happy.document.body.textContent).toContain('Adyar Ward Relief Team');
    expect(happy.document.body.textContent).toContain('Add a responder');
    await assertClean('directory page');
    unmount();
  });

  test('directory load failure, where the alert and retry button replace the list', async () => {
    installFetchStub((url) => {
      if (url.endsWith('/api/auth/me')) return json({ user: SESSION_FIXTURE.user, csrfToken: 'csrf-1' });
      return json({ error: { message: 'Directory unavailable', code: 'db_down' } }, 503);
    });

    const { DirectoryPage } = await import('../client/pages/DirectoryPage');
    const { unmount } = await mount(
      <AuthProvider>
        <main>
          <DirectoryPage />
        </main>
      </AuthProvider>,
    );
    await act(async () => {
      await tick();
      await tick();
    });

    expect(happy.document.body.textContent).toContain('Directory unavailable');
    await assertClean('directory error state');
    unmount();
  });

  test('account page in the confirm-enrolment state, with the setup key and code field', async () => {
    let state = status();
    installFetchStub((url) => {
      if (url.endsWith('/auth/mfa') && (url.includes('/api/') || !url.includes('/enroll'))) return json(state);
      return json({ secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/LifeLine:coordinator?secret=X' });
    });

    const { AccountPage } = await import('../client/pages/AccountPage');
    const { container, unmount } = await mount(
      <main>
        <AccountPage />
      </main>,
    );
    await act(async () => {
      await tick();
    });

    const { typeInto } = await import('./support');
    await typeInto(container.querySelector('#mfa-password') as HTMLInputElement, 'bridge-demo-2026');
    await act(async () => {
      buttonByText(container, 'Start enrolment').click();
      await tick();
      await tick();
    });

    state = status({ enabled: true, recoveryCodesRemaining: 10 });
    expect(happy.document.body.textContent).toContain('Confirm enrolment');
    await assertClean('account enrolment');
    unmount();
  });

  test('account page with two-factor enabled and a failure notice', async () => {
    installFetchStub((url) => {
      if (url.endsWith('/auth/mfa') && !url.includes('/disable'))
        return json(status({ enabled: true, recoveryCodesRemaining: 3 }));
      return json({ error: { message: 'That code is not valid', code: 'invalid_code' } }, 401);
    });

    const { AccountPage } = await import('../client/pages/AccountPage');
    const { container, unmount } = await mount(
      <main>
        <AccountPage />
      </main>,
    );
    await act(async () => {
      await tick();
    });

    const { typeInto } = await import('./support');
    await typeInto(container.querySelector('#mfa-disable-password') as HTMLInputElement, 'bridge-demo-2026');
    await typeInto(container.querySelector('#mfa-disable-code') as HTMLInputElement, '000000');
    await act(async () => {
      buttonByText(container, 'Remove two-factor authentication').click();
      await tick();
      await tick();
    });

    expect(happy.document.body.textContent).toContain('That code is not valid');
    await assertClean('account enabled with error');
    unmount();
  });

  test('MFA sign-in step with a rejected code', async () => {
    installFetchStub((url) => {
      if (url.endsWith('/api/auth/me')) return json({ error: { message: 'Sign in', code: 'unauthorized' } }, 401);
      if (url.endsWith('/api/auth/login'))
        return json({ mfaRequired: true, challengeToken: 'challenge-token-abcdefghijklmnop' });
      return json({ error: { message: 'That code is not valid', code: 'invalid_mfa_code' } }, 401);
    });

    const { LoginPage } = await import('../client/pages/LoginPage');
    const { container, unmount } = await mount(
      <AuthProvider>
        <main>
          <LoginPage />
        </main>
      </AuthProvider>,
    );
    await act(async () => {
      await tick();
      await tick();
    });

    const { typeInto } = await import('./support');
    await typeInto(container.querySelector('#email') as HTMLInputElement, 'coordinator@lifeline.local');
    await typeInto(container.querySelector('#password') as HTMLInputElement, 'bridge-demo-2026');
    await act(async () => {
      buttonByText(container, 'Sign in').click();
      await tick();
      await tick();
    });
    await typeInto(container.querySelector('#mfa-code') as HTMLInputElement, '000000');
    await act(async () => {
      buttonByText(container, 'Verify and sign in').click();
      await tick();
      await tick();
    });

    expect(happy.document.body.textContent).toContain('Verification failed');
    await assertClean('MFA challenge with error');
    unmount();
  });
});
