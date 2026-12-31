'use client';

import { useEffect, useState, useCallback } from 'react';

export type SessionUser = {
  id: string;
  walletAddress: string;
  displayName: string | null;
  avatarUrl: string | null;
  ageConfirmed: boolean;
  interests: string[];
  riskProfile: string | null;
  onboarded: boolean;
};

type Answer = { user: SessionUser | null } | { error: Error };

/** Never throws. An error means "we don't know", not "signed out". */
async function readSession(): Promise<Answer> {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    if (res.status === 401) return { user: null };
    if (!res.ok) return { error: new Error(`/api/auth/me ${res.status}`) };
    return { user: ((await res.json()) as { user?: SessionUser | null }).user ?? null };
  } catch (e) {
    return { error: e instanceof Error ? e : new Error('Network error') };
  }
}

/**
 * Read the current session from /api/auth/me.
 *
 * Phase 8 bug fix — the previous version would set `user = null` inside
 * its catch block on ANY fetch failure. That meant a transient network
 * error (e.g. dev-server hot reload, or a downstream crash from the
 * wagmi/CORS cascade) would mark the user as logged-out and the auth
 * gates would kick them to `/`. New contract:
 *
 *   `resolved` — true once we've heard a definitive answer from the
 *                server (200). Auth gates should only react after
 *                `resolved` flips.
 *   `user`     — populated on 200; never overwritten by errors.
 *   `error`    — populated on a non-OK response or fetch throw, for
 *                pages that want to surface a banner.
 *
 * The auth gates in /markets, /portfolio, /dashboard, /onboarding now
 * check `resolved` before deciding to redirect.
 */
export function useSession() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [resolved, setResolved] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const apply = useCallback((answer: Answer) => {
    if ('error' in answer) {
      // Keep the previous user: the cookie may still be valid, we just couldn't
      // check. `resolved` stays as it was, so the auth gates stay put.
      setError(answer.error);
    } else {
      setUser(answer.user);
      setResolved(true);
      setError(null);
    }
    setLoading(false);
  }, []);

  // `loading` starts true, so only later reads need to set it.
  useEffect(() => { readSession().then(apply); }, [apply]);

  const refetch = useCallback(async () => {
    setLoading(true);
    apply(await readSession());
  }, [apply]);

  return { user, loading, resolved, error, refetch };
}
