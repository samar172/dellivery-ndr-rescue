import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch('/api' + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    .catch(() => { throw new ApiError(0, 'No connection to the server. Please try again.'); });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something went wrong. Please try again.');
  return data;
}

/** Loads now and then every `ms`, but not while the tab is hidden. Old answers never replace newer ones. */
export function usePolling<T>(path: string | null, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++run.current;
    try {
      const d = await api<T>(path);
      if (mine === run.current) { setData(d); setError(null); }
    } catch (e) {
      if (mine === run.current) setError(e as ApiError);
    }
  }, [path]);
  useEffect(() => {
    setData(null);
    void reload();
    const t = setInterval(() => { if (!document.hidden) void reload(); }, ms);
    return () => { clearInterval(t); run.current++; };
  }, [reload, ms]);
  return { data, error, reload };
}

export const LANGUAGES: Record<string, string> = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
export const REASONS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', FUTURE_DELIVERY_REQUESTED: 'Asked for later', CUSTOMER_REFUSED: 'Refused', COD_NOT_READY: 'Cash not ready',
};
export const STATUSES: Record<string, string> = {
  needs_human: 'Needs a person', in_progress: 'In conversation', awaiting_customer: 'Waiting for reply', resolved: 'Resolved', closed: 'Closed', opted_out: 'Opted out',
};
export const OUTCOMES: Record<string, string> = {
  reattempt: 'Re-attempt booked', address_updated: 'Address fixed', prepaid: 'Switched to prepaid', rto: 'Return confirmed', opt_out: 'Opted out', closed_politely: 'Closed politely', no_reply: 'No reply',
};
export const SOURCES: Record<string, string> = { poll: 'TMS feed', webhook: 'TMS webhook', demo: 'Live demo', eval: 'Test hook', simulated: 'Simulated customer' };

export const time = (iso: string): string => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
export const dateTime = (iso: string): string => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function ago(iso: string): string {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}
