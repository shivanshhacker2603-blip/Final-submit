import { z } from 'zod';
import { INTAKE_SOURCES, LIMITS } from '../constants';

const photoSchema = z.object({
  mimeType: z.enum(LIMITS.allowedPhotoTypes),
  dataBase64: z
    .string()
    .min(64)
    .max(LIMITS.maxPhotoBase64Length)
    .regex(/^[A-Za-z0-9+/=\r\n]+$/, 'Photo payload must be base64'),
});

const photoThumbnailSchema = z.object({
  mimeType: z.enum(LIMITS.allowedPhotoTypes),
  dataBase64: z
    .string()
    .min(64)
    .max(LIMITS.maxPhotoThumbnailBase64Length)
    .regex(/^[A-Za-z0-9+/=\r\n]+$/, 'Thumbnail payload must be base64'),
});

export const intakeSchema = z
  .object({
    text: z.string().max(LIMITS.maxReportTextLength).default(''),
    sourceType: z.enum(INTAKE_SOURCES),
    /** Cumulative provenance: dictation contributed text, even if edited later. */
    voiceUsed: z.boolean().default(false),
    language: z.string().trim().min(2).max(12).default('en'),
    photo: photoSchema.optional(),
    /** Optional bounded preview retained for human verification. */
    photoThumbnail: photoThumbnailSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const hasText = value.text.trim().length > 0;
    if (value.photoThumbnail && !value.photo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['photoThumbnail'],
        message: 'A thumbnail requires a photo report',
      });
      return;
    }
    if (value.sourceType === 'photo') {
      if (!value.photo) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['photo'],
          message: 'A photo is required for photo reports',
        });
      }
      return;
    }
    if (!hasText) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['text'], message: 'Describe what is happening' });
      return;
    }
    if (value.text.trim().length < 8) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text'],
        message: 'Add a little more detail (at least 8 characters)',
      });
    }
  });
export type IntakeInput = z.infer<typeof intakeSchema>;
