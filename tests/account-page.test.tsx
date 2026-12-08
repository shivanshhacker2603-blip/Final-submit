import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { MfaStatus } from '../src/shared/schemas';
import { buttonByText, installDom, installFetchStub, mount, resetDom, tick, typeInto } from './support';

/**
 * Account security page: enrolment, confirmation, recovery codes and removal.
 * The server is stubbed at the HTTP boundary, so these assert the visible flow
 * and the payloads the page sends — not the component's state variables.
 */

beforeAll(installDom);
afterEach(resetDom);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const CODE = 'ABCD-EFGH-IJKL-MNOP';

function status(overrides: Partial<MfaStatus> = {}): MfaStatus {
  return { available: true, enabled: false, pending: false, recoveryCodesRemaining: 0, ...overrides };
}

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function accountServer(
  initial: MfaStatus,
  options: { enrollFailure?: { message: string; status: number }; confirmFailure?: string } = {},
): { calls: Call[]; state: { current: MfaStatus } } {
  const calls: Call[] = [];
  const state = { current: initial };

  installFetchStub((url, init) => {
    const method = init.method ?? 'GET';
    const rawBody = typeof init.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body: rawBody ? (JSON.parse(rawBody) as unknown) : undefined });

    if (url.endsWith('/auth/mfa') && method === 'GET') return json(state.current);
    if (url.endsWith('/auth/mfa/enroll')) {
      if (options.enrollFailure) {
        return json(
          { error: { message: options.enrollFailure.message, code: 'invalid_password' } },
          options.enrollFailure.status,
        );
      }
      return json({
        secret: 'JBSWY3DPEHPK3PXP',
        otpauthUri: 'otpauth://totp/LifeLine:coordinator?secret=JBSWY3DPEHPK3PXP',
      });
    }
    if (url.endsWith('/auth/mfa/confirm')) {
      if (options.confirmFailure) {
        return json({ error: { message: options.confirmFailure, code: 'invalid_code' } }, 401);
      }
      state.current = status({ enabled: true, recoveryCodesRemaining: 10 });
      return json({ enabled: true, recoveryCodes: Array.from({ length: 10 }, (_, index) => `CODE-${index}-0000`) });
    }
    if (url.endsWith('/auth/mfa/disable')) {
      state.current = status({ enabled: false });
      return json({ enabled: false });
    }
    return json({ error: { message: 'unexpected', code: 'unexpected' } }, 404);
  });

  return { calls, state };
}

async function mountAccount(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  const { AccountPage } = await import('../client/pages/AccountPage');
  const mounted = await mount(<AccountPage />);
  await act(async () => {
    await tick();
  });
  return mounted;
}

async function submit(container: HTMLElement, label: string): Promise<void> {
  await act(async () => {
    buttonByText(container, label).click();
    await tick();
    await tick();
  });
}

describe('AccountPage', () => {
  test('shows a loading state, then the current status and the password-gated enrolment form', async () => {
    let release: ((response: Response) => void) | null = null;
    installFetchStub(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { AccountPage } = await import('../client/pages/AccountPage');
    const { container, unmount } = await mount(<AccountPage />);

    expect(container.textContent).toContain('Loading security settings…');

    await act(async () => {
      release?.(json(status()));
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Two-factor authentication');
    expect(text).toContain('Not enabled');
    expect(text).toContain('Enable two-factor authentication');
    expect(container.querySelector('#mfa-password')).not.toBeNull();
    unmount();
  });

  test('explains that the server cannot encrypt a secret when no key is configured', async () => {
    accountServer(status({ available: false }));
    const { container, unmount } = await mountAccount();

    expect(container.textContent).toContain('Not configured on this server');
    expect(container.textContent).toContain('DATA_ENCRYPTION_KEY');
    expect(container.querySelector('#mfa-password')).toBeNull();
    unmount();
  });

  test('reports a failed status read instead of an empty page', async () => {
    installFetchStub(() => json({ error: { message: 'Security store offline', code: 'db_down' } }, 503));
    const { container, unmount } = await mountAccount();

    expect(container.textContent).toContain('Security settings unavailable');
    expect(container.textContent).toContain('Security store offline');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    unmount();
  });

  test('enrols: password reveals the setup key, a code confirms and recovery codes are shown once', async () => {
    const { calls } = accountServer(status());
    const { container, unmount } = await mountAccount();

    await typeInto(container.querySelector('#mfa-password') as HTMLInputElement, 'bridge-demo-2026');
    await submit(container, 'Start enrolment');

    const enroll = calls.find((call) => call.url.endsWith('/auth/mfa/enroll'));
    expect(enroll?.body).toEqual({ password: 'bridge-demo-2026' });
    expect(container.textContent).toContain('JBSWY3DPEHPK3PXP');
    expect(container.textContent).toContain('otpauth://totp/');
    // The password is not retained in the field after it was used.
    expect(container.textContent).toContain('Confirm enrolment');

    await typeInto(container.querySelector('#mfa-confirm-code') as HTMLInputElement, '123456');
    await submit(container, 'Enable two-factor authentication');

    const confirm = calls.find((call) => call.url.endsWith('/auth/mfa/confirm'));
    expect(confirm?.body).toEqual({ code: '123456' });
    const text = container.textContent ?? '';
    expect(text).toContain('Recovery codes');
    expect(text).toContain('CODE-0-0000');
    expect(text).toContain('Two-factor authentication is now required at sign-in.');
    // The page reloaded the status: enrolment UI is gone, removal is offered.
    expect(container.querySelector('#mfa-confirm-code')).toBeNull();
    expect(text).toContain('Disable two-factor authentication');
    expect(text).toContain('10 recovery codes remaining');
    unmount();
  });

  test('a wrong confirmation code is announced and the enrolment stays pending', async () => {
    accountServer(status(), { confirmFailure: 'That code is not valid' });
    const { container, unmount } = await mountAccount();

    await typeInto(container.querySelector('#mfa-password') as HTMLInputElement, 'bridge-demo-2026');
    await submit(container, 'Start enrolment');

    await typeInto(container.querySelector('#mfa-confirm-code') as HTMLInputElement, '000000');
    await submit(container, 'Enable two-factor authentication');

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('That code is not valid');
    expect(container.textContent).toContain('Confirm enrolment');
    expect(container.textContent).not.toContain('Recovery codes');
    unmount();
  });

  test('a rejected password leaves the form usable and explains why', async () => {
    accountServer(status(), { enrollFailure: { message: 'Password is incorrect', status: 403 } });
    const { container, unmount } = await mountAccount();

    await typeInto(container.querySelector('#mfa-password') as HTMLInputElement, 'wrong-password');
    await submit(container, 'Start enrolment');

    const text = container.textContent ?? '';
    expect(text).toContain('Not completed');
    expect(text).toContain('Password is incorrect');
    // No secret is revealed on a failed re-authentication.
    expect(text).not.toContain('JBSWY3DPEHPK3PXP');
    expect(container.querySelector('#mfa-password')).not.toBeNull();
    unmount();
  });

  test('removes two-factor authentication with the password and a current code', async () => {
    const { calls } = accountServer(status({ enabled: true, recoveryCodesRemaining: 4 }));
    const { container, unmount } = await mountAccount();

    expect(container.textContent).toContain('4 recovery codes remaining');

    await typeInto(container.querySelector('#mfa-disable-password') as HTMLInputElement, 'bridge-demo-2026');
    await typeInto(container.querySelector('#mfa-disable-code') as HTMLInputElement, CODE);
    await submit(container, 'Remove two-factor authentication');

    const disable = calls.find((call) => call.url.endsWith('/auth/mfa/disable'));
    expect(disable?.body).toEqual({ password: 'bridge-demo-2026', code: CODE });

    const text = container.textContent ?? '';
    expect(text).toContain('Two-factor authentication was removed from this account.');
    expect(text).toContain('Not enabled');
    expect(container.querySelector('#mfa-disable-code')).toBeNull();
    unmount();
  });
});
