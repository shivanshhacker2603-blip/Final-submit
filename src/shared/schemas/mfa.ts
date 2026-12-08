import { z } from 'zod';

/** A TOTP code or a formatted recovery code (both accepted in the same field). */
export const mfaCode = z
  .string()
  .trim()
  .min(6)
  .max(24)
  .regex(/^[A-Za-z0-9 -]+$/, 'Enter the 6-digit code or a recovery code');

export const mfaVerifySchema = z.object({
  challengeToken: z.string().trim().min(20).max(200),
  code: mfaCode,
});

export const mfaEnrollSchema = z.object({
  password: z.string().min(8).max(200),
});

export const mfaConfirmSchema = z.object({
  code: mfaCode,
});

export const mfaDisableSchema = z.object({
  password: z.string().min(8).max(200),
  code: mfaCode,
});

export type MfaVerifyInput = z.infer<typeof mfaVerifySchema>;
