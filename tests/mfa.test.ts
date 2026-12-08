import { describe, expect, test } from 'bun:test';
import { createHarness, FIXED_NOW, json, request, signIn } from './helpers';
import { totpCodeAt } from '../src/server/auth/totp';

describe('TOTP implementation', () => {
  test('matches the RFC 6238 SHA-1 test vector', async () => {
    const { totpCodeForStep } = await import('../src/server/auth/totp');
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
    // RFC vector at T=59 is 94287082; the last six digits are the 6-digit code.
    expect(await totpCodeForStep(secret, 1)).toBe('287082');
  });
});

describe('MFA enrolment and sign-in', () => {
  test('enrolment requires the password and stores only an encrypted secret', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);

    const status = await json<{ available: boolean; enabled: boolean }>(
      await request(harness.context, '/api/auth/mfa', { cookie: session.cookie }),
    );
    expect(status).toMatchObject({ available: true, enabled: false });

    const wrongPassword = await request(harness.context, '/api/auth/mfa/enroll', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { password: 'not-the-password' },
    });
    expect(wrongPassword.status).toBe(401);

    const enrollment = await json<{ secret: string; otpauthUri: string }>(
      await request(harness.context, '/api/auth/mfa/enroll', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { password: 'correct-horse-battery-staple' },
      }),
    );
    expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(enrollment.otpauthUri).toStartWith('otpauth://totp/');

    const stored = await harness.context.db
      .query<{ mfa_secret_enc: string }>('SELECT mfa_secret_enc FROM users LIMIT 1')
      .get();
    expect(stored?.mfa_secret_enc).toStartWith('v1.');
    expect(stored?.mfa_secret_enc).not.toContain(enrollment.secret);

    const code = await totpCodeAt(enrollment.secret, FIXED_NOW.getTime());
    const confirmed = await json<{ enabled: boolean; recoveryCodes: string[] }>(
      await request(harness.context, '/api/auth/mfa/confirm', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { code },
      }),
    );
    expect(confirmed.enabled).toBe(true);
    expect(confirmed.recoveryCodes).toHaveLength(10);

    const audit = await harness.context.db
      .query<{ event: string }>("SELECT event FROM audit_log WHERE entity = 'user'")
      .all();
    expect(audit.map((row) => row.event)).toContain('mfa.enrolled');

    harness.close();
  });

  test('login yields a single-use challenge, rejects wrong codes, and accepts a code once', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);
    const enrollment = await json<{ secret: string }>(
      await request(harness.context, '/api/auth/mfa/enroll', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { password: 'correct-horse-battery-staple' },
      }),
    );
    const code = await totpCodeAt(enrollment.secret, FIXED_NOW.getTime());
    await request(harness.context, '/api/auth/mfa/confirm', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { code },
    });

    const login = await request(harness.context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'coordinator@example.org', password: 'correct-horse-battery-staple' },
    });
    expect(login.status).toBe(200);
    expect(login.headers.get('set-cookie')).toBeNull();
    const challenge = await json<{ mfaRequired: boolean; challengeToken: string }>(login);
    expect(challenge.mfaRequired).toBe(true);

    const wrong = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: challenge.challengeToken, code: '000000' },
    });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe('mfa_invalid_code');

    // The same step's code was already accepted at enrolment, so it is a replay
    // and must not open a session. A fresh challenge with the next step works.
    const replay = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: challenge.challengeToken, code },
    });
    expect(replay.status).toBe(401);

    const loginAgain = await json<{ challengeToken: string }>(
      await request(harness.context, '/api/auth/login', {
        method: 'POST',
        body: { email: 'coordinator@example.org', password: 'correct-horse-battery-staple' },
      }),
    );
    const nextCode = await totpCodeAt(enrollment.secret, FIXED_NOW.getTime() + 30_000);
    const verified = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: loginAgain.challengeToken, code: nextCode },
    });
    expect(verified.status).toBe(200);
    expect(verified.headers.get('set-cookie')).toContain('lifeline_session=');

    const usedChallenge = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: loginAgain.challengeToken, code: nextCode },
    });
    expect(usedChallenge.status).toBe(401);

    harness.close();
  });

  test('a valid code cannot be replayed through two concurrent challenges', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);
    const enrollment = await json<{ secret: string }>(
      await request(harness.context, '/api/auth/mfa/enroll', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { password: 'correct-horse-battery-staple' },
      }),
    );
    const enrollCode = await totpCodeAt(enrollment.secret, FIXED_NOW.getTime());
    await request(harness.context, '/api/auth/mfa/confirm', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { code: enrollCode },
    });

    const [a, b] = await Promise.all(
      [0, 1].map(async () =>
        json<{ challengeToken: string }>(
          await request(harness.context, '/api/auth/login', {
            method: 'POST',
            body: { email: 'coordinator@example.org', password: 'correct-horse-battery-staple' },
          }),
        ),
      ),
    );
    const code = await totpCodeAt(enrollment.secret, FIXED_NOW.getTime() + 30_000);
    const results = await Promise.all(
      [a!.challengeToken, b!.challengeToken].map((challengeToken) =>
        request(harness.context, '/api/auth/mfa/verify', {
          method: 'POST',
          body: { challengeToken, code },
        }),
      ),
    );
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    expect(results.filter((response) => response.status === 401)).toHaveLength(1);

    harness.close();
  });

  test('challenges expire and lock after repeated failures', async () => {
    let clock = new Date(FIXED_NOW);
    const harness = await createHarness({}, { now: () => clock });
    const session = await signIn(harness.context);
    const enrollment = await json<{ secret: string }>(
      await request(harness.context, '/api/auth/mfa/enroll', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { password: 'correct-horse-battery-staple' },
      }),
    );
    const code = await totpCodeAt(enrollment.secret, clock.getTime());
    await request(harness.context, '/api/auth/mfa/confirm', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { code },
    });

    const login = async (): Promise<string> =>
      (
        await json<{ challengeToken: string }>(
          await request(harness.context, '/api/auth/login', {
            method: 'POST',
            body: { email: 'coordinator@example.org', password: 'correct-horse-battery-staple' },
          }),
        )
      ).challengeToken;

    const expiring = await login();
    clock = new Date(FIXED_NOW.getTime() + 6 * 60_000);
    const expired = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: expiring, code: await totpCodeAt(enrollment.secret, clock.getTime()) },
    });
    expect(expired.status).toBe(401);

    const locked = await login();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(harness.context, '/api/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken: locked, code: '111111' },
      });
    }
    const afterLock = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: locked, code: await totpCodeAt(enrollment.secret, clock.getTime()) },
    });
    expect(afterLock.status).toBe(401);

    harness.close();
  });

  test('recovery codes work once and removal needs password plus code', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);
    const enrollment = await json<{ secret: string }>(
      await request(harness.context, '/api/auth/mfa/enroll', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { password: 'correct-horse-battery-staple' },
      }),
    );
    const code = await totpCodeAt(enrollment.secret, FIXED_NOW.getTime());
    const confirmed = await json<{ recoveryCodes: string[] }>(
      await request(harness.context, '/api/auth/mfa/confirm', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { code },
      }),
    );

    const login = async (): Promise<string> =>
      (
        await json<{ challengeToken: string }>(
          await request(harness.context, '/api/auth/login', {
            method: 'POST',
            body: { email: 'coordinator@example.org', password: 'correct-horse-battery-staple' },
          }),
        )
      ).challengeToken;

    const first = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: await login(), code: confirmed.recoveryCodes[0]! },
    });
    expect(first.status).toBe(200);

    const reuse = await request(harness.context, '/api/auth/mfa/verify', {
      method: 'POST',
      body: { challengeToken: await login(), code: confirmed.recoveryCodes[0]! },
    });
    expect(reuse.status).toBe(401);

    const status = await json<{ recoveryCodesRemaining: number }>(
      await request(harness.context, '/api/auth/mfa', { cookie: session.cookie }),
    );
    expect(status.recoveryCodesRemaining).toBe(9);

    const disableWithoutCode = await request(harness.context, '/api/auth/mfa/disable', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { password: 'correct-horse-battery-staple', code: '000000' },
    });
    expect(disableWithoutCode.status).toBe(422);

    const disabled = await request(harness.context, '/api/auth/mfa/disable', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { password: 'correct-horse-battery-staple', code: confirmed.recoveryCodes[1]! },
    });
    expect(disabled.status).toBe(200);
    const after = await json<{ enabled: boolean }>(
      await request(harness.context, '/api/auth/mfa', { cookie: session.cookie }),
    );
    expect(after.enabled).toBe(false);

    harness.close();
  });

  test('MFA routes require a session and CSRF, and are unavailable without a key', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);
    expect((await request(harness.context, '/api/auth/mfa')).status).toBe(401);
    expect(
      (
        await request(harness.context, '/api/auth/mfa/enroll', {
          method: 'POST',
          cookie: session.cookie,
          body: { password: 'correct-horse-battery-staple' },
        })
      ).status,
    ).toBe(403);
    harness.close();

    const unconfigured = await createHarness({ dataEncryptionKey: null, previousEncryptionKeys: [] });
    const unconfiguredSession = await signIn(unconfigured.context);
    const status = await json<{ available: boolean }>(
      await request(unconfigured.context, '/api/auth/mfa', { cookie: unconfiguredSession.cookie }),
    );
    expect(status.available).toBe(false);
    const enroll = await request(unconfigured.context, '/api/auth/mfa/enroll', {
      method: 'POST',
      cookie: unconfiguredSession.cookie,
      csrf: unconfiguredSession.csrfToken,
      body: { password: 'correct-horse-battery-staple' },
    });
    expect(enroll.status).toBe(503);
    unconfigured.close();
  });
});
