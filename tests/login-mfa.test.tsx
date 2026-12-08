import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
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
 * The two-step sign-in.
 *
 * A password-valid login with MFA enabled must return a challenge, never a
 * session. These tests drive the real form through that boundary: the second
 * step renders, a rejected code keeps the operator on it with focus on the
 * field, a valid code adopts the session and only then navigates.
 */

beforeAll(installDom);
afterEach(resetDom);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const CHALLENGE = 'challenge-token-abcdefghijklmnop';

interface LoginServerOptions {
  verify?: () => Response;
  login?: () => Response;
}

function loginServer(options: LoginServerOptions = {}): { calls: { url: string; method: string; body: unknown }[] } {
  const calls: { url: string; method: string; body: unknown }[] = [];
  installFetchStub((url, init) => {
    const method = init.method ?? 'GET';
    const rawBody = typeof init.body === 'string' ? init.body : undefined;
    calls.push({ url, method, body: rawBody ? (JSON.parse(rawBody) as unknown) : undefined });

    if (url.endsWith('/api/auth/me')) {
      return json({ error: { message: 'Sign in', code: 'unauthorized' } }, 401);
    }
    if (url.endsWith('/api/auth/login')) {
      return options.login ? options.login() : json({ mfaRequired: true, challengeToken: CHALLENGE });
    }
    if (url.endsWith('/api/auth/mfa/verify')) {
      return options.verify ? options.verify() : json(SESSION_FIXTURE);
    }
    return json({ error: { message: 'unexpected call', code: 'unexpected' } }, 404);
  });
  return { calls };
}

async function mountLogin(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  const { LoginPage } = await import('../client/pages/LoginPage');
  const mounted = await mount(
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
  return mounted;
}

async function signInWithPassword(container: HTMLElement): Promise<void> {
  await typeInto(container.querySelector('#email') as HTMLInputElement, 'coordinator@lifeline.local');
  await typeInto(container.querySelector('#password') as HTMLInputElement, 'bridge-demo-2026');
  await act(async () => {
    buttonByText(container, 'Sign in').click();
    await tick();
    await tick();
  });
}

describe('MFA sign-in step', () => {
  test('a password-valid login shows the challenge instead of signing in', async () => {
    const { calls } = loginServer();
    const { container, unmount } = await mountLogin();

    expect(happy.location.hash).not.toBe('#/incidents');
    await signInWithPassword(container);

    const login = calls.find((call) => call.url.endsWith('/api/auth/login'));
    expect(login?.body).toEqual({ email: 'coordinator@lifeline.local', password: 'bridge-demo-2026' });
    // No session call was made: the challenge is not a session.
    expect(calls.some((call) => call.url.endsWith('/api/auth/mfa/verify'))).toBe(false);
    expect(happy.location.hash).not.toBe('#/incidents');

    const text = container.textContent ?? '';
    expect(text).toContain('Two-factor verification');
    expect(text).toContain('Enter the 6-digit code');
    expect(container.querySelector('#mfa-code')).not.toBeNull();
    expect(container.querySelector('#password')).toBeNull();
    unmount();
  });

  test('a rejected code is announced, focus moves to the code field and the step stays open', async () => {
    loginServer({
      verify: () =>
        json({ error: { message: 'That code is not valid or has expired', code: 'invalid_mfa_code' } }, 401),
    });
    const { container, unmount } = await mountLogin();
    await signInWithPassword(container);

    await typeInto(container.querySelector('#mfa-code') as HTMLInputElement, '000000');
    await act(async () => {
      buttonByText(container, 'Verify and sign in').click();
      await tick();
      await tick();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Verification failed');
    expect(text).toContain('That code is not valid or has expired');
    expect(text).toContain('Two-factor verification');
    // A keyboard user is returned to the field that needs fixing.
    expect(happy.document.activeElement?.id).toBe('mfa-code');
    expect(happy.location.hash).not.toBe('#/incidents');
    unmount();
  });

  test('a valid code submits the challenge and navigates to the queue', async () => {
    const { calls } = loginServer();
    const { container, unmount } = await mountLogin();
    await signInWithPassword(container);

    await typeInto(container.querySelector('#mfa-code') as HTMLInputElement, '123456');
    await act(async () => {
      buttonByText(container, 'Verify and sign in').click();
      await tick();
      await tick();
    });

    const verify = calls.find((call) => call.url.endsWith('/api/auth/mfa/verify'));
    expect(verify?.method).toBe('POST');
    expect(verify?.body).toEqual({ challengeToken: CHALLENGE, code: '123456' });
    expect(happy.location.hash).toBe('#/incidents');
    expect(container.textContent).not.toContain('Verification failed');
    unmount();
  });

  test('Start over returns to the password form and clears the failure', async () => {
    loginServer({
      verify: () => json({ error: { message: 'That code is not valid', code: 'invalid_mfa_code' } }, 401),
    });
    const { container, unmount } = await mountLogin();
    await signInWithPassword(container);

    await typeInto(container.querySelector('#mfa-code') as HTMLInputElement, '000000');
    await act(async () => {
      buttonByText(container, 'Verify and sign in').click();
      await tick();
      await tick();
    });
    expect(container.textContent).toContain('Verification failed');

    await act(async () => {
      buttonByText(container, 'Start over').click();
      await tick();
      await tick();
    });

    expect(container.textContent).toContain('Operator sign in');
    expect(container.textContent).not.toContain('Verification failed');
    expect(container.querySelector('#mfa-code')).toBeNull();
    expect(container.querySelector('#password')).not.toBeNull();
    unmount();
  });

  test('a rejected password is announced and focus moves to the field to correct', async () => {
    loginServer({
      login: () =>
        json(
          {
            error: {
              message: 'Email or password is incorrect',
              code: 'invalid_credentials',
              fields: { password: 'Check your password' },
            },
          },
          401,
        ),
    });
    const { container, unmount } = await mountLogin();
    await signInWithPassword(container);

    const text = container.textContent ?? '';
    expect(text).toContain('Sign in failed');
    expect(text).toContain('Email or password is incorrect');
    expect(happy.document.activeElement?.id).toBe('password');
    // The message is associated with the invalid control, not only displayed.
    expect(container.querySelector('#password')?.getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('#password-error')?.textContent).toBe('Check your password');
    unmount();
  });
});
