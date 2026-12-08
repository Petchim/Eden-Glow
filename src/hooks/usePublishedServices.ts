import { useCallback, useEffect, useState } from 'react';
import type { PublishedService } from '../lib/publicServices.ts';

export type ServicesState =
  | { status: 'loading' }
  | { status: 'error'; reason: 'not-configured' | 'failed' }
  | { status: 'ready'; services: PublishedService[] };

/** Published services from Firestore. The Firestore code is its own chunk, fetched after the page has rendered. */
export function usePublishedServices(): ServicesState & { retry: () => void } {
  const [state, setState] = useState<ServicesState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    import('../lib/publicServices.ts')
      .then((m) => m.listPublishedServices())
      .then((services) => live && setState({ status: 'ready', services }))
      .catch((e: unknown) => live && setState({ status: 'error', reason: e instanceof Error && e.message === 'not-configured' ? 'not-configured' : 'failed' }));
    return () => {
      live = false;
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
