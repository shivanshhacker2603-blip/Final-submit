import { useEffect, useRef, useState, type ChangeEvent, type MutableRefObject } from 'react';
import { LIMITS } from '../../src/shared/constants';

/**
 * One attachment's full lifecycle: validate the file, read it to base64 for the
 * API, keep a single live object URL for the preview, and revoke that URL
 * exactly once on replace, remove or unmount.
 *
 * The page still owns submission and provenance; this hook owns only the
 * browser resources that are easy to leak.
 */

export interface PhotoThumbnail {
  mimeType: string;
  dataBase64: string;
}

export interface PhotoAttachment {
  /** Object URL shown in the `<img>` preview (never sent to the server). */
  dataUrl: string;
  /** Raw base64 payload for the intake contract. */
  base64: string;
  mimeType: string;
  name: string;
  /** Bounded preview retained server-side for human verification. */
  thumbnail: PhotoThumbnail | null;
}

export interface PhotoAttachmentController {
  photo: PhotoAttachment | null;
  error: string | null;
  /** Change handler for the file input. */
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Removes the selected photo but keeps any validation message. */
  clear: () => void;
  /** Drops the photo and its message, for a full form reset. */
  reset: () => void;
}

function revokeUrl(ref: MutableRefObject<string | null>): void {
  if (ref.current) {
    URL.revokeObjectURL(ref.current);
    ref.current = null;
  }
}

function isAllowedType(mimeType: string): boolean {
  return LIMITS.allowedPhotoTypes.includes(mimeType as (typeof LIMITS.allowedPhotoTypes)[number]);
}

const THUMBNAIL_MAX_EDGE = 480;

/**
 * Downscales the selected image in the browser. It is best-effort: a browser
 * without canvas support simply sends no preview, and the report is unaffected.
 */
async function createThumbnail(dataUrl: string): Promise<PhotoThumbnail | null> {
  if (typeof document === 'undefined') return null;
  try {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (width === 0 || height === 0) return null;

    const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const jpeg = canvas.toDataURL('image/jpeg', 0.6);
    const base64 = jpeg.slice(jpeg.indexOf(',') + 1);
    return base64.length >= 64 ? { mimeType: 'image/jpeg', dataBase64: base64 } : null;
  } catch {
    return null;
  }
}

export function usePhotoAttachment(): PhotoAttachmentController {
  const [photo, setPhoto] = useState<PhotoAttachment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  // A FileReader callback can still fire after unmount; never write state then.
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      revokeUrl(objectUrlRef);
    };
  }, []);

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    setError(null);
    if (!file) return;

    if (!isAllowedType(file.type)) {
      setError('Use a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > LIMITS.maxPhotoBytes) {
      setError('Images must be 4 MB or smaller.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (!mountedRef.current) return;
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : '';
      if (!base64) {
        setError('That image could not be read.');
        return;
      }
      revokeUrl(objectUrlRef);
      const dataUrl = URL.createObjectURL(file);
      objectUrlRef.current = dataUrl;
      setPhoto({ dataUrl, base64, mimeType: file.type, name: file.name, thumbnail: null });
      void createThumbnail(result).then((thumbnail) => {
        if (thumbnail && mountedRef.current) {
          setPhoto((current) => (current && current.dataUrl === dataUrl ? { ...current, thumbnail } : current));
        }
      });
    };
    reader.onerror = () => {
      if (mountedRef.current) setError('That image could not be read.');
    };
    reader.readAsDataURL(file);
  };

  const clear = (): void => {
    revokeUrl(objectUrlRef);
    setPhoto(null);
  };

  const reset = (): void => {
    clear();
    setError(null);
  };

  return { photo, error, onFileChange, clear, reset };
}
