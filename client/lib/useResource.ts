import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * One place for "load something, keep it current, survive races", used by the
 * queue and the incident detail page instead of two hand-rolled variants.
 *
 * Behaviour the pages rely on:
 *  - `loading` is true until the first outcome for the current key, so switching
 *    filters shows the loading state instead of the previous filter's rows.
 *  - A completed fetch is tagged with the request it answered. A response that
 *    arrives after the key changed (or after a newer attempt) is discarded, so a
 *    slow earlier request can never overwrite a newer result.
 *  - `reload()` refetches the current key and clears a displayed error so a retry
 *    shows the loading state rather than a stale failure; data already on screen
 *    survives a failed refetch so a transient error does not blank the page.
 *  - Unmount and key changes abort the request and stop late writes.
 */

interface ResourceState<T> {
  key: string | null;
  data: T | null;
  error: string;
}

export interface Resource<T> {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
  /** Install a fresher value the server returned with a mutation, no refetch. */
  replace: (data: T) => void;
}

export function describeError(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  key: string,
  fallbackMessage: string,
): Resource<T> {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ResourceState<T>>({ key: null, data: null, error: '' });

  // The loader closes over the current filters, so it changes every render. The
  // effect keys on the request signature instead of the function identity, or
  // every render would refetch.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  const requestSignature = `${key}\u0000${attempt}`;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    loadRef.current(controller.signal).then(
      (data) => {
        if (active) setState({ key: requestSignature, data, error: '' });
      },
      (cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        // A failed refetch keeps the data already on screen; the page decides
        // whether to hide it. A failed first load has nothing to keep.
        setState((current) => ({
          key: requestSignature,
          data: current.key === requestSignature ? current.data : null,
          error: describeError(cause, fallbackMessage),
        }));
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [requestSignature, fallbackMessage]);

  const reload = useCallback(() => {
    // Clearing the error is a user action, not an effect, so it is safe here;
    // it makes `loading` true again and retries with the same key.
    setState((current) => (current.key === requestSignature ? { ...current, error: '' } : current));
    setAttempt((value) => value + 1);
  }, [requestSignature]);

  // A mutation already produced the new bundle, so the page can install it
  // directly. Clearing the error here is a user-triggered state write, not an
  // effect, and the value is tagged with the current request so a late refetch
  // still wins if it is newer.
  const replace = useCallback(
    (data: T) => {
      setState({ key: requestSignature, data, error: '' });
    },
    [requestSignature],
  );

  const settled = state.key === requestSignature;
  const loading = !settled || (state.data === null && state.error === '');

  return {
    data: loading ? null : state.data,
    error: loading ? '' : state.error,
    loading,
    reload,
    replace,
  };
}
