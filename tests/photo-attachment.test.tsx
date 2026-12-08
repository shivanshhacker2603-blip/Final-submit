import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ReactElement } from 'react';
import type { IncidentDetail } from '../src/shared/schemas';
import { usePhotoAttachment } from '../client/lib/usePhotoAttachment';
import { buttonByText, happy, installDom, installFetchStub, mount, resetDom, tick } from './support';

/**
 * The photo lifecycle: a real File is handed to the real hook, read by
 * happy-dom's FileReader, and the object URL is tracked through replace, remove
 * and unmount. These are the branches that only a browser has — file type and
 * size rejection, an unreadable file, and a thumbnail that resolves after the
 * photo it belonged to was replaced.
 */

beforeAll(installDom);
afterEach(resetDom);

const created: string[] = [];
const revoked: string[] = [];
let sequence = 0;
const originalImage = globalThis.Image;
const originalCreate = URL.createObjectURL.bind(URL);
const originalRevoke = URL.revokeObjectURL.bind(URL);

beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  sequence = 0;
  URL.createObjectURL = () => {
    sequence += 1;
    const url = `blob:preview-${sequence}`;
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
});

function restorePlatform(): void {
  globalThis.Image = originalImage;
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
}

function makeFile(name = 'scene.png', type = 'image/png', bytes = [137, 80, 78, 71, 13, 10, 26, 10]): File {
  // happy-dom's FileReader only accepts happy-dom's Blob/File, which is what a
  // browser hands to the same code path.
  const HappyFile = happy.File as unknown as new (parts: BlobPart[], name: string, init?: FilePropertyBag) => File;
  return new HappyFile([new Uint8Array(bytes)], name, { type });
}

interface ProbeState {
  error: string | null;
  photo: { name: string; mimeType: string; base64: string; thumbnail: boolean; dataUrl: string } | null;
}

function mountProbe() {
  const state: { current: ProbeState } = { current: { error: null, photo: null } };
  const actions: { clear: () => void; reset: () => void } = { clear: () => undefined, reset: () => undefined };
  let input: HTMLInputElement | null = null;

  function Probe(): ReactElement {
    const attachment = usePhotoAttachment();
    state.current = {
      error: attachment.error,
      photo: attachment.photo
        ? {
            name: attachment.photo.name,
            mimeType: attachment.photo.mimeType,
            base64: attachment.photo.base64,
            thumbnail: attachment.photo.thumbnail !== null,
            dataUrl: attachment.photo.dataUrl,
          }
        : null,
    };
    actions.clear = attachment.clear;
    actions.reset = attachment.reset;
    return <input type="file" onChange={attachment.onFileChange} />;
  }

  return {
    Probe,
    state,
    actions,
    attach(container: HTMLElement) {
      input = container.querySelector<HTMLInputElement>('input[type="file"]');
    },
    async choose(file: File): Promise<void> {
      await act(async () => {
        Object.defineProperty(input!, 'files', { value: [file], configurable: true });
        input!.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
        await tick();
        await tick();
      });
    },
  };
}

describe('usePhotoAttachment', () => {
  test('rejects a file type the server would not accept, before reading it', async () => {
    const probe = mountProbe();
    const { container, unmount } = await mount(<probe.Probe />);
    probe.attach(container);

    await probe.choose(makeFile('scan.pdf', 'application/pdf'));

    expect(probe.state.current.error).toBe('Use a JPEG, PNG or WebP image.');
    expect(probe.state.current.photo).toBeNull();
    expect(created).toHaveLength(0);
    unmount();
  });

  test('rejects an image over the size limit', async () => {
    const probe = mountProbe();
    const { container, unmount } = await mount(<probe.Probe />);
    probe.attach(container);

    const oversized = makeFile();
    Object.defineProperty(oversized, 'size', { value: 4 * 1024 * 1024 + 1 });
    await probe.choose(oversized);

    expect(probe.state.current.error).toBe('Images must be 4 MB or smaller.');
    expect(probe.state.current.photo).toBeNull();
    unmount();
  });

  test('reads a valid image to base64 and shows a preview URL, revoking it on replace', async () => {
    const probe = mountProbe();
    const { container, unmount } = await mount(<probe.Probe />);
    probe.attach(container);

    await probe.choose(makeFile());

    expect(probe.state.current.error).toBeNull();
    expect(probe.state.current.photo).not.toBeNull();
    expect(probe.state.current.photo?.name).toBe('scene.png');
    expect(probe.state.current.photo?.mimeType).toBe('image/png');
    expect(probe.state.current.photo?.base64.length).toBeGreaterThan(0);
    expect(probe.state.current.photo?.base64.startsWith('data:')).toBe(false);
    expect(probe.state.current.photo?.dataUrl).toBe('blob:preview-1');

    await probe.choose(makeFile('second.webp', 'image/webp'));

    // The first preview URL is released exactly once when it is replaced.
    expect(revoked).toEqual(['blob:preview-1']);
    expect(probe.state.current.photo?.dataUrl).toBe('blob:preview-2');
    expect(probe.state.current.photo?.name).toBe('second.webp');
    unmount();
  });

  test('a file with no readable data is rejected instead of submitting an empty payload', async () => {
    class EmptyReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    const originalReader = globalThis.FileReader;
    globalThis.FileReader = EmptyReader as unknown as typeof FileReader;
    try {
      const probe = mountProbe();
      const { container, unmount } = await mount(<probe.Probe />);
      probe.attach(container);

      await probe.choose(makeFile());
      await act(async () => {
        await tick();
      });

      expect(probe.state.current.error).toBe('That image could not be read.');
      expect(probe.state.current.photo).toBeNull();
      unmount();
    } finally {
      globalThis.FileReader = originalReader;
    }
  });

  test('a reader failure is explained to the user', async () => {
    class FailingReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    const originalReader = globalThis.FileReader;
    globalThis.FileReader = FailingReader as unknown as typeof FileReader;
    try {
      const probe = mountProbe();
      const { container, unmount } = await mount(<probe.Probe />);
      probe.attach(container);

      await probe.choose(makeFile());

      expect(probe.state.current.error).toBe('That image could not be read.');
      unmount();
    } finally {
      globalThis.FileReader = originalReader;
    }
  });

  test('clear removes the photo but keeps the validation message, reset drops both', async () => {
    const probe = mountProbe();
    const { container, unmount } = await mount(<probe.Probe />);
    probe.attach(container);

    await probe.choose(makeFile('scan.gif', 'image/gif'));
    expect(probe.state.current.error).not.toBeNull();

    await act(async () => {
      probe.actions.clear();
      await tick();
    });
    // A message about a rejected file must not vanish before it was read.
    expect(probe.state.current.error).toBe('Use a JPEG, PNG or WebP image.');

    await act(async () => {
      probe.actions.reset();
      await tick();
    });
    expect(probe.state.current.error).toBeNull();
    expect(probe.state.current.photo).toBeNull();
    unmount();
  });

  test('ignores a read that completes after unmount and never creates a preview URL', async () => {
    const deferred: { instance: { result: string | null; onload: (() => void) | null } | null } = { instance: null };
    class DeferredReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        deferred.instance = this;
      }
    }
    const originalReader = globalThis.FileReader;
    globalThis.FileReader = DeferredReader as unknown as typeof FileReader;
    try {
      const probe = mountProbe();
      const { container, unmount } = await mount(<probe.Probe />);
      probe.attach(container);
      await probe.choose(makeFile());
      unmount();

      await act(async () => {
        deferred.instance!.result = 'data:image/png;base64,QQ==';
        deferred.instance!.onload?.();
        await tick();
      });
      // The callback fired after unmount: no state write and no object URL.
      expect(created).toHaveLength(0);
    } finally {
      globalThis.FileReader = originalReader;
    }
  });

  test('attaches a bounded JPEG thumbnail once the image decodes', async () => {
    class DecodedImage {
      naturalWidth = 960;
      naturalHeight = 480;
      width = 960;
      height = 480;
      src = '';
      async decode(): Promise<void> {}
    }
    const canvasPrototype = happy.HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    const originalGetContext = canvasPrototype.getContext;
    const originalToDataURL = canvasPrototype.toDataURL;
    const drawn: { width: number; height: number }[] = [];
    canvasPrototype.getContext = () => ({
      drawImage: (_image: unknown, _x: number, _y: number, width: number, height: number) => {
        drawn.push({ width, height });
      },
    });
    canvasPrototype.toDataURL = () => `data:image/jpeg;base64,${'A'.repeat(96)}`;
    globalThis.Image = DecodedImage as unknown as typeof Image;

    try {
      const probe = mountProbe();
      const { container, unmount } = await mount(<probe.Probe />);
      probe.attach(container);

      await probe.choose(makeFile());
      await act(async () => {
        await tick();
        await tick();
      });

      // Downscaled to the 480 px maximum edge, and attached to this photo.
      expect(probe.state.current.photo?.thumbnail).toBe(true);
      expect(drawn).toEqual([{ width: 480, height: 240 }]);
      unmount();
    } finally {
      canvasPrototype.getContext = originalGetContext;
      canvasPrototype.toDataURL = originalToDataURL;
      restorePlatform();
    }
  });

  test('a thumbnail that resolves after the photo was replaced is discarded', async () => {
    const pending: (() => void)[] = [];
    class SlowImage {
      naturalWidth = 960;
      naturalHeight = 480;
      width = 960;
      height = 480;
      src = '';
      decode(): Promise<void> {
        return new Promise((resolve) => {
          pending.push(resolve);
        });
      }
    }
    const canvasPrototype = happy.HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    const originalGetContext = canvasPrototype.getContext;
    const originalToDataURL = canvasPrototype.toDataURL;
    canvasPrototype.getContext = () => ({ drawImage: () => undefined });
    canvasPrototype.toDataURL = () => `data:image/jpeg;base64,${'A'.repeat(96)}`;
    globalThis.Image = SlowImage as unknown as typeof Image;

    try {
      const probe = mountProbe();
      const { container, unmount } = await mount(<probe.Probe />);
      probe.attach(container);

      await probe.choose(makeFile('first.png'));
      await probe.choose(makeFile('second.png'));
      expect(pending).toHaveLength(2);

      // The first decode finishes last, after its photo was replaced: the
      // thumbnail must not be attached to the newer photo.
      await act(async () => {
        pending[0]?.();
        await tick();
        await tick();
      });
      expect(probe.state.current.photo?.name).toBe('second.png');
      expect(probe.state.current.photo?.thumbnail).toBe(false);

      await act(async () => {
        pending[1]?.();
        await tick();
        await tick();
      });
      expect(probe.state.current.photo?.thumbnail).toBe(true);
      unmount();
    } finally {
      canvasPrototype.getContext = originalGetContext;
      canvasPrototype.toDataURL = originalToDataURL;
      restorePlatform();
    }
  });
});

describe('photo intake', () => {
  const RECEIPT = {
    id: 'incident-photo',
    title: 'Structure fire on Market Street',
    summary: 'Smoke visible from the upper floor.',
    category: 'fire',
    severity: 'high',
    priorityBand: 'S2',
    priorityScore: 71,
    verificationStatus: 'unverified',
    confidence: 0.5,
    engine: 'heuristic',
    engineNote: null,
    checks: [],
    peopleAffected: null,
    locationText: 'Market Street',
    actions: [],
    duplicateSuspected: false,
    photoRetained: true,
  };

  test('a photo alone can be submitted, previewed and removed again', async () => {
    const calls = installFetchStub(() => Response.json({ receipt: RECEIPT }, { status: 201 }));
    const { IntakePage } = await import('../client/pages/IntakePage');
    const { container, unmount } = await mount(<IntakePage signedIn={false} />);

    const input = container.querySelector('#report-photo') as HTMLInputElement;
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [makeFile('flames.png')], configurable: true });
      input.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
      await tick();
    });

    const preview = container.querySelector('img[alt="Preview of what you selected"]');
    expect(preview?.getAttribute('src')).toBe('blob:preview-1');
    expect(container.textContent).toContain('flames.png');
    // A photo satisfies the submit rule without any typed description.
    expect(buttonByText(container, 'Submit report').disabled).toBe(false);

    await act(async () => {
      buttonByText(container, 'Submit report').click();
      await tick();
      await tick();
    });

    const body = JSON.parse(calls[0]?.init?.body as string) as Record<string, unknown>;
    expect(body.sourceType).toBe('photo');
    expect((body.photo as { mimeType: string }).mimeType).toBe('image/png');
    expect(container.textContent).toContain('Structure fire on Market Street');
    unmount();
  });

  test('removing the photo returns the form to its empty state', async () => {
    installFetchStub(() => Response.json({ receipt: RECEIPT }, { status: 201 }));
    const { IntakePage } = await import('../client/pages/IntakePage');
    const { container, unmount } = await mount(<IntakePage signedIn={false} />);

    const input = container.querySelector('#report-photo') as HTMLInputElement;
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [makeFile()], configurable: true });
      input.dispatchEvent(new happy.Event('change', { bubbles: true }) as unknown as Event);
      await tick();
      await tick();
    });
    expect(container.querySelector('img[alt="Preview of what you selected"]')).not.toBeNull();

    await act(async () => {
      buttonByText(container, 'Remove photo').click();
      await tick();
    });

    expect(container.querySelector('img[alt="Preview of what you selected"]')).toBeNull();
    expect(buttonByText(container, 'Submit report').disabled).toBe(true);
    expect(container.textContent).toContain('Add a short description (at least 8 characters)');
    unmount();
  });
});

describe('retained photo evidence', () => {
  function detail(overrides: Partial<IncidentDetail> = {}): IncidentDetail {
    return {
      id: 'incident-1',
      createdAt: '2026-06-01T08:30:00.000Z',
      updatedAt: '2026-06-01T08:35:00.000Z',
      status: 'new',
      category: 'fire',
      severity: 'high',
      title: 'Structure fire on Market Street',
      summary: 'Smoke visible from the upper floor.',
      locationText: 'Market Street',
      region: 'Tamil Nadu, India',
      latitude: null,
      longitude: null,
      peopleAffected: null,
      vulnerableGroups: [],
      needs: [],
      hazards: [],
      missingInfo: [],
      priorityScore: 71,
      priorityBand: 'S2',
      priorityFactors: [],
      verificationStatus: 'unverified',
      confidence: 0.5,
      checks: [],
      engine: 'heuristic',
      engineNote: null,
      sourceType: 'photo',
      voiceUsed: false,
      language: 'en',
      redactedText: '',
      rawText: '',
      actions: [],
      signalLinks: [],
      photoEvidence: null,
      ...overrides,
    };
  }

  test('shows the authenticated evidence endpoint and its retention rule', async () => {
    const { IncidentFactsCard } = await import('../client/components/IncidentFactsCard');
    const { container, unmount } = await mount(
      <IncidentFactsCard incident={detail({ photoEvidence: { mimeType: 'image/jpeg' } })} />,
    );

    const image = container.querySelector('img');
    expect(image?.getAttribute('src')).toBe('/api/incidents/incident-1/evidence/photo');
    expect(image?.getAttribute('alt')).toBe('Scene submitted by the reporter, retained for verification');
    expect(container.textContent).toContain('Retained preview from the reporter');
    expect(container.textContent).toContain('purged by the evidence-retention policy');
    unmount();
  });

  test('renders no figure when nothing was retained, and explains a photo-only report', async () => {
    const { IncidentFactsCard } = await import('../client/components/IncidentFactsCard');
    const { container, unmount } = await mount(<IncidentFactsCard incident={detail()} />);

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('Photo-only report');
    unmount();
  });
});
