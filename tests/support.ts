import { act, type ReactElement } from 'react';
import { Window as HappyWindow } from 'happy-dom';
import axe from 'axe-core';
import type { AxeResults, RunOptions } from 'axe-core';
import { onUnauthorized, setCsrfToken } from '../client/lib/api';

/**
 * Shared test infrastructure.
 *
 * Two things live here and nowhere else:
 *  - the happy-dom bridge, because its DOM classes are structurally different
 *    from lib.dom's and every cast needs a comment to be defensible;
 *  - the fetch stub, because five suites used to hand-roll their own with
 *    subtly different call capture.
 *
 * Suites therefore contain assertions, not harness code.
 */

export const happy = new HappyWindow({ url: 'http://localhost/' });

export interface FetchCall {
  url: string;
  init: RequestInit;
}

interface HappyDomBridge {
  HTMLInputElement: { prototype: object };
  HTMLTextAreaElement: { prototype: object };
  Event: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => Event;
}

/** The single typed view of happy-dom; every other cast is avoided by using it. */
const dom = happy as unknown as HappyDomBridge;
const domScope = happy as unknown as Record<string, unknown>;

const GLOBAL_NAMES = [
  'Node',
  'Element',
  'HTMLElement',
  'HTMLFormElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSelectElement',
  'HTMLButtonElement',
  'HTMLAnchorElement',
  'HTMLParagraphElement',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'MutationObserver',
  'NodeList',
  'Text',
  'DocumentFragment',
  // The photo pipeline reads a DOM File through a FileReader. Both must come
  // from the same implementation or the read never completes; `Blob` is left
  // alone because Bun's `Response` depends on its own class.
  'FileReader',
];

let installed = false;
let scrollCalls = 0;

/** Installs the browser globals React needs. Safe to call from every suite. */
export function installDom(): void {
  if (installed) return;
  const scope = globalThis as unknown as Record<string, unknown>;
  for (const name of GLOBAL_NAMES) {
    const value = domScope[name];
    if (value !== undefined) scope[name] = value;
  }
  scope.window = happy;
  scope.document = happy.document;
  scope.navigator = happy.navigator;
  scope.getComputedStyle = (happy.getComputedStyle as unknown as (...args: unknown[]) => unknown).bind(happy);
  scope.requestAnimationFrame = (callback: FrameRequestCallback): number =>
    setTimeout(() => callback(Date.now()), 0) as unknown as number;
  scope.cancelAnimationFrame = (id: number): void => clearTimeout(id);
  scope.IS_REACT_ACT_ENVIRONMENT = true;

  happy.scrollTo = () => {
    scrollCalls += 1;
  };
  installed = true;
}

/** Scrolls the router performed; reset between tests so counts stay meaningful. */
export function scrollCount(): number {
  return scrollCalls;
}

const originalFetch = globalThis.fetch;

/** Clears per-test state: network stub, module singletons, URL, document. */
export function resetDom(): void {
  globalThis.fetch = originalFetch;
  setCsrfToken(null);
  onUnauthorized(null);
  scrollCalls = 0;
  happy.location.hash = '';
  happy.document.body.innerHTML = '';
  delete domScope.SpeechRecognition;
  delete domScope.webkitSpeechRecognition;
}

export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export interface Mounted {
  container: HTMLDivElement;
  unmount: () => void;
}

/** Renders a component into a fresh container and flushes the first effects. */
export async function mount(element: ReactElement): Promise<Mounted> {
  const { createRoot } = await import('react-dom/client');
  const host = happy.document.createElement('div');
  happy.document.body.appendChild(host);
  const container = host as unknown as HTMLDivElement;
  const root = createRoot(container);

  await act(async () => {
    root.render(element);
    await tick();
  });

  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

export function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll('button')].find((node) => node.textContent?.trim() === text);
  if (!match) throw new Error(`No button labelled "${text}"`);
  return match;
}

/**
 * Types into a controlled input the way a browser does: the prototype's value
 * setter (which React's change tracker does not intercept) plus an input event,
 * so the component's onChange really runs.
 */
export async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element) as object, 'value');
    if (!descriptor?.set) throw new Error('No value setter on this element prototype');
    descriptor.set.call(element, value);
    element.dispatchEvent(new dom.Event('input', { bubbles: true }));
    await tick();
  });
}

/** Installs a fake Web Speech constructor on the test window. */
export function setSpeechRecognition(ctor: unknown): void {
  domScope.SpeechRecognition = ctor;
}

export async function submitForm(container: HTMLElement, selector = 'form'): Promise<void> {
  const form = container.querySelector(selector);
  if (!form) throw new Error(`No form matching "${selector}"`);
  await act(async () => {
    form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
  });
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.toString() : input.url;
}

/** A fetch implementation that routes every request through `handler`. */
export function createFetchStub(handler: (url: string, init: RequestInit) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = requestUrl(input);
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return await handler(url, requestInit);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** Replaces the global fetch (client suites) and returns the captured calls. */
export function installFetchStub(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): FetchCall[] {
  const stub = createFetchStub(handler);
  globalThis.fetch = stub.fetchImpl;
  return stub.calls;
}

/**
 * A provider stub that answers from a queue, one response per call. Running out
 * of responses is a test bug, so it fails loudly instead of calling the network.
 */
export function queuedFetchStub(
  responses: (() => Response)[],
  exhausted = 'unexpected extra outbound call',
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  return createFetchStub(() => {
    const next = responses.shift();
    if (!next) throw new Error(exhausted);
    return next();
  });
}

/** A provider stub that always answers with the same raw body. */
export function staticFetchStub(body: string, status = 200): typeof fetch {
  return (() =>
    Promise.resolve(
      new Response(body, { status, headers: { 'content-type': 'text/plain' } }),
    )) as unknown as typeof fetch;
}

/**
 * Runs axe over a rendered DOM node. Both the WCAG 2.0/2.1/2.2 A/AA tags and
 * best-practice rules are enabled, so a skipped heading level or a duplicate id
 * fails just like a missing label. happy-dom cannot evaluate colour contrast
 * (no layout engine), so `color-contrast` is reported as incomplete rather than
 * a violation — the browser-level scan in `e2e/accessibility.e2e.ts` is what
 * covers that.
 */
export async function axeScan(context: unknown): Promise<AxeResults> {
  const runAxe = axe.run as unknown as (context: unknown, options: RunOptions) => Promise<AxeResults>;
  return runAxe(context, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
  });
}

/** A readable one-line-per-violation summary for an assertion message. */
export function describeViolations(results: AxeResults): string {
  return results.violations
    .map(
      (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.html).join(' | ')}`,
    )
    .join('\n');
}

/** The session payload the API returns on login and on `GET /auth/me`. */
export const SESSION_FIXTURE = {
  user: { id: 'user-1', email: 'coordinator@lifeline.local', displayName: 'Coordinator', role: 'coordinator' },
  csrfToken: 'csrf-1',
};
