import { Hono } from 'hono';
import type { AppConfig } from '../config';
import type { AuthService } from '../auth/service';
import { SESSION_COOKIE, parseCookies, serializeClearedCookie, serializeSessionCookie } from '../auth/session';
import { AppError } from '../errors';
import { RateLimiter, operatorMutation, rateLimit, requireAuth, type AppEnv } from '../http/security';
import { parseWith, readJson } from '../http/validate';
import { loginSchema } from '../../shared/schemas';

export function createAuthRoutes(auth: AuthService, config: AppConfig): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  // A per-account budget on top of the per-address one: a distributed attempt on
  // one mailbox is throttled even when every request has a different source IP.
  const accountLimiter = new RateLimiter(config.rateLimits.loginAccount);

  router.post(
    '/login',
    rateLimit(config.rateLimits.login, (c) => `login:${c.get('clientIp')}`),
    async (c) => {
      const body = parseWith(loginSchema, await readJson(c));
      // Same normalisation the authentication path uses, so case or surrounding
      // whitespace cannot buy a fresh per-account budget.
      const account = accountLimiter.check(`account:${body.email.trim().toLowerCase()}`);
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
      const session = await auth.login(body.email, body.password);
      if (!session) {
        // Same message for unknown email and wrong password: no account enumeration.
        throw new AppError(401, 'invalid_credentials', 'Invalid email or password');
      }

      const maxAgeSeconds = Math.floor((session.expiresAt.getTime() - Date.now()) / 1000);
      c.header('Set-Cookie', serializeSessionCookie(session.token, maxAgeSeconds, config.cookieSecure));
      return c.json({ user: session.user, csrfToken: session.csrfToken });
    },
  );

  router.post('/logout', ...operatorMutation(config.rateLimits.mutation), async (c) => {
    const cookies = parseCookies(c.req.header('cookie'));
    await auth.logout(cookies[SESSION_COOKIE]);
    c.header('Set-Cookie', serializeClearedCookie(config.cookieSecure));
    return c.json({ ok: true });
  });

  router.get('/me', requireAuth(), (c) => c.json({ user: c.get('user'), csrfToken: c.get('csrfToken') }));

  return router;
}
