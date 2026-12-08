/**
 * Central configuration. Every environment-dependent value is read once here and
 * validated, so the rest of the codebase never touches `process.env`.
 */

import { parseEncryptionKey } from './security/encryption';

export type AppEnv = 'development' | 'production' | 'test';
export type EnvSource = Record<string, string | undefined>;

export interface RateLimitRule {
  windowMs: number;
  max: number;
}

export interface OperatorSeed {
  email: string;
  password: string;
  displayName: string;
}

export interface AppConfig {
  env: AppEnv;
  port: number;
  databasePath: string;
  sessionTtlHours: number;
  cookieSecure: boolean;
  allowedOrigins: string[];
  geminiApiKey: string | null;
  geminiModel: string;
  geminiTimeoutMs: number;
  /** Optional signed hand-off for approved actions; disabled when null. */
  dispatchWebhookUrl: string | null;
  dispatchWebhookSecret: string | null;
  weatherEnabled: boolean;
  weatherTimeoutMs: number;
  /** Live GDACS + TfL ingestion. Disabled makes the connector endpoint a no-op. */
  liveSignalsEnabled: boolean;
  liveFeedTimeoutMs: number;
  /** Retained evidence previews older than this are purged. */
  evidenceRetentionDays: number;
  /** AES-256 key for sensitive fields; null leaves data unencrypted (legacy mode). */
  dataEncryptionKey: string | null;
  /** Decrypt-only keys, used during a rotation window. */
  previousEncryptionKeys: string[];
  /** Shown in authenticator apps; MFA is only available when a key is set. */
  mfaIssuer: string;
  mfaChallengeTtlSeconds: number;
  seedOperator: OperatorSeed | null;
  rateLimits: {
    ingest: RateLimitRule;
    login: RateLimitRule;
    /** Per-account login budget, independent of the client address. */
    loginAccount: RateLimitRule;
    mutation: RateLimitRule;
  };
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const APP_ENVS: readonly AppEnv[] = ['development', 'production', 'test'];
const LOG_LEVELS: readonly AppConfig['logLevel'][] = ['debug', 'info', 'warn', 'error'];

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new ConfigError(`Expected a boolean value, received "${value}"`);
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  { min, max, name }: { min: number; max: number; name: string },
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseLogLevel(value: string | undefined, fallback: AppConfig['logLevel']): AppConfig['logLevel'] {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (!LOG_LEVELS.includes(normalized as AppConfig['logLevel'])) {
    throw new ConfigError(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);
  }
  return normalized as AppConfig['logLevel'];
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function loadConfig(source: EnvSource = process.env): AppConfig {
  const rawEnv = (source.APP_ENV ?? source.NODE_ENV ?? 'development').trim();
  if (!APP_ENVS.includes(rawEnv as AppEnv)) {
    throw new ConfigError(`APP_ENV must be one of ${APP_ENVS.join(', ')}`);
  }
  const env = rawEnv as AppEnv;

  const seedEmail = source.SEED_OPERATOR_EMAIL?.trim().toLowerCase();
  const seedPassword = source.SEED_OPERATOR_PASSWORD ?? '';
  if (seedEmail && seedPassword.length < 12) {
    throw new ConfigError('SEED_OPERATOR_PASSWORD must be at least 12 characters');
  }

  const geminiApiKey = source.GEMINI_API_KEY?.trim() ?? '';

  const dispatchUrlRaw = source.DISPATCH_WEBHOOK_URL?.trim() ?? '';
  let dispatchWebhookUrl: string | null = null;
  if (dispatchUrlRaw) {
    try {
      const parsed = new URL(dispatchUrlRaw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('unsupported scheme');
      dispatchWebhookUrl = dispatchUrlRaw;
    } catch {
      throw new ConfigError('DISPATCH_WEBHOOK_URL must be an http(s) URL');
    }
  }

  const dispatchSecretRaw = source.DISPATCH_WEBHOOK_SECRET?.trim() ?? '';
  if (dispatchSecretRaw && dispatchSecretRaw.length < 16) {
    throw new ConfigError('DISPATCH_WEBHOOK_SECRET must be at least 16 characters');
  }
  if (dispatchSecretRaw && !dispatchWebhookUrl) {
    throw new ConfigError('DISPATCH_WEBHOOK_SECRET requires DISPATCH_WEBHOOK_URL');
  }

  const encryptionKeyRaw = source.DATA_ENCRYPTION_KEY?.trim() ?? '';
  if (encryptionKeyRaw) {
    try {
      parseEncryptionKey(encryptionKeyRaw);
    } catch (error) {
      throw new ConfigError(error instanceof Error ? error.message : 'DATA_ENCRYPTION_KEY is invalid');
    }
  }
  const previousEncryptionKeys = splitList(source.DATA_ENCRYPTION_KEY_PREVIOUS);
  for (const key of previousEncryptionKeys) {
    try {
      parseEncryptionKey(key);
    } catch (error) {
      throw new ConfigError(
        error instanceof Error ? error.message : 'DATA_ENCRYPTION_KEY_PREVIOUS contains an invalid key',
      );
    }
  }

  return {
    env,
    // 0 asks the runtime for an ephemeral port (common on hosting platforms).
    port: parseInteger(source.PORT, 8787, { min: 0, max: 65535, name: 'PORT' }),
    databasePath: source.DATABASE_PATH?.trim() || './data/lifeline.sqlite',
    sessionTtlHours: parseInteger(source.SESSION_TTL_HOURS, 12, {
      min: 1,
      max: 24 * 30,
      name: 'SESSION_TTL_HOURS',
    }),
    cookieSecure: parseBoolean(source.COOKIE_SECURE, env === 'production'),
    allowedOrigins: splitList(source.ALLOWED_ORIGINS),
    geminiApiKey: geminiApiKey.length > 0 ? geminiApiKey : null,
    geminiModel: source.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite',
    geminiTimeoutMs: parseInteger(source.GEMINI_TIMEOUT_MS, 20_000, {
      min: 1_000,
      max: 120_000,
      name: 'GEMINI_TIMEOUT_MS',
    }),
    dispatchWebhookUrl,
    dispatchWebhookSecret: dispatchSecretRaw.length > 0 ? dispatchSecretRaw : null,
    weatherEnabled: parseBoolean(source.WEATHER_ENABLED, true),
    weatherTimeoutMs: parseInteger(source.WEATHER_TIMEOUT_MS, 4_000, {
      min: 500,
      max: 30_000,
      name: 'WEATHER_TIMEOUT_MS',
    }),
    liveSignalsEnabled: parseBoolean(source.LIVE_SIGNALS_ENABLED, true),
    liveFeedTimeoutMs: parseInteger(source.LIVE_FEED_TIMEOUT_MS, 6_000, {
      min: 500,
      max: 30_000,
      name: 'LIVE_FEED_TIMEOUT_MS',
    }),
    evidenceRetentionDays: parseInteger(source.EVIDENCE_RETENTION_DAYS, 30, {
      min: 1,
      max: 3650,
      name: 'EVIDENCE_RETENTION_DAYS',
    }),
    dataEncryptionKey: encryptionKeyRaw.length > 0 ? encryptionKeyRaw : null,
    previousEncryptionKeys,
    mfaIssuer: source.MFA_ISSUER?.trim() || 'Lifeline Bridge',
    mfaChallengeTtlSeconds: parseInteger(source.MFA_CHALLENGE_TTL_SECONDS, 300, {
      min: 60,
      max: 900,
      name: 'MFA_CHALLENGE_TTL_SECONDS',
    }),
    seedOperator:
      seedEmail && seedPassword
        ? {
            email: seedEmail,
            password: seedPassword,
            displayName: source.SEED_OPERATOR_NAME?.trim() || 'Duty Coordinator',
          }
        : null,
    rateLimits: {
      ingest: {
        windowMs: parseInteger(source.RATE_LIMIT_INGEST_WINDOW_MS, 60_000, {
          min: 1_000,
          max: 3_600_000,
          name: 'RATE_LIMIT_INGEST_WINDOW_MS',
        }),
        max: parseInteger(source.RATE_LIMIT_INGEST_MAX, 20, {
          min: 1,
          max: 10_000,
          name: 'RATE_LIMIT_INGEST_MAX',
        }),
      },
      login: { windowMs: 5 * 60_000, max: 10 },
      loginAccount: { windowMs: 5 * 60_000, max: 30 },
      mutation: { windowMs: 60_000, max: 120 },
    },
    logLevel: parseLogLevel(source.LOG_LEVEL, env === 'test' ? 'error' : 'info'),
  };
}

export function isProduction(config: AppConfig): boolean {
  return config.env === 'production';
}
