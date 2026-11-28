// D1 fail-closed client: whether this server accepts writes, read from `GET /api/health` (the server's own guard is the
// source of truth). Anything other than an explicit `mutations: 'enabled'` (still loading, network error, non-200, bad
// JSON, a missing or unknown field) counts as disabled. A separate fetch: apiClient.ts is protected.

import { useEffect, useState } from 'react';

export type MutationsStatus = 'checking' | 'enabled' | 'disabled';

export async function fetchMutationsStatus(signal?: AbortSignal): Promise<'enabled' | 'disabled'> {
  try {
    const res = await fetch('/api/health', { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
    if (!res.ok) return 'disabled';
    const body: unknown = await res.json();
    return (body as { mutations?: unknown } | null)?.mutations === 'enabled' ? 'enabled' : 'disabled';
  } catch {
    return 'disabled';
  }
}

export function useMutationsStatus(): MutationsStatus {
  const [status, setStatus] = useState<MutationsStatus>('checking');
  useEffect(() => {
    const controller = new AbortController();
    void fetchMutationsStatus(controller.signal).then((s) => {
      if (!controller.signal.aborted) setStatus(s);
    });
    return () => controller.abort();
  }, []);
  return status;
}
