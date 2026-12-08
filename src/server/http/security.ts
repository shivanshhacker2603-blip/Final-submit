import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppConfig, RateLimitRule } from '../config';
import type { SessionUser } from '../../shared/schemas';
import type { AuthService } from '../auth/service';
import { SESSION_COOKIE, parseCookies } from '../auth/session';
import { CSRF_HEADER } from './validate';

export interface AppEnv {
  Variables: {
    requestId: string;
    user: SessionUser;
    csrfToken: string;
    clientIp: string;
  };
}

/** The Bun entrypoint injects this trusted header from the socket address. */
export function clientIpFrom(headers: Headers): string {
  return headers.get('x-client-ip')?.trim() || 'unknown';
}

export function requestContext() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set('requestId', requestId);
    c.set('clientIp', clientIpFrom(c.req.raw.headers));
    c.header('x-request-id', requestId);
    await next();
  });
}

/**
 * Strict security headers. The development CSP is relaxed only where Vite's HMR
 * needs it; the production policy allows no inline script or style at all.
 */
export function securityHeaders(config: AppConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const isDev = config.env !== 'production';
    const csp = [
      "default-src 'self'",
      `script-src 'self'${isDev ? " 'unsafe-inline'" : ''}`,
      `style-src 'self'${isDev ? " 'unsafe-inline'" : ''}`,
      // `blob:` is required for the local photo preview before upload.
      "img-src 'self' data: blob:",
      "font-src 'self'",
      `connect-src 'self'${isDev ? ' ws: http://127.0.0.1:*' : ''}`,
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');

    const headers: Record<string, string> = {
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
      'X-Request-Id': c.get('requestId'),
    };
    if (config.cookieSecure) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    if (c.req.path.startsWith('/api/')) headers['Cache-Control'] = 'no-store';

    await next();

    // Applied to the final response, which includes raw `Response` objects from
    // the static handler that never pass through `c.json()`.
    // Clone headers if they are immutable (e.g., from Cloudflare Assets).
    try {
      for (const [name, value] of Object.entries(headers)) {
        if (value) c.res.headers.set(name, value);
      }
    } catch {
      // Headers are immutable; create a new response with mutable headers
      const newHeaders = new Headers(c.res.headers);
      for (const [name, value] of Object.entries(headers)) {
        if (value) newHeaders.set(name, value);
      }
      c.res = new Response(c.res.body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: newHeaders,
      });
    }
  });
}

function normalizeOrigin(origin: string): string | null {
  try {
    return new URL(origin).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence in depth: SameSite=Strict cookies plus an Origin allow-list plus a
 * per-session token header for authenticated mutations. Non-browser clients
 * (no Origin header) still need the token.
 */
export function originGuard(config: AppConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();

    const origin = c.req.header('origin');
    if (origin) {
      const requestUrl = new URL(c.req.url);
      const normalized = normalizeOrigin(origin);
      const sameOrigin = normalized === requestUrl.origin;
      const allowListed = normalized !== null && config.allowedOrigins.includes(normalized);
      if (!sameOrigin && !allowListed) {
        return c.json({ error: { code: 'origin_not_allowed', message: 'Request origin is not allowed' } }, 403);
      }
    }
    return next();
  });
}

import { RateLimiter as LocalRateLimiter } from './rate-limiter';
import type { SharedRateLimiter } from './rate-limiter';
export { RateLimiter, SharedRateLimiter } from './rate-limiter';

/**
 * One fixed-window guard shared by the address-keyed and account-keyed budgets,
 * so the 429 contract (code, retry-after header, message) is defined once.
 */
function limited(
  limiter: { check: (key: string) => { allowed: boolean; retryAfterSeconds: number } },
  keyFor: (c: Context<AppEnv>) => string,
  messageFor: (retryAfterSeconds: number) => string,
) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const result = limiter.check(keyFor(c));
    if (!result.allowed) {
      return c.json({ error: { code: 'rate_limited', message: messageFor(result.retryAfterSeconds) } }, 429, {
        'retry-after': String(result.retryAfterSeconds),
      });
    }
    await next();
  });
}

/** In-process variant, kept for isolated unit contexts; app routes use the shared limiter. */
export function rateLimit(rule: RateLimitRule, keyFor: (c: Context<AppEnv>) => string) {
  return limited(
    new LocalRateLimiter(rule),
    keyFor,
    (seconds) => `Too many requests. Try again in ${seconds} seconds.`,
  );
}

/** Shared (database-backed) fixed-window guard used by every app route. */
export function rateLimitWith(
  limiter: SharedRateLimiter,
  rule: RateLimitRule,
  keyFor: (c: Context<AppEnv>) => string,
  messageFor: (seconds: number) => string = (seconds) => `Too many requests. Try again in ${seconds} seconds.`,
) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const result = await limiter.check(rule, keyFor(c));
    if (!result.allowed) {
      return c.json({ error: { code: 'rate_limited', message: messageFor(result.retryAfterSeconds) } }, 429, {
        'retry-after': String(result.retryAfterSeconds),
      });
    }
    await next();
  });
}

/**
 * Resolves the session cookie on every request. Authentication itself is
 * enforced per route so public intake stays open while the console is closed.
 */
export function sessionLoader(auth: AuthService) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const cookies = parseCookies(c.req.header('cookie'));
    const session = await auth.authenticate(cookies[SESSION_COOKIE]);
    if (session) {
      c.set('user', session.user);
      c.set('csrfToken', session.csrfToken);
    }
    await next();
  });
}

export function requireAuth() {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get('user')) {
      return c.json({ error: { code: 'unauthorized', message: 'Sign in to continue' } }, 401);
    }
    return next();
  });
}

const CSRF_REJECTED = { error: { code: 'csrf_failed', message: 'Security token missing or invalid' } } as const;

export function requireCsrf() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const supplied = c.req.header(CSRF_HEADER);
    const expected = c.get('csrfToken');
    if (!expected || !supplied || supplied.length !== expected.length) {
      return c.json(CSRF_REJECTED, 403);
    }
    // Constant-time comparison over fixed-length random tokens.
    let mismatch = 0;
    for (let index = 0; index < expected.length; index += 1) {
      mismatch |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
    }
    if (mismatch !== 0) {
      return c.json(CSRF_REJECTED, 403);
    }
    return next();
  });
}

/**
 * Authenticated mutations are also rate limited per operator. The public intake
 * and login limits are keyed by address; a signed-in account gets its own budget
 * so one compromised session cannot hammer the write path.
 */
export function mutationRateLimit(rule: RateLimitRule) {
  return limited(
    new LocalRateLimiter(rule),
    (c) => `user:${c.get('user')?.id ?? 'anonymous'}`,
    (seconds) => `Too many changes. Try again in ${seconds} seconds.`,
  );
}

/** Per-operator mutation budget on the shared limiter. */
export function mutationRateLimitWith(limiter: SharedRateLimiter, rule: RateLimitRule) {
  return rateLimitWith(
    limiter,
    rule,
    (c) => `user:${c.get('user')?.id ?? 'anonymous'}`,
    (seconds) => `Too many changes. Try again in ${seconds} seconds.`,
  );
}

/** Coordinator-only administration (directory management). */
export function requireRole(role: SessionUser['role']) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!c.get('user')) {
      return c.json({ error: { code: 'unauthorized', message: 'Sign in to continue' } }, 401);
    }
    if (c.get('user').role !== role) {
      return c.json({ error: { code: 'forbidden', message: 'This action needs a coordinator' } }, 403);
    }
    return next();
  });
}

/**
 * Everything an authenticated console mutation needs. Pairing them here stops a
 * new write route from forgetting CSRF or the mutation budget, which is easy to
 * miss route by route.
 */
export function operatorMutation(rule?: RateLimitRule, limiter?: SharedRateLimiter) {
  return [
    requireAuth(),
    requireCsrf(),
    ...(rule ? [limiter ? mutationRateLimitWith(limiter, rule) : mutationRateLimit(rule)] : []),
  ] as const;
}
