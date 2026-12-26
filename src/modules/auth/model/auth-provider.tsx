'use client';

import type { ReactNode } from 'react';
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  rememberAuthNavigation,
  restoreAuthNavigation,
} from '@/modules/auth/lib/auth-navigation-hint';
import { AuthStateContext } from '@/modules/auth/model/auth-state-context';
import type { AuthAccount } from '@/modules/auth/model/auth-types';
import { isAuthMeResponse } from '@/modules/auth/model/auth-validation';
import { clearFetchValidatedJsonBrowserCache } from '@/shared/api/fetch-validated-json';
import {
  announceAccountChange,
  onOtherTabAccountChange,
} from '@/shared/lib/account-browser-events';
import { withRequestTimeout } from '@/shared/lib/request-timeout';

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [account, setAccount] = useState<AuthAccount | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [verified, setVerified] = useState(false);
  const verifiedAccount = useRef<string | null | undefined>(undefined);
  const verification = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    verification.current?.abort();
    const controller = new AbortController();
    verification.current = controller;
    setIsLoading(true);
    try {
      const payload = await withRequestTimeout(
        10_000,
        async (signal) => {
          const response = await fetch('/api/auth/me', {
            cache: 'no-store',
            signal,
          });
          if (!response.ok) throw new Error('Account verification unavailable');
          return (await response.json()) as unknown;
        },
        controller.signal,
      );
      if (controller.signal.aborted) return null;
      if (!isAuthMeResponse(payload)) throw new Error('Invalid account verification response');
      const nextAccount = payload.authenticated ? payload.account : null;
      const previous = verifiedAccount.current;
      verifiedAccount.current = nextAccount?.playerUuid ?? null;
      const navigationChanged = rememberAuthNavigation(nextAccount !== null);
      startTransition(() => {
        setVerified(true);
        setAccount(nextAccount);
      });
      // A verified refresh can follow a new session for the same player.
      clearFetchValidatedJsonBrowserCache({ prefix: 'account:' });
      // Initial verification can discover expiry while an older tab still holds verified identity.
      const accountChanged =
        previous === undefined ? navigationChanged : previous !== verifiedAccount.current;
      if (accountChanged) announceAccountChange();
      return nextAccount;
    } catch (error) {
      if (controller.signal.aborted) return null;
      throw error;
    } finally {
      if (verification.current === controller) verification.current = null;
      if (!controller.signal.aborted) startTransition(() => setIsLoading(false));
    }
  }, []);

  const acceptAuthentication = useCallback((nextAccount: AuthAccount) => {
    verification.current?.abort();
    verifiedAccount.current = nextAccount.playerUuid;
    rememberAuthNavigation(true);
    clearFetchValidatedJsonBrowserCache({ prefix: 'account:' });
    setAccount(nextAccount);
    setVerified(true);
    setIsLoading(false);
    announceAccountChange();
  }, []);

  const logout = useCallback(async (options: { allSessions?: boolean } = {}) => {
    const all = options.allSessions === true;
    await withRequestTimeout(10_000, async (signal) => {
      const response = await fetch(all ? '/api/account/sessions/revoke' : '/api/auth/logout', {
        method: 'POST',
        headers: all ? { 'Content-Type': 'application/json' } : undefined,
        body: all ? JSON.stringify({ all: true }) : undefined,
        cache: 'no-store',
        signal,
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? 'logout_failed');
      }
    });
    verification.current?.abort();
    rememberAuthNavigation(false);
    clearFetchValidatedJsonBrowserCache({ prefix: 'account:' });
    setAccount(null);
    verifiedAccount.current = null;
    setVerified(true);
    setIsLoading(false);
    announceAccountChange();
  }, []);

  useEffect(() => {
    // Session cookies remain HttpOnly. Resolve identity after hydration so public HTML is shared.
    void refresh().catch(() => undefined);

    return () => {
      verification.current?.abort();
    };
  }, [refresh]);

  useEffect(
    () =>
      onOtherTabAccountChange(() => {
        restoreAuthNavigation();
        verifiedAccount.current = undefined;
        setVerified(false);
        setAccount(null);
        clearFetchValidatedJsonBrowserCache({ prefix: 'account:' });
        void refresh().catch(() => undefined);
      }),
    [refresh],
  );

  const value = useMemo(
    () => ({
      account,
      authenticated: account !== null,
      isLoading,
      verified,
      logout,
      refresh,
      acceptAuthentication,
    }),
    [account, isLoading, logout, refresh, verified, acceptAuthentication],
  );

  return <AuthStateContext value={value}>{children}</AuthStateContext>;
}
