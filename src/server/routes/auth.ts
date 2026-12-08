import { Hono } from 'hono';
import type { AppConfig } from '../config';
import type { AuthService } from '../auth/service';
import { MfaCodeError, MfaNotPendingError, MfaReauthError, MfaUnavailableError } from '../auth/mfa';
import type { MfaService } from '../auth/mfa';
import { SESSION_COOKIE, parseCookies, serializeClearedCookie, serializeSessionCookie } from '../auth/session';
import { AppError } from '../errors';
import { operatorMutation, rateLimitWith, requireAuth, type AppEnv } from '../http/security';
import type { SharedRateLimiter } from '../http/rate-limiter';
import { parseWith, readJson } from '../http/validate';
import {
  loginSchema,
  mfaConfirmSchema,
  mfaDisableSchema,
  mfaEnrollSchema,
  mfaVerifySchema,
} from '../../shared/schemas';
import type { AuditRepository } from '../db/audit.repository';
import { AUDIT_EVENTS } from '../../shared/audit-events';

export interface AuthRouteDeps {
  auth: AuthService;
  mfa: MfaService;
  audit: AuditRepository;
  config: AppConfig;
  limiter: SharedRateLimiter;
  now: () => Date;
}

/**
 * Sign-in is a two-step flow when MFA is enabled: the password yields a
 * single-use challenge, never a session. Both steps are rate limited on the
 * shared backend; the account key matches the normalised authentication lookup.
 */
export function createAuthRoutes(deps: AuthRouteDeps): Hono<AppEnv> {
  const { auth, mfa, config, limiter } = deps;
  const router = new Hono<AppEnv>();

  const mfaUnavailable = (): never => {
    throw new AppError(503, 'mfa_unavailable', 'Two-factor authentication is not configured on this server');
  };

  router.post(
    '/login',
    rateLimitWith(limiter, config.rateLimits.login, (c) => `login:${c.get('clientIp')}`),
    async (c) => {
      const body = parseWith(loginSchema, await readJson(c));
      const accountKey = `account:${body.email.trim().toLowerCase()}`;
      const account = await limiter.check(config.rateLimits.loginAccount, accountKey);
      if (!account.allowed) {
        return c.json(
          {
            error: {
              code: 'rate_limited',
              message: `Too many attempts for this account. Try again in ${account.retryAfterSeconds} seconds.`,
            },
          },
          429,
          { 'retry-after': String(account.retryAfterSeconds) },
        );
      }

      const outcome = await auth.beginLogin(body.email, body.password);
      if (outcome.status === 'invalid') {
        // Same message for unknown email and wrong password: no account enumeration.
        throw new AppError(401, 'invalid_credentials', 'Invalid email or password');
      }

      if (outcome.status === 'mfa') {
        if (!mfa.available) mfaUnavailable();
        const challenge = await mfa.beginChallenge(outcome.user.id);
        return c.json({
          mfaRequired: true as const,
          challengeToken: challenge.token,
          expiresInSeconds: challenge.expiresInSeconds,
        });
      }

      const { session } = outcome;
      const maxAgeSeconds = Math.floor((session.expiresAt.getTime() - Date.now()) / 1000);
      c.header('Set-Cookie', serializeSessionCookie(session.token, maxAgeSeconds, config.cookieSecure));
      return c.json({ user: session.user, csrfToken: session.csrfToken });
    },
  );

  // Second factor. Public by necessity (there is no session yet) but limited per
  // address, and the challenge itself locks after five failed attempts.
  router.post(
    '/mfa/verify',
    rateLimitWith(limiter, { windowMs: 5 * 60_000, max: 20 }, (c) => `mfa-verify:${c.get('clientIp')}`),
    async (c) => {
      const body = parseWith(mfaVerifySchema, await readJson(c));
      if (!mfa.available) mfaUnavailable();
      const session = await mfa.verifyChallenge(body.challengeToken, body.code);
      if (!session) {
        throw new AppError(401, 'mfa_invalid_code', 'That code is invalid or has expired');
      }
      const maxAgeSeconds = Math.floor((session.expiresAt.getTime() - Date.now()) / 1000);
      c.header('Set-Cookie', serializeSessionCookie(session.token, maxAgeSeconds, config.cookieSecure));
      return c.json({ user: session.user, csrfToken: session.csrfToken });
    },
  );

  router.get('/mfa', requireAuth(), async (c) => {
    return c.json(await mfa.status(c.get('user').id));
  });

  // Enrolment and removal both require the current password (and, for removal, a
  // current code): a stolen session alone cannot add or drop a second factor.
  router.post('/mfa/enroll', ...operatorMutation(config.rateLimits.mutation, limiter), async (c) => {
    if (!mfa.available) mfaUnavailable();
    const body = parseWith(mfaEnrollSchema, await readJson(c));
    try {
      const enrollment = await mfa.startEnrollment(c.get('user').id, body.password);
      return c.json({ secret: enrollment.secret, otpauthUri: enrollment.otpauthUri });
    } catch (error) {
      if (error instanceof MfaReauthError) {
        throw new AppError(401, 'invalid_credentials', 'Password is incorrect');
      }
      if (error instanceof MfaUnavailableError) mfaUnavailable();
      throw error;
    }
  });

  router.post('/mfa/confirm', ...operatorMutation(config.rateLimits.mutation, limiter), async (c) => {
    if (!mfa.available) mfaUnavailable();
    const body = parseWith(mfaConfirmSchema, await readJson(c));
    try {
      const result = await mfa.confirmEnrollment(c.get('user').id, body.code);
      await deps.audit.append({
        entity: 'user',
        entityId: c.get('user').id,
        event: AUDIT_EVENTS.mfaEnrolled,
        actor: c.get('user').email,
        at: deps.now().toISOString(),
        detail: { recoveryCodes: result.recoveryCodes.length },
      });
      // Displayed once; only hashes are stored.
      return c.json({ enabled: true, recoveryCodes: result.recoveryCodes });
    } catch (error) {
      if (error instanceof MfaCodeError) {
        throw new AppError(422, 'mfa_invalid_code', 'That code was not accepted. Check the authenticator clock.');
      }
      if (error instanceof MfaNotPendingError) {
        throw new AppError(409, 'mfa_not_pending', 'Start enrolment before confirming a code');
      }
      if (error instanceof MfaUnavailableError) mfaUnavailable();
      throw error;
    }
  });

  router.post('/mfa/disable', ...operatorMutation(config.rateLimits.mutation, limiter), async (c) => {
    if (!mfa.available) mfaUnavailable();
    const body = parseWith(mfaDisableSchema, await readJson(c));
    try {
      await mfa.disable(c.get('user').id, body.password, body.code);
    } catch (error) {
      if (error instanceof MfaReauthError) {
        throw new AppError(401, 'invalid_credentials', 'Password is incorrect');
      }
      if (error instanceof MfaCodeError) {
        throw new AppError(422, 'mfa_invalid_code', 'A current authenticator or recovery code is required');
      }
      if (error instanceof MfaNotPendingError) {
        throw new AppError(409, 'mfa_not_enabled', 'Two-factor authentication is not enabled');
      }
      if (error instanceof MfaUnavailableError) mfaUnavailable();
      throw error;
    }
    await deps.audit.append({
      entity: 'user',
      entityId: c.get('user').id,
      event: AUDIT_EVENTS.mfaDisabled,
      actor: c.get('user').email,
      at: deps.now().toISOString(),
      detail: {},
    });
    return c.json({ enabled: false });
  });

  router.post('/logout', ...operatorMutation(config.rateLimits.mutation, limiter), async (c) => {
    const cookies = parseCookies(c.req.header('cookie'));
    await auth.logout(cookies[SESSION_COOKIE]);
    c.header('Set-Cookie', serializeClearedCookie(config.cookieSecure));
    return c.json({ ok: true });
  });

  router.get('/me', requireAuth(), (c) => c.json({ user: c.get('user'), csrfToken: c.get('csrfToken') }));

  return router;
}
