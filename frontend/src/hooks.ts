// Small React hooks: the signed-in user, loading data, and running a form action.
import { createContext, useContext, useEffect, useState } from 'react';
import { api, fieldErrors } from './api';
import type { User } from './types';
import { useToast } from './ui/Toast';

export const UserContext = createContext<User | null>(null);

/** The signed-in user (pages behind a route guard can rely on it). */
export function useUser(): User {
  const user = useContext(UserContext);
  if (!user) throw new Error('useUser needs a signed-in user');
  return user;
}

/** GETs `path` (skipped when null) and tracks loading / error. Call reload() (or change refreshKey) to fetch again. */
export function useApi<T>(path: string | null, refreshKey = 0) {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: !!path });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    api<T>(path).then(
      (data) => live && setState({ data, loading: false }),
      (error: unknown) => live && setState({ error, loading: false }),
    );
    return () => {
      live = false;
    };
  }, [path, tick, refreshKey]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

/**
 * Wraps a submit/click handler: busy flag, last error and per-field errors.
 * Pass a success message for a mutation to also show a toast on success (and on failure).
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const toast = useToast();
  async function run<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
    setBusy(true);
    setError(undefined);
    try {
      const result = await fn();
      if (success) toast(success);
      return result;
    } catch (err) {
      setError(err);
      if (success) toast(err instanceof Error ? err.message : 'Something went wrong.', 'error');
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, fields: fieldErrors(error) };
}
